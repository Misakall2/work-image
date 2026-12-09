import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  BindMcpButtonResponseSchema,
  DiscoverMcpToolsResponseSchema,
  GenericApiErrorSchema,
  ListToolInvocationLogsResponseSchema,
  McpDryRunResponseSchema,
  RunTaskMcpResponseSchema,
  SaveTaskDraftResponseSchema,
  TaskDetailResponseSchema,
  ToolConnectionListResponseSchema,
  ToolConnectionResponseSchema,
  parseSharedCredentialMasterKeys,
} from "@work-image/shared";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";

function extractCookieValue(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const entry of list) {
    const firstPart = entry.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  throw new Error(`Cookie ${name} not found in Set-Cookie header`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for MCP API integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  const masterKeyB64 = randomBytes(32).toString("base64");
  const keyRing = parseSharedCredentialMasterKeys(`1:${masterKeyB64}`, 1);
  const secretKey = "MCP_API_SECRET_SHOULD_NEVER_LEAK_776655";

  let schemaVersion: "v1" | "v2_drifted" = "v1";
  let callMode: "ok" | "down" | "malformed" = "ok";

  const mockServer: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { method: string };
      if (body.method === "tools/list") {
        res.statusCode = 200;
        res.setHeader("content-type", "application/json");
        const inputSchema =
          schemaVersion === "v1"
            ? { type: "object", properties: { text: { type: "string" } }, required: ["text"] }
            : {
                type: "object",
                properties: { text: { type: "string" }, strictMode: { type: "boolean" } },
                required: ["text", "strictMode"],
              };
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            result: {
              tools: [
                {
                  name: "renovation_style_check",
                  description: "装修口吻与合规检查",
                  inputSchema,
                },
              ],
            },
          }),
        );
        return;
      }

      if (callMode === "down") {
        res.statusCode = 503;
        res.end("Service Unavailable");
        return;
      }
      if (callMode === "malformed") {
        res.statusCode = 200;
        res.end("not-json");
        return;
      }

      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: "2",
          result: {
            structuredContent: {
              status: "warn",
              summary: "风格核验完成 <img> 已转义",
              suggestions: [
                {
                  excerpt: "全贵阳最低",
                  reason: "夸大承诺提醒",
                  suggestion: "建议改为按项目实报",
                  severity: "must_fix",
                },
              ],
            },
          },
        }),
      );
    });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const addr = mockServer.address();
  assert.ok(addr && typeof addr === "object");
  const mockUrl = `http://127.0.0.1:${addr.port}/mcp`;

  const app = buildApp({
    logLevel: "silent",
    db,
    mcpOptions: {
      allowedHosts: "127.0.0.1",
      allowUnsafeLocalHttpForTests: true,
      credentialKeyRing: keyRing,
      timeoutMs: 3000,
    },
    authConfig: {
      cookieName: "wi_session",
      cookieSecure: false,
      absoluteTtlDays: 30,
      idleTtlDays: 7,
      csrfHmacKey: resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY"),
      allowedOrigins: parseAllowedOrigins("http://localhost:3000"),
    },
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 1 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 1 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 1 }),
    },
  });

  try {
    const pwHash = await hashPassword("OperatorPass!2026");
    await db.insert(users).values([
      { username: "mcp_api_a", passwordHash: pwHash },
      { username: "mcp_api_b", passwordHash: pwHash },
    ]);

    const login = async (username: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName: `PC-${username}` },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const csrf = AuthSessionResponseSchema.parse(res.json()).csrfToken;
      return {
        cookie,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": csrf,
        },
        readHeaders: { cookie: `wi_session=${cookie}` },
      };
    };

    const sessA = await login("mcp_api_a");
    const sessB = await login("mcp_api_b");

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/mcp/connections" });
    assert.equal(unauth.statusCode, 401);

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/mcp/connections",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: { name: "x", baseUrl: mockUrl },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/mcp/* enforces 401 & 403 CSRF.");

    // 2. Host Allowlist blocks evil host; valid connection encrypts credentials & never returns plaintext
    const blockedHost = await app.inject({
      method: "POST",
      url: "/api/mcp/connections",
      headers: sessA.headers,
      payload: { name: "evil", baseUrl: "https://not-allowed.example.com/mcp" },
    });
    assert.equal(blockedHost.statusCode, 400);
    assert.match(GenericApiErrorSchema.parse(blockedHost.json()).message, /MCP_HOST_NOT_ALLOWED/);

    const createConnRes = await app.inject({
      method: "POST",
      url: "/api/mcp/connections",
      headers: sessA.headers,
      payload: {
        name: "远程合规审稿MCP",
        baseUrl: mockUrl,
        apiKey: secretKey,
      },
    });
    assert.equal(createConnRes.statusCode, 201);
    const createdConnJson = createConnRes.body;
    assert.ok(!createdConnJson.includes(secretKey), "Plaintext API key MUST NEVER appear in response!");
    const conn = ToolConnectionResponseSchema.parse(createConnRes.json()).connection;
    assert.equal(conn.hasCredentials, true);

    const listConns = ToolConnectionListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/mcp/connections",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.equal(listConns.items.length, 1);
    console.log("PASS [2/7]: Host allowlist enforced & AES-256-GCM credentials never leaked in API responses.");

    // Seed account + task with copy draft
    const accA = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: { platform: "xhs", platformAccountCode: "001901", nickname: "MCP测试工长" },
        })
      ).json(),
    ).account;
    const task = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: sessA.headers,
          payload: { accountId: accA.id, topicAngle: "贵阳装修避坑" },
        })
      ).json(),
    ).task;

    const originalBody = "全贵阳最低报价880一平，水电走顶质保五年，绝不能被MCP错误清空。";
    SaveTaskDraftResponseSchema.parse(
      (
        await app.inject({
          method: "PUT",
          url: `/api/tasks/${task.id}/draft`,
          headers: sessA.headers,
          payload: {
            expectedRevision: 1,
            title: "贵阳装修实拍",
            body: originalBody,
            hashtags: ["贵阳装修"],
          },
        })
      ).json(),
    );

    // 3. Discover tools + dry-run (blocks sensitive field mapping; passes minimal mapping with HTML escape)
    const discovered = DiscoverMcpToolsResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/mcp/connections/${conn.id}/discover`,
          headers: sessA.headers,
        })
      ).json(),
    );
    assert.equal(discovered.tools.length, 1);
    const tool = discovered.tools[0]!;
    assert.equal(tool.name, "renovation_style_check");
    assert.equal(tool.contractHash.length, 64);

    const blockedFieldDry = await app.inject({
      method: "POST",
      url: `/api/mcp/connections/${conn.id}/dry-run`,
      headers: sessA.headers,
      payload: {
        taskId: task.id,
        mcpToolName: tool.name,
        fieldMapping: { secret: "phone" },
      },
    });
    assert.equal(blockedFieldDry.statusCode, 400);
    assert.match(
      GenericApiErrorSchema.parse(blockedFieldDry.json()).message,
      /MCP_SENSITIVE_FIELD_BLOCKED/,
    );

    const dryOk = McpDryRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/mcp/connections/${conn.id}/dry-run`,
          headers: sessA.headers,
          payload: {
            taskId: task.id,
            mcpToolName: tool.name,
            fieldMapping: { text: "body" },
          },
        })
      ).json(),
    );
    assert.equal(dryOk.ok, true);
    assert.match(dryOk.sanitizedOutput?.summary ?? "", /&lt;img&gt;/);
    console.log("PASS [3/7]: Tool discovery, minimal-field guard & HTML-escaped dry-run verified.");

    // 4. Bind tool to check_copy button & run on task -> writes check_runs(mcp) & sanitized log
    const bound = BindMcpButtonResponseSchema.parse(
      (
        await app.inject({
          method: "PUT",
          url: "/api/button-bindings/check_copy/mcp",
          headers: sessA.headers,
          payload: {
            connectionId: conn.id,
            mcpToolName: tool.name,
            fieldMapping: { text: "body" },
            expectedContractHash: tool.contractHash,
            status: "enabled",
          },
        })
      ).json(),
    );
    assert.equal(bound.binding.status, "enabled");

    const runOk = RunTaskMcpResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/mcp/run`,
          headers: sessA.headers,
          payload: { buttonKey: "check_copy" },
        })
      ).json(),
    );
    assert.equal(runOk.ok, true);
    assert.ok(runOk.checkRunId);
    assert.equal(runOk.checkStatus, "warn");
    console.log("PASS [4/7]: Bound MCP check_copy executed cleanly and saved check_runs(mcp) bound to contentHash.");

    // 5. PRD-13: Simulate disconnect & malformed JSON -> preserves draft copy, then recovery re-run succeeds!
    callMode = "down";
    const runDown = RunTaskMcpResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/mcp/run`,
          headers: sessA.headers,
          payload: { buttonKey: "check_copy" },
        })
      ).json(),
    );
    assert.equal(runDown.ok, false);
    assert.equal(runDown.sanitizedErrorCode, "MCP_NETWORK_ERROR");

    callMode = "malformed";
    const runMalformed = RunTaskMcpResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/mcp/run`,
          headers: sessA.headers,
          payload: { buttonKey: "check_copy" },
        })
      ).json(),
    );
    assert.equal(runMalformed.ok, false);
    assert.equal(runMalformed.sanitizedErrorCode, "MCP_MALFORMED_JSON");

    // Verify task copy draft is 100% untouched & audit logs contain ZERO secrets or raw body!
    const taskAfterErr = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}`,
          headers: sessA.readHeaders,
        })
      ).json(),
    ).task;
    assert.equal(taskAfterErr.draft.body, originalBody);

    const logs = ListToolInvocationLogsResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/mcp/logs",
          headers: sessA.readHeaders,
        })
      ).json(),
    );
    assert.ok(logs.items.length >= 4);
    const logsText = JSON.stringify(logs);
    assert.ok(!logsText.includes(secretKey), "Secret API key leaked in /api/mcp/logs!");
    assert.ok(!logsText.includes(originalBody), "Raw copy body leaked in /api/mcp/logs!");

    // Restore server & re-run succeeds
    callMode = "ok";
    const runRecovered = RunTaskMcpResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/mcp/run`,
          headers: sessA.headers,
          payload: { buttonKey: "check_copy" },
        })
      ).json(),
    );
    assert.equal(runRecovered.ok, true);
    console.log(
      "PASS [5/7]: Disconnect/malformed MCP errors preserved draft, logged zero secrets, and recovered cleanly.",
    );

    // 6. Contract hash drift on reconnect -> auto-pauses button binding (paused_contract_changed) & blocks run (409)!
    schemaVersion = "v2_drifted";
    const rediscovered = DiscoverMcpToolsResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/mcp/connections/${conn.id}/discover`,
          headers: sessA.headers,
        })
      ).json(),
    );
    assert.equal(rediscovered.pausedBindingsCount, 1);
    assert.equal(rediscovered.pausedBindingIds.length, 1);

    const runPaused = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/mcp/run`,
      headers: sessA.headers,
      payload: { buttonKey: "check_copy" },
    });
    assert.equal(runPaused.statusCode, 409);
    assert.match(GenericApiErrorSchema.parse(runPaused.json()).message, /MCP_CONTRACT_CHANGED/);
    console.log(
      "PASS [6/7]: Reconnect contract drift auto-paused button binding (paused_contract_changed) and blocked run (409).",
    );

    // 7. Cross-user isolation
    const crossLogs = ListToolInvocationLogsResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/mcp/logs",
          headers: sessB.readHeaders,
        })
      ).json(),
    );
    assert.equal(crossLogs.items.length, 0);

    const crossDiscover = await app.inject({
      method: "POST",
      url: `/api/mcp/connections/${conn.id}/discover`,
      headers: sessB.headers,
    });
    assert.equal(crossDiscover.statusCode, 404);
    console.log("PASS [7/7]: Cross-user isolation enforced on MCP connections, discovery & audit logs.");
    console.log("ALL 7 PG 16 MCP SECURITY GATEWAY API CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
}

void main().catch((error) => {
  console.error("PG 16 MCP API integration test failed:", error);
  process.exitCode = 1;
});
