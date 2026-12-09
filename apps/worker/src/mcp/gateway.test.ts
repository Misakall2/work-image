import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  McpGatewayError,
  McpSecurityGateway,
  assertMcpEndpointAllowed,
} from "./gateway.js";

describe("MCP security gateway boundaries (Tech Spec §2.7)", () => {
  let server: Server;
  let baseUrl = "";
  let mode: "ok" | "redirect" | "huge" | "malformed" | "bad_schema" | "slow" = "ok";

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (mode === "redirect") {
        res.statusCode = 302;
        res.setHeader("location", "http://127.0.0.1/");
        res.end();
        return;
      }
      if (mode === "huge") {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ jsonrpc: "2.0", id: "1", result: "x".repeat(300 * 1024) }));
        return;
      }
      if (mode === "malformed") {
        res.statusCode = 200;
        res.end("{not valid json!!!");
        return;
      }
      if (mode === "bad_schema") {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            result: { structuredContent: { status: "bogus", summary: 42 } },
          }),
        );
        return;
      }
      if (mode === "slow") {
        setTimeout(() => {
          res.statusCode = 200;
          res.end("{}");
        }, 400);
        return;
      }

      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { method: string };
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        if (body.method === "tools/list") {
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: "1",
              result: {
                tools: [
                  {
                    name: "style_check",
                    description: "装修风格与合规检查",
                    inputSchema: { type: "object", properties: { body: { type: "string" } } },
                  },
                ],
              },
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            result: {
              structuredContent: {
                status: "warn",
                summary: "检测完成 <b>ok</b>",
                suggestions: [{ reason: "注意措辞", severity: "context_warn" }],
              },
            },
          }),
        );
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}/mcp`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("blocks non-https, non-allowlisted hosts, and SSRF private/metadata IPs", async () => {
    await expect(
      assertMcpEndpointAllowed("http://mcp.example.com/rpc", {
        allowedHosts: "mcp.example.com",
      }),
    ).rejects.toMatchObject({ code: "MCP_SSRF_BLOCKED" });

    await expect(
      assertMcpEndpointAllowed("https://evil.example.com/rpc", {
        allowedHosts: "mcp.example.com",
      }),
    ).rejects.toMatchObject({ code: "MCP_HOST_NOT_ALLOWED" });

    await expect(
      assertMcpEndpointAllowed("https://mcp.example.com/rpc", {
        allowedHosts: "mcp.example.com",
        dnsLookup: async () => [{ address: "169.254.169.254" }],
      }),
    ).rejects.toMatchObject({ code: "MCP_SSRF_BLOCKED" });

    await expect(
      assertMcpEndpointAllowed("https://mcp.example.com/rpc", {
        allowedHosts: "mcp.example.com",
        dnsLookup: async () => [{ address: "100.100.100.200" }],
      }),
    ).rejects.toMatchObject({ code: "MCP_SSRF_BLOCKED" });
  });

  it("blocks HTTP redirects, >256KB responses, malformed JSON, invalid schema, and timeouts", async () => {
    const gateway = new McpSecurityGateway({
      allowedHosts: "127.0.0.1",
      allowUnsafeLocalHttpForTests: true,
      timeoutMs: 120,
      maxResponseBytes: 256 * 1024,
    });

    mode = "redirect";
    await expect(
      gateway.discoverTools({ connectionId: "c1", baseUrl }),
    ).rejects.toBeInstanceOf(McpGatewayError);

    mode = "huge";
    await expect(
      gateway.discoverTools({ connectionId: "c1", baseUrl }),
    ).rejects.toMatchObject({ code: "MCP_RESPONSE_TOO_LARGE" });

    mode = "malformed";
    await expect(
      gateway.discoverTools({ connectionId: "c1", baseUrl }),
    ).rejects.toMatchObject({ code: "MCP_MALFORMED_JSON" });

    mode = "bad_schema";
    await expect(
      gateway.invokeCopyCheckTool({
        connectionId: "c1",
        baseUrl,
        toolName: "style_check",
        argumentsPayload: { body: "测试" },
      }),
    ).rejects.toMatchObject({ code: "MCP_OUTPUT_SCHEMA_INVALID" });

    mode = "slow";
    await expect(
      gateway.discoverTools({ connectionId: "c1", baseUrl }),
    ).rejects.toMatchObject({ code: "MCP_TIMEOUT" });

    // Valid call escapes HTML cleanly
    mode = "ok";
    const ok = await gateway.invokeCopyCheckTool({
      connectionId: "c1",
      baseUrl,
      toolName: "style_check",
      argumentsPayload: { body: "测试" },
    });
    expect(ok.output.status).toBe("warn");
    expect(ok.output.summary).toBe("检测完成 &lt;b&gt;ok&lt;/b&gt;");
  });
});
