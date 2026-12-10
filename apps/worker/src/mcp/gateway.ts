import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import {
  MCP_SECURITY_LIMITS,
  type McpCopyCheckOutput,
  type McpDiscoveredTool,
  type McpErrorCode,
  computeMcpToolContractHash,
  parseMcpAllowedHosts,
  validateAndSanitizeMcpOutput,
} from "@work-image/shared";
import { isBlockedIpAddress } from "../media/image-security.js";

export class McpGatewayError extends Error {
  constructor(
    public readonly code: McpErrorCode,
    message: string,
    public readonly responseBytes = 0,
  ) {
    super(message);
    this.name = "McpGatewayError";
  }
}

export interface McpGatewaySecurityOptions {
  /** Comma-separated or Set of allowed hostnames (`MCP_ALLOWED_HOSTS`). Empty = deny all. */
  allowedHosts: Set<string> | string;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxConcurrencyPerConnection?: number;
  /**
   * Local automated tests ONLY: allows http://127.0.0.1 / localhost when explicitly in allowedHosts.
   * Must NEVER be enabled in production.
   */
  allowUnsafeLocalHttpForTests?: boolean;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  fetchFn?: typeof fetch;
}

export interface McpAuthCredentials {
  authHeaderName?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}

/**
 * Enforce Tech Spec §2.7 SSRF & Host Allowlist boundaries before every outbound MCP request:
 * 1. Only `https://` permitted (except explicit test-only local mock flag)
 * 2. Hostname must be explicitly listed in `MCP_ALLOWED_HOSTS` (default-deny)
 * 3. DNS resolution checked against private/loopback/metadata IP ranges
 */
export async function assertMcpEndpointAllowed(
  urlStr: string,
  options: McpGatewaySecurityOptions,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new McpGatewayError("MCP_SSRF_BLOCKED", `Invalid MCP URL: ${urlStr}`);
  }

  const allowedSet =
    typeof options.allowedHosts === "string"
      ? parseMcpAllowedHosts(options.allowedHosts)
      : options.allowedHosts;

  const isLocalTest = Boolean(options.allowUnsafeLocalHttpForTests);
  if (parsed.protocol !== "https:") {
    if (!(isLocalTest && parsed.protocol === "http:")) {
      throw new McpGatewayError(
        "MCP_SSRF_BLOCKED",
        `Disallowed protocol "${parsed.protocol}" (only https:// is permitted for remote MCP)`,
      );
    }
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!allowedSet.has(hostname)) {
    throw new McpGatewayError(
      "MCP_HOST_NOT_ALLOWED",
      `MCP host "${hostname}" is not in MCP_ALLOWED_HOSTS allowlist`,
    );
  }

  if (isLocalTest && (hostname === "127.0.0.1" || hostname === "localhost")) {
    return parsed;
  }

  if (isIPv4(hostname) || isIPv6(hostname)) {
    if (isBlockedIpAddress(hostname)) {
      throw new McpGatewayError(
        "MCP_SSRF_BLOCKED",
        `Blocked private, loopback, or cloud metadata IP: ${hostname}`,
      );
    }
    return parsed;
  }

  const resolver =
    options.dnsLookup ?? (async (host: string) => lookup(host, { all: true, verbatim: true }));

  let records: Array<{ address: string }>;
  try {
    records = await resolver(hostname);
  } catch {
    throw new McpGatewayError("MCP_NETWORK_ERROR", `Failed to resolve DNS for MCP host: ${hostname}`);
  }

  if (records.length === 0) {
    throw new McpGatewayError("MCP_SSRF_BLOCKED", `DNS returned no records for MCP host: ${hostname}`);
  }

  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new McpGatewayError(
        "MCP_SSRF_BLOCKED",
        `DNS for MCP host "${hostname}" resolved to blocked IP ${record.address}`,
      );
    }
  }

  return parsed;
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<{ text: string; bytes: number }> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new McpGatewayError(
        "MCP_RESPONSE_TOO_LARGE",
        `MCP response Content-Length (${declared}B) exceeds ${maxBytes}B limit`,
        declared,
      );
    }
  }

  if (!response.body) {
    const text = await response.text();
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > maxBytes) {
      throw new McpGatewayError(
        "MCP_RESPONSE_TOO_LARGE",
        `MCP response (${bytes}B) exceeds ${maxBytes}B limit`,
        bytes,
      );
    }
    return { text, bytes };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new McpGatewayError(
            "MCP_RESPONSE_TOO_LARGE",
            `MCP response stream exceeded ${maxBytes}B limit`,
            totalBytes,
          );
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }

  const combined = Buffer.concat(chunks);
  return { text: combined.toString("utf8"), bytes: totalBytes };
}

export class McpSecurityGateway {
  private readonly inFlightByConnection = new Map<string, number>();

  constructor(private readonly options: McpGatewaySecurityOptions) {}

  private acquireSlot(connectionId: string): void {
    const limit =
      this.options.maxConcurrencyPerConnection ?? MCP_SECURITY_LIMITS.maxConcurrencyPerConnection;
    const current = this.inFlightByConnection.get(connectionId) ?? 0;
    if (current >= limit) {
      throw new McpGatewayError(
        "MCP_CONCURRENCY_LIMIT",
        `MCP connection exceeded max concurrency limit (${limit})`,
      );
    }
    this.inFlightByConnection.set(connectionId, current + 1);
  }

  private releaseSlot(connectionId: string): void {
    const current = this.inFlightByConnection.get(connectionId) ?? 0;
    if (current <= 1) {
      this.inFlightByConnection.delete(connectionId);
    } else {
      this.inFlightByConnection.set(connectionId, current - 1);
    }
  }

  private async postJsonRpc(params: {
    connectionId: string;
    baseUrl: string;
    method: "tools/list" | "tools/call";
    rpcParams: Record<string, unknown>;
    credentials?: McpAuthCredentials;
    idempotentReadOnly?: boolean;
  }): Promise<{ result: unknown; responseBytes: number; durationMs: number }> {
    await assertMcpEndpointAllowed(params.baseUrl, this.options);

    const maxRetries = params.idempotentReadOnly
      ? MCP_SECURITY_LIMITS.maxIdempotentReadOnlyRetries
      : MCP_SECURITY_LIMITS.defaultRetries;
    const timeoutMs = this.options.timeoutMs ?? MCP_SECURITY_LIMITS.timeoutMs;
    const maxResponseBytes = this.options.maxResponseBytes ?? MCP_SECURITY_LIMITS.maxResponseBytes;
    const fetchImpl = this.options.fetchFn ?? fetch;

    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "application/json",
    };
    if (params.credentials?.customHeaders) {
      for (const [k, v] of Object.entries(params.credentials.customHeaders)) {
        headers[k] = v;
      }
    }
    if (params.credentials?.apiKey) {
      const headerName = params.credentials.authHeaderName || "Authorization";
      headers[headerName] =
        headerName.toLowerCase() === "authorization" &&
        !params.credentials.apiKey.toLowerCase().startsWith("bearer ")
          ? `Bearer ${params.credentials.apiKey}`
          : params.credentials.apiKey;
    }

    const requestBody = JSON.stringify({
      jsonrpc: "2.0",
      id: `${Date.now()}`,
      method: params.method,
      params: params.rpcParams,
    });

    this.acquireSlot(params.connectionId);
    const startedAt = Date.now();

    try {
      let attempt = 0;
      while (true) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const response = await fetchImpl(params.baseUrl, {
            method: "POST",
            headers,
            body: requestBody,
            redirect: "error", // Hard-disable redirects (§2.7)
            signal: controller.signal,
          });

          if (response.status >= 300 && response.status < 400) {
            throw new McpGatewayError(
              "MCP_REDIRECT_BLOCKED",
              `MCP endpoint attempted HTTP redirect (${response.status}) which is forbidden`,
            );
          }

          const { text, bytes } = await readBoundedResponseText(response, maxResponseBytes);
          if (!response.ok) {
            throw new McpGatewayError(
              "MCP_NETWORK_ERROR",
              `MCP endpoint returned HTTP ${response.status}`,
              bytes,
            );
          }

          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(text);
          } catch {
            throw new McpGatewayError(
              "MCP_MALFORMED_JSON",
              "MCP endpoint returned malformed JSON payload",
              bytes,
            );
          }

          if (!parsedJson || typeof parsedJson !== "object" || Array.isArray(parsedJson)) {
            throw new McpGatewayError(
              "MCP_MALFORMED_JSON",
              "MCP JSON-RPC response must be an object",
              bytes,
            );
          }

          const rpcObj = parsedJson as { result?: unknown; error?: { message?: string } };
          if (rpcObj.error) {
            throw new McpGatewayError(
              "MCP_NETWORK_ERROR",
              `MCP RPC error: ${rpcObj.error.message ?? "unknown"}`,
              bytes,
            );
          }

          return {
            result: rpcObj.result,
            responseBytes: bytes,
            durationMs: Date.now() - startedAt,
          };
        } catch (error) {
          clearTimeout(timer);

          let mapped: McpGatewayError;
          if (error instanceof McpGatewayError) {
            mapped = error;
          } else if (error instanceof Error && error.name === "AbortError") {
            mapped = new McpGatewayError(
              "MCP_TIMEOUT",
              `MCP request timed out after ${timeoutMs}ms`,
            );
          } else if (
            error instanceof TypeError &&
            /redirect/i.test(
              `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}`,
            )
          ) {
            mapped = new McpGatewayError(
              "MCP_REDIRECT_BLOCKED",
              "MCP endpoint attempted HTTP redirect which is forbidden",
            );
          } else {
            mapped = new McpGatewayError(
              "MCP_NETWORK_ERROR",
              `MCP network error: ${error instanceof Error ? error.message : String(error)}`,
            );
          }

          const retryable =
            attempt < maxRetries &&
            (mapped.code === "MCP_TIMEOUT" || mapped.code === "MCP_NETWORK_ERROR");
          if (retryable) {
            attempt += 1;
            continue;
          }
          throw mapped;
        } finally {
          clearTimeout(timer);
        }
      }
    } finally {
      this.releaseSlot(params.connectionId);
    }
  }

  /**
   * Call `tools/list` on a remote MCP endpoint and compute deterministic SHA-256 contract hashes.
   */
  async discoverTools(params: {
    connectionId: string;
    baseUrl: string;
    credentials?: McpAuthCredentials;
  }): Promise<{ tools: McpDiscoveredTool[]; responseBytes: number; durationMs: number }> {
    const { result, responseBytes, durationMs } = await this.postJsonRpc({
      connectionId: params.connectionId,
      baseUrl: params.baseUrl,
      method: "tools/list",
      rpcParams: {},
      credentials: params.credentials,
      idempotentReadOnly: false,
    });

    const rawTools =
      result && typeof result === "object" && Array.isArray((result as { tools?: unknown }).tools)
        ? ((result as { tools: unknown[] }).tools as Array<Record<string, unknown>>)
        : null;

    if (!rawTools) {
      throw new McpGatewayError(
        "MCP_OUTPUT_SCHEMA_INVALID",
        "MCP tools/list result must contain a tools array",
        responseBytes,
      );
    }

    const tools: McpDiscoveredTool[] = [];
    for (const item of rawTools) {
      if (!item || typeof item !== "object" || typeof item.name !== "string" || !item.name.trim()) {
        continue;
      }
      const inputSchema =
        item.inputSchema && typeof item.inputSchema === "object" && !Array.isArray(item.inputSchema)
          ? (item.inputSchema as Record<string, unknown>)
          : {};
      const annotations =
        item.annotations && typeof item.annotations === "object"
          ? (item.annotations as Record<string, unknown>)
          : {};

      tools.push({
        name: item.name.trim(),
        description: typeof item.description === "string" ? item.description.slice(0, 1000) : "",
        inputSchema,
        contractHash: computeMcpToolContractHash(inputSchema),
        idempotentReadOnly: Boolean(
          annotations.readOnlyHint === true && annotations.idempotentHint === true,
        ),
      });
    }

    return { tools, responseBytes, durationMs };
  }

  /**
   * Call `tools/call` on a remote MCP endpoint and validate + HTML-escape output against strict Zod Schema.
   */
  async invokeCopyCheckTool(params: {
    connectionId: string;
    baseUrl: string;
    toolName: string;
    argumentsPayload: Record<string, unknown>;
    credentials?: McpAuthCredentials;
    idempotentReadOnly?: boolean;
  }): Promise<{ output: McpCopyCheckOutput; responseBytes: number; durationMs: number }> {
    const { result, responseBytes, durationMs } = await this.postJsonRpc({
      connectionId: params.connectionId,
      baseUrl: params.baseUrl,
      method: "tools/call",
      rpcParams: {
        name: params.toolName,
        arguments: params.argumentsPayload,
      },
      credentials: params.credentials,
      idempotentReadOnly: params.idempotentReadOnly,
    });

    // Support both structuredContent (MCP spec 2025) and JSON-in-text content[0].text
    let candidatePayload: unknown = result;
    if (result && typeof result === "object" && !Array.isArray(result)) {
      const obj = result as { structuredContent?: unknown; content?: unknown };
      if (obj.structuredContent !== undefined) {
        candidatePayload = obj.structuredContent;
      } else if (Array.isArray(obj.content) && obj.content[0] && typeof obj.content[0] === "object") {
        const firstBlock = obj.content[0] as { type?: string; text?: string };
        if (firstBlock.type === "text" && typeof firstBlock.text === "string") {
          try {
            candidatePayload = JSON.parse(firstBlock.text);
          } catch {
            throw new McpGatewayError(
              "MCP_MALFORMED_JSON",
              "MCP tool text content is not valid JSON",
              responseBytes,
            );
          }
        }
      }
    }

    const validated = validateAndSanitizeMcpOutput(candidatePayload);
    if (!validated.ok) {
      throw new McpGatewayError("MCP_OUTPUT_SCHEMA_INVALID", validated.message, responseBytes);
    }

    return {
      output: validated.data,
      responseBytes,
      durationMs,
    };
  }
}
