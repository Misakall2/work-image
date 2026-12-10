import { lookup } from "node:dns/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import {
  type AppDatabase,
  accounts,
  buttonBindings,
  checkRuns,
  taskCopyDrafts,
  taskCopyVersions,
  tasks,
  toolConnections,
  toolInvocationLogs,
} from "@work-image/db";
import {
  type BindMcpButtonRequest,
  type ButtonBindingItem,
  type ButtonBindingStatus,
  type ButtonKey,
  type CheckRunStatus,
  type CreateMcpConnectionRequest,
  MCP_SECURITY_LIMITS,
  type McpCopyCheckOutput,
  type McpDiscoveredTool,
  McpDiscoveredToolSchema,
  type McpDryRunRequest,
  type McpErrorCode,
  type RunTaskMcpRequest,
  type SharedCredentialKeyRing,
  type ToolConnectionSummary,
  type ToolInvocationLogItem,
  buildMinimalMcpArguments,
  buildSanitizedMcpRequestSummary,
  buildSanitizedMcpResponseSummary,
  computeMcpToolContractHash,
  decryptSharedCredentials,
  encryptSharedCredentials,
  parseMcpAllowedHosts,
  parseSharedCredentialMasterKeys,
  validateAndSanitizeMcpOutput,
} from "@work-image/shared";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";

export interface McpAuthCredentialsPayload {
  authHeaderName?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}

export interface McpGatewayDelegate {
  discoverTools(params: {
    connectionId: string;
    baseUrl: string;
    credentials?: McpAuthCredentialsPayload;
  }): Promise<{ tools: McpDiscoveredTool[]; responseBytes: number; durationMs: number }>;
  invokeCopyCheckTool(params: {
    connectionId: string;
    baseUrl: string;
    toolName: string;
    argumentsPayload: Record<string, unknown>;
    credentials?: McpAuthCredentialsPayload;
    idempotentReadOnly?: boolean;
  }): Promise<{ output: McpCopyCheckOutput; responseBytes: number; durationMs: number }>;
}

export interface McpServiceOptions {
  allowedHosts?: Set<string> | string;
  allowUnsafeLocalHttpForTests?: boolean;
  credentialKeyRing?: SharedCredentialKeyRing;
  gatewayDelegate?: McpGatewayDelegate;
  timeoutMs?: number;
  maxResponseBytes?: number;
  dnsLookup?: (hostname: string) => Promise<Array<{ address: string }>>;
  now?: () => Date;
}

class ApiMcpGatewayError extends Error {
  constructor(
    public readonly code: McpErrorCode,
    message: string,
    public readonly responseBytes = 0,
  ) {
    super(message);
    this.name = "ApiMcpGatewayError";
  }
}

function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (isIPv4(ip)) return isBlockedIpv4(ip);
  if (!isIPv6(ip)) return true;
  const v4Dotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (v4Dotted?.[1]) return isBlockedIpv4(v4Dotted[1]);
  if (ip === "::1" || ip === "::") return true;
  const first = ip.split(":")[0] ?? "";
  if (first) {
    const word = Number.parseInt(first, 16);
    if ((word & 0xfe00) === 0xfc00 || (word & 0xffc0) === 0xfe80 || (word & 0xff00) === 0xff00) {
      return true;
    }
  }
  return false;
}

function toStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function parseDiscoveredTools(capabilities: Record<string, unknown> | null): McpDiscoveredTool[] {
  const parsed = z.array(McpDiscoveredToolSchema).safeParse(capabilities?.discoveredTools);
  return parsed.success ? parsed.data : [];
}

function mapConnectionRow(row: typeof toolConnections.$inferSelect): ToolConnectionSummary {
  return {
    id: row.id,
    kind: row.kind as ToolConnectionSummary["kind"],
    name: row.name,
    baseUrl: row.baseUrl,
    status: row.status as ToolConnectionSummary["status"],
    allowedTools: Array.isArray(row.allowedTools) ? row.allowedTools : [],
    discoveredTools: parseDiscoveredTools(row.capabilities),
    credentialKeyVersion: row.credentialKeyVersion,
    hasCredentials: row.encryptedCredentials.length > 0,
    lastTestedAt: row.lastTestedAt ? row.lastTestedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function createDefaultKeyRing(): SharedCredentialKeyRing {
  const raw = process.env.CREDENTIAL_MASTER_KEYS;
  const activeVer = Number(process.env.CREDENTIAL_ACTIVE_KEY_VERSION ?? "1");
  if (raw && raw.trim().length > 0) {
    try {
      return parseSharedCredentialMasterKeys(raw, activeVer);
    } catch {
      // Fall through to ephemeral local dev ring if placeholder env is used
    }
  }
  const ephemeral = randomBytes(32).toString("base64");
  return parseSharedCredentialMasterKeys(`1:${ephemeral}`, 1);
}

async function readBoundedText(response: Response, maxBytes: number): Promise<{ text: string; bytes: number }> {
  const cl = response.headers.get("content-length");
  if (cl && Number(cl) > maxBytes) {
    throw new ApiMcpGatewayError("MCP_RESPONSE_TOO_LARGE", `MCP response exceeds ${maxBytes}B`, Number(cl));
  }
  if (!response.body) {
    const text = await response.text();
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > maxBytes) {
      throw new ApiMcpGatewayError("MCP_RESPONSE_TOO_LARGE", `MCP response exceeds ${maxBytes}B`, bytes);
    }
    return { text, bytes };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new ApiMcpGatewayError("MCP_RESPONSE_TOO_LARGE", `MCP response exceeded ${maxBytes}B`, total);
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return { text: Buffer.concat(chunks).toString("utf8"), bytes: total };
}

export class McpService {
  private readonly allowedHosts: Set<string>;
  private readonly allowUnsafeLocalHttpForTests: boolean;
  private readonly keyRing: SharedCredentialKeyRing;
  private readonly gatewayDelegate: McpGatewayDelegate;
  private readonly nowFn: () => Date;
  private readonly dnsLookup: (hostname: string) => Promise<Array<{ address: string }>>;

  constructor(
    private readonly db: AppDatabase,
    options: McpServiceOptions = {},
  ) {
    const rawHosts = options.allowedHosts ?? process.env.MCP_ALLOWED_HOSTS ?? "";
    this.allowedHosts = typeof rawHosts === "string" ? parseMcpAllowedHosts(rawHosts) : rawHosts;
    this.allowUnsafeLocalHttpForTests = Boolean(options.allowUnsafeLocalHttpForTests);
    this.keyRing = options.credentialKeyRing ?? createDefaultKeyRing();
    this.nowFn = options.now ?? (() => new Date());
    this.dnsLookup =
      options.dnsLookup ?? (async (host: string) => lookup(host, { all: true, verbatim: true }));
    this.gatewayDelegate = options.gatewayDelegate ?? this.createDefaultGatewayDelegate(options);
  }

  private async assertEndpointAllowed(baseUrl: string): Promise<URL> {
    let parsed: URL;
    try {
      parsed = new URL(baseUrl);
    } catch {
      throw new ApiMcpGatewayError("MCP_SSRF_BLOCKED", `Invalid URL: ${baseUrl}`);
    }

    if (parsed.protocol !== "https:") {
      if (!(this.allowUnsafeLocalHttpForTests && parsed.protocol === "http:")) {
        throw new ApiMcpGatewayError(
          "MCP_SSRF_BLOCKED",
          `仅允许 https:// 远程 MCP 地址（收到 ${parsed.protocol}）`,
        );
      }
    }

    const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!this.allowedHosts.has(hostname)) {
      throw new ApiMcpGatewayError(
        "MCP_HOST_NOT_ALLOWED",
        `主机 "${hostname}" 不在 MCP_ALLOWED_HOSTS 白名单内`,
      );
    }

    if (this.allowUnsafeLocalHttpForTests && (hostname === "127.0.0.1" || hostname === "localhost")) {
      return parsed;
    }

    if (isIPv4(hostname) || isIPv6(hostname)) {
      if (isBlockedIp(hostname)) {
        throw new ApiMcpGatewayError("MCP_SSRF_BLOCKED", `禁止访问私网或云元数据 IP: ${hostname}`);
      }
      return parsed;
    }

    let records: Array<{ address: string }>;
    try {
      records = await this.dnsLookup(hostname);
    } catch {
      throw new ApiMcpGatewayError("MCP_NETWORK_ERROR", `DNS 解析失败: ${hostname}`);
    }
    if (records.length === 0 || records.some((r) => isBlockedIp(r.address))) {
      throw new ApiMcpGatewayError("MCP_SSRF_BLOCKED", `DNS 解析命中禁止的私网/元数据地址`);
    }

    return parsed;
  }

  private createDefaultGatewayDelegate(options: McpServiceOptions): McpGatewayDelegate {
    const timeoutMs = options.timeoutMs ?? MCP_SECURITY_LIMITS.timeoutMs;
    const maxResponseBytes = options.maxResponseBytes ?? MCP_SECURITY_LIMITS.maxResponseBytes;

    const callRpc = async (
      baseUrl: string,
      method: "tools/list" | "tools/call",
      rpcParams: Record<string, unknown>,
      credentials?: McpAuthCredentialsPayload,
    ) => {
      await this.assertEndpointAllowed(baseUrl);
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
        ...(credentials?.customHeaders ?? {}),
      };
      if (credentials?.apiKey) {
        const hdr = credentials.authHeaderName || "Authorization";
        headers[hdr] =
          hdr.toLowerCase() === "authorization" &&
          !credentials.apiKey.toLowerCase().startsWith("bearer ")
            ? `Bearer ${credentials.apiKey}`
            : credentials.apiKey;
      }

      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(baseUrl, {
          method: "POST",
          headers,
          body: JSON.stringify({ jsonrpc: "2.0", id: `${Date.now()}`, method, params: rpcParams }),
          redirect: "error",
          signal: controller.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          throw new ApiMcpGatewayError("MCP_REDIRECT_BLOCKED", "MCP 禁止 HTTP 重定向");
        }
        const { text, bytes } = await readBoundedText(res, maxResponseBytes);
        if (!res.ok) {
          throw new ApiMcpGatewayError("MCP_NETWORK_ERROR", `HTTP ${res.status}`, bytes);
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new ApiMcpGatewayError("MCP_MALFORMED_JSON", "MCP 返回畸形 JSON", bytes);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new ApiMcpGatewayError("MCP_MALFORMED_JSON", "MCP 响应必须为 JSON 对象", bytes);
        }
        const obj = parsed as { result?: unknown; error?: { message?: string } };
        if (obj.error) {
          throw new ApiMcpGatewayError("MCP_NETWORK_ERROR", obj.error.message ?? "RPC error", bytes);
        }
        return { result: obj.result, responseBytes: bytes, durationMs: Date.now() - started };
      } catch (error) {
        if (error instanceof ApiMcpGatewayError) throw error;
        if (error instanceof Error && error.name === "AbortError") {
          throw new ApiMcpGatewayError("MCP_TIMEOUT", `请求超时 (${timeoutMs}ms)`);
        }
        throw new ApiMcpGatewayError(
          "MCP_NETWORK_ERROR",
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        clearTimeout(timer);
      }
    };

    return {
      discoverTools: async ({ baseUrl, credentials }) => {
        const { result, responseBytes, durationMs } = await callRpc(baseUrl, "tools/list", {}, credentials);
        const rawTools =
          result && typeof result === "object" && Array.isArray((result as { tools?: unknown }).tools)
            ? ((result as { tools: unknown[] }).tools as Array<Record<string, unknown>>)
            : null;
        if (!rawTools) {
          throw new ApiMcpGatewayError("MCP_OUTPUT_SCHEMA_INVALID", "tools/list 缺少 tools 数组", responseBytes);
        }
        const tools: McpDiscoveredTool[] = [];
        for (const item of rawTools) {
          if (!item || typeof item !== "object" || typeof item.name !== "string" || !item.name.trim()) continue;
          const schema =
            item.inputSchema && typeof item.inputSchema === "object" && !Array.isArray(item.inputSchema)
              ? (item.inputSchema as Record<string, unknown>)
              : {};
          const ann =
            item.annotations && typeof item.annotations === "object"
              ? (item.annotations as Record<string, unknown>)
              : {};
          tools.push({
            name: item.name.trim(),
            description: typeof item.description === "string" ? item.description.slice(0, 1000) : "",
            inputSchema: schema,
            contractHash: computeMcpToolContractHash(schema),
            idempotentReadOnly: Boolean(ann.readOnlyHint === true && ann.idempotentHint === true),
          });
        }
        return { tools, responseBytes, durationMs };
      },
      invokeCopyCheckTool: async ({ baseUrl, toolName, argumentsPayload, credentials }) => {
        const { result, responseBytes, durationMs } = await callRpc(
          baseUrl,
          "tools/call",
          { name: toolName, arguments: argumentsPayload },
          credentials,
        );
        let candidate: unknown = result;
        if (result && typeof result === "object" && !Array.isArray(result)) {
          const obj = result as { structuredContent?: unknown; content?: unknown };
          if (obj.structuredContent !== undefined) {
            candidate = obj.structuredContent;
          } else if (Array.isArray(obj.content) && obj.content[0] && typeof obj.content[0] === "object") {
            const first = obj.content[0] as { type?: string; text?: string };
            if (first.type === "text" && typeof first.text === "string") {
              try {
                candidate = JSON.parse(first.text);
              } catch {
                throw new ApiMcpGatewayError("MCP_MALFORMED_JSON", "MCP 文本响应非合法 JSON", responseBytes);
              }
            }
          }
        }
        const validated = validateAndSanitizeMcpOutput(candidate);
        if (!validated.ok) {
          throw new ApiMcpGatewayError("MCP_OUTPUT_SCHEMA_INVALID", validated.message, responseBytes);
        }
        return { output: validated.data, responseBytes, durationMs };
      },
    };
  }

  async createConnection(
    ownerUserId: string,
    input: CreateMcpConnectionRequest,
  ): Promise<ToolConnectionSummary> {
    try {
      await this.assertEndpointAllowed(input.baseUrl);
    } catch (error) {
      if (error instanceof ApiMcpGatewayError) {
        throw new AppContractError(400, "VALIDATION_ERROR", `${error.code}: ${error.message}`);
      }
      throw error;
    }

    const now = this.nowFn();
    const connectionId = randomUUID();
    const encrypted = encryptSharedCredentials(
      {
        authHeaderName: input.authHeaderName,
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
        customHeaders: input.customHeaders,
      },
      { ownerUserId, connectionId },
      this.keyRing,
    );

    const [inserted] = await this.db
      .insert(toolConnections)
      .values({
        id: connectionId,
        ownerUserId,
        kind: "remote_mcp",
        name: input.name,
        baseUrl: input.baseUrl,
        credentialKeyVersion: encrypted.keyVersion,
        encryptedCredentials: encrypted.encryptedCredentials,
        allowedTools: [],
        capabilities: { discoveredTools: [] },
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    return mapConnectionRow(inserted!);
  }

  async listConnections(ownerUserId: string): Promise<ToolConnectionSummary[]> {
    const rows = await this.db
      .select()
      .from(toolConnections)
      .where(and(eq(toolConnections.ownerUserId, ownerUserId), eq(toolConnections.kind, "remote_mcp")))
      .orderBy(desc(toolConnections.updatedAt));
    return rows.map(mapConnectionRow);
  }

  private async getOwnedConnectionOrThrow(ownerUserId: string, connectionId: string) {
    const [row] = await this.db
      .select()
      .from(toolConnections)
      .where(
        and(
          eq(toolConnections.id, connectionId),
          eq(toolConnections.ownerUserId, ownerUserId),
          eq(toolConnections.kind, "remote_mcp"),
        ),
      )
      .limit(1);
    if (!row) {
      throw new AppContractError(404, "NOT_FOUND", "MCP connection not found");
    }
    return row;
  }

  /**
   * Reconnect & discover MCP tools, storing SHA-256 contract hashes.
   * Automatically pauses any enabled button_bindings whose tool disappeared or changed `contract_hash` (§2.7).
   */
  async discoverTools(
    ownerUserId: string,
    connectionId: string,
  ): Promise<{
    connection: ToolConnectionSummary;
    tools: McpDiscoveredTool[];
    pausedBindingsCount: number;
    pausedBindingIds: string[];
  }> {
    const conn = await this.getOwnedConnectionOrThrow(ownerUserId, connectionId);
    const now = this.nowFn();
    const creds = decryptSharedCredentials(
      conn.encryptedCredentials,
      conn.credentialKeyVersion,
      { ownerUserId, connectionId: conn.id },
      this.keyRing,
    ) as McpAuthCredentialsPayload;

    const started = Date.now();
    try {
      const discovered = await this.gatewayDelegate.discoverTools({
        connectionId: conn.id,
        baseUrl: conn.baseUrl,
        credentials: creds,
      });

      const toolByName = new Map(discovered.tools.map((t) => [t.name, t]));
      const pausedBindingIds: string[] = [];

      const updatedConn = await this.db.transaction(async (tx) => {
        const [updated] = await tx
          .update(toolConnections)
          .set({
            capabilities: { discoveredTools: discovered.tools },
            status: "active",
            lastTestedAt: now,
            updatedAt: now,
          })
          .where(eq(toolConnections.id, conn.id))
          .returning();

        // Detect contract drift across all active bindings pointing to this connection!
        const activeBindings = await tx
          .select()
          .from(buttonBindings)
          .where(
            and(
              eq(buttonBindings.ownerUserId, ownerUserId),
              eq(buttonBindings.targetType, "mcp"),
              eq(buttonBindings.targetConnectionId, conn.id),
              eq(buttonBindings.status, "enabled"),
            ),
          );

        for (const binding of activeBindings) {
          const latestTool = binding.mcpToolName ? toolByName.get(binding.mcpToolName) : undefined;
          const savedHash = binding.contractHash?.trim() ?? "";
          if (!latestTool || latestTool.contractHash !== savedHash) {
            await tx
              .update(buttonBindings)
              .set({ status: "paused_contract_changed", updatedAt: now })
              .where(eq(buttonBindings.id, binding.id));
            pausedBindingIds.push(binding.id);
          }
        }

        await tx.insert(toolInvocationLogs).values({
          ownerUserId,
          taskId: null,
          copyVersionId: null,
          connectionId: conn.id,
          action: "mcp.discover",
          status: "succeeded",
          durationMs: discovered.durationMs,
          requestSummary: { method: "tools/list" },
          responseSummary: buildSanitizedMcpResponseSummary({
            responseBytes: discovered.responseBytes,
            toolsDiscovered: discovered.tools.length,
          }),
          sanitizedErrorCode: null,
          createdAt: now,
        });

        return updated!;
      });

      return {
        connection: mapConnectionRow(updatedConn),
        tools: discovered.tools,
        pausedBindingsCount: pausedBindingIds.length,
        pausedBindingIds,
      };
    } catch (error) {
      const errCode: McpErrorCode =
        error instanceof ApiMcpGatewayError ? error.code : "MCP_NETWORK_ERROR";
      const errMsg = error instanceof Error ? error.message : String(error);

      await this.db.insert(toolInvocationLogs).values({
        ownerUserId,
        taskId: null,
        copyVersionId: null,
        connectionId: conn.id,
        action: "mcp.discover",
        status: "failed",
        durationMs: Date.now() - started,
        requestSummary: { method: "tools/list" },
        responseSummary: {},
        sanitizedErrorCode: errCode,
        createdAt: now,
      });

      throw new AppContractError(502, "UPSTREAM_ERROR", `${errCode}: ${errMsg}`);
    }
  }

  private async loadTaskFields(ownerUserId: string, taskId: string) {
    const [row] = await this.db
      .select({ task: tasks, draft: taskCopyDrafts, account: accounts })
      .from(tasks)
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .innerJoin(
        accounts,
        and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    if (!row) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    const [currentVer] = await this.db
      .select({ id: taskCopyVersions.id })
      .from(taskCopyVersions)
      .where(
        and(
          eq(taskCopyVersions.taskId, row.task.id),
          eq(taskCopyVersions.ownerUserId, ownerUserId),
          eq(taskCopyVersions.isCurrent, true),
        ),
      )
      .orderBy(desc(taskCopyVersions.versionNo))
      .limit(1);

    return {
      task: row.task,
      draft: row.draft,
      currentVersionId: currentVer?.id ?? null,
      fields: {
        title: row.draft.title,
        body: row.draft.body,
        hashtags: Array.isArray(row.draft.hashtags) ? row.draft.hashtags : [],
        city: row.account.city ?? "",
        trade_role: row.account.tradeRole ?? "",
        topic_angle: row.task.topicAngle ?? "",
        opening_hook: row.task.openingHook ?? "",
        main_selling_point: row.task.mainSellingPoint ?? "",
      },
    };
  }

  async dryRunTool(
    ownerUserId: string,
    connectionId: string,
    input: McpDryRunRequest,
  ): Promise<{
    connectionId: string;
    mcpToolName: string;
    contractHash: string;
    ok: boolean;
    durationMs: number;
    sanitizedOutput: McpCopyCheckOutput | null;
    sanitizedErrorCode: McpErrorCode | null;
    errorMessage: string | null;
    logId: string;
  }> {
    const conn = await this.getOwnedConnectionOrThrow(ownerUserId, connectionId);
    const tools = parseDiscoveredTools(conn.capabilities);
    const tool = tools.find((t) => t.name === input.mcpToolName);
    if (!tool) {
      throw new AppContractError(
        404,
        "NOT_FOUND",
        `工具 "${input.mcpToolName}" 未在连接已发现清单中，请先拉取工具清单`,
      );
    }

    const taskData = await this.loadTaskFields(ownerUserId, input.taskId);
    const minimal = buildMinimalMcpArguments(input.fieldMapping, taskData.fields);
    if (!minimal.ok) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `MCP_SENSITIVE_FIELD_BLOCKED: 禁止将未授权或敏感字段 "${minimal.blockedField}" 映射给外部 MCP`,
      );
    }

    const creds = decryptSharedCredentials(
      conn.encryptedCredentials,
      conn.credentialKeyVersion,
      { ownerUserId, connectionId: conn.id },
      this.keyRing,
    ) as McpAuthCredentialsPayload;

    const now = this.nowFn();
    const requestSummary = buildSanitizedMcpRequestSummary({
      mcpToolName: tool.name,
      sentFields: minimal.sentFields,
      payloadBytes: Buffer.byteLength(JSON.stringify(minimal.args), "utf8"),
    });

    const started = Date.now();
    try {
      const res = await this.gatewayDelegate.invokeCopyCheckTool({
        connectionId: conn.id,
        baseUrl: conn.baseUrl,
        toolName: tool.name,
        argumentsPayload: minimal.args,
        credentials: creds,
        idempotentReadOnly: tool.idempotentReadOnly,
      });

      const [log] = await this.db
        .insert(toolInvocationLogs)
        .values({
          ownerUserId,
          taskId: taskData.task.id,
          copyVersionId: taskData.currentVersionId,
          connectionId: conn.id,
          action: `mcp.dry_run:${tool.name}`,
          status: "succeeded",
          durationMs: res.durationMs,
          requestSummary,
          responseSummary: buildSanitizedMcpResponseSummary({
            responseBytes: res.responseBytes,
            status: res.output.status,
            suggestionCount: res.output.suggestions.length,
          }),
          sanitizedErrorCode: null,
          createdAt: now,
        })
        .returning({ id: toolInvocationLogs.id });

      return {
        connectionId: conn.id,
        mcpToolName: tool.name,
        contractHash: tool.contractHash,
        ok: true,
        durationMs: res.durationMs,
        sanitizedOutput: res.output,
        sanitizedErrorCode: null,
        errorMessage: null,
        logId: log!.id,
      };
    } catch (error) {
      const errCode: McpErrorCode =
        error instanceof ApiMcpGatewayError ? error.code : "MCP_NETWORK_ERROR";
      const errMsg = error instanceof Error ? error.message : String(error);
      const durationMs = Date.now() - started;

      const [log] = await this.db
        .insert(toolInvocationLogs)
        .values({
          ownerUserId,
          taskId: taskData.task.id,
          copyVersionId: taskData.currentVersionId,
          connectionId: conn.id,
          action: `mcp.dry_run:${tool.name}`,
          status: "failed",
          durationMs,
          requestSummary,
          responseSummary: {},
          sanitizedErrorCode: errCode,
          createdAt: now,
        })
        .returning({ id: toolInvocationLogs.id });

      return {
        connectionId: conn.id,
        mcpToolName: tool.name,
        contractHash: tool.contractHash,
        ok: false,
        durationMs,
        sanitizedOutput: null,
        sanitizedErrorCode: errCode,
        errorMessage: errMsg,
        logId: log!.id,
      };
    }
  }

  async bindMcpButton(
    ownerUserId: string,
    buttonKey: ButtonKey,
    input: BindMcpButtonRequest,
  ): Promise<{ binding: ButtonBindingItem; contractHash: string }> {
    const conn = await this.getOwnedConnectionOrThrow(ownerUserId, input.connectionId);
    const tools = parseDiscoveredTools(conn.capabilities);
    const tool = tools.find((t) => t.name === input.mcpToolName);
    if (!tool) {
      throw new AppContractError(
        404,
        "NOT_FOUND",
        `工具 "${input.mcpToolName}" 不在已发现清单中，请先拉取工具清单并试运行`,
      );
    }
    if (tool.contractHash !== input.expectedContractHash) {
      throw new AppContractError(
        409,
        "CONFLICT",
        "MCP_CONTRACT_CHANGED: 工具契约哈希已变更，请重新试运行确认后再绑定",
      );
    }

    // Validate field mapping against minimal allowed source fields before binding!
    const fieldCheck = buildMinimalMcpArguments(input.fieldMapping, {});
    if (!fieldCheck.ok) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `MCP_SENSITIVE_FIELD_BLOCKED: 禁止映射未授权或敏感字段 "${fieldCheck.blockedField}"`,
      );
    }

    const now = this.nowFn();
    const row = await this.db.transaction(async (tx) => {
      const nextAllowed = Array.from(new Set([...(conn.allowedTools ?? []), tool.name]));
      await tx
        .update(toolConnections)
        .set({ allowedTools: nextAllowed, updatedAt: now })
        .where(eq(toolConnections.id, conn.id));

      const [existing] = await tx
        .select()
        .from(buttonBindings)
        .where(
          and(
            eq(buttonBindings.ownerUserId, ownerUserId),
            eq(buttonBindings.buttonKey, buttonKey),
            eq(buttonBindings.targetType, "mcp"),
          ),
        )
        .limit(1);

      if (existing) {
        const [updated] = await tx
          .update(buttonBindings)
          .set({
            targetConnectionId: conn.id,
            mcpToolName: tool.name,
            contractHash: tool.contractHash,
            fieldMapping: input.fieldMapping,
            status: input.status,
            updatedAt: now,
          })
          .where(eq(buttonBindings.id, existing.id))
          .returning();
        return updated!;
      }

      const [inserted] = await tx
        .insert(buttonBindings)
        .values({
          ownerUserId,
          buttonKey,
          targetType: "mcp",
          targetTemplateId: null,
          targetConnectionId: conn.id,
          mcpToolName: tool.name,
          contractHash: tool.contractHash,
          fieldMapping: input.fieldMapping,
          status: input.status,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return inserted!;
    });

    return {
      contractHash: tool.contractHash,
      binding: {
        id: row.id,
        buttonKey: row.buttonKey as ButtonKey,
        targetType: "mcp",
        targetTemplateId: null,
        targetTemplateName: null,
        targetConnectionId: conn.id,
        mcpToolName: tool.name,
        fieldMapping: toStringRecord(row.fieldMapping),
        status: row.status as ButtonBindingStatus,
        dependencyStatus: null,
        updatedAt: row.updatedAt.toISOString(),
      },
    };
  }

  /**
   * Run bound MCP tool on a task (e.g. `check_copy` button):
   * - Blocks if `paused_contract_changed` (409) or disabled (404/409).
   * - On success: writes `check_runs(check_type='mcp', content_hash=draft.contentHash)` + sanitized audit log.
   * - On timeout / disconnect / malformed JSON / schema mismatch: writes sanitized audit log & returns
   *   `ok: false` WITHOUT modifying or clearing existing draft copy or builtin check results (PRD-13)!
   */
  async runMcpOnTask(
    ownerUserId: string,
    taskId: string,
    input: RunTaskMcpRequest,
  ): Promise<{
    taskId: string;
    buttonKey: ButtonKey;
    connectionId: string;
    mcpToolName: string;
    ok: boolean;
    checkRunId: string | null;
    checkStatus: CheckRunStatus | null;
    contentHash: string;
    durationMs: number;
    sanitizedOutput: McpCopyCheckOutput | null;
    sanitizedErrorCode: McpErrorCode | null;
    errorMessage: string | null;
    logId: string;
  }> {
    const [binding] = await this.db
      .select()
      .from(buttonBindings)
      .where(
        and(
          eq(buttonBindings.ownerUserId, ownerUserId),
          eq(buttonBindings.buttonKey, input.buttonKey),
          eq(buttonBindings.targetType, "mcp"),
        ),
      )
      .limit(1);

    if (!binding || !binding.targetConnectionId || !binding.mcpToolName) {
      throw new AppContractError(404, "NOT_FOUND", `业务按钮「${input.buttonKey}」尚未绑定 MCP 工具`);
    }
    if (binding.status === "paused_contract_changed") {
      throw new AppContractError(
        409,
        "CONFLICT",
        "MCP_CONTRACT_CHANGED: 远端 MCP 工具契约已变化，按钮已自动暂停，请重新映射字段并试运行后再启用",
      );
    }
    if (binding.status !== "enabled") {
      throw new AppContractError(409, "CONFLICT", "MCP 按钮绑定当前已停用");
    }

    const conn = await this.getOwnedConnectionOrThrow(ownerUserId, binding.targetConnectionId);
    if (!conn.allowedTools.includes(binding.mcpToolName)) {
      throw new AppContractError(403, "FORBIDDEN", `MCP_TOOL_NOT_ALLOWED: 工具未在允许清单内`);
    }

    const taskData = await this.loadTaskFields(ownerUserId, taskId);
    const fieldMapping = toStringRecord(binding.fieldMapping);
    const minimal = buildMinimalMcpArguments(fieldMapping, taskData.fields);
    if (!minimal.ok) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `MCP_SENSITIVE_FIELD_BLOCKED: 禁止传输敏感字段 "${minimal.blockedField}"`,
      );
    }

    const creds = decryptSharedCredentials(
      conn.encryptedCredentials,
      conn.credentialKeyVersion,
      { ownerUserId, connectionId: conn.id },
      this.keyRing,
    ) as McpAuthCredentialsPayload;

    const now = this.nowFn();
    const contentHash = taskData.draft.contentHash.trim();
    const requestSummary = buildSanitizedMcpRequestSummary({
      mcpToolName: binding.mcpToolName,
      sentFields: minimal.sentFields,
      payloadBytes: Buffer.byteLength(JSON.stringify(minimal.args), "utf8"),
    });

    const tools = parseDiscoveredTools(conn.capabilities);
    const toolMeta = tools.find((t) => t.name === binding.mcpToolName);

    const started = Date.now();
    try {
      const res = await this.gatewayDelegate.invokeCopyCheckTool({
        connectionId: conn.id,
        baseUrl: conn.baseUrl,
        toolName: binding.mcpToolName,
        argumentsPayload: minimal.args,
        credentials: creds,
        idempotentReadOnly: toolMeta?.idempotentReadOnly ?? false,
      });

      const [createdCheck] = await this.db
        .insert(checkRuns)
        .values({
          ownerUserId,
          taskId: taskData.task.id,
          copyVersionId: taskData.currentVersionId,
          contentHash,
          checkType: "mcp",
          toolConnectionId: conn.id,
          status: res.output.status,
          sanitizedResult: {
            mcpToolName: binding.mcpToolName,
            summary: res.output.summary,
            suggestions: res.output.suggestions,
          },
          createdAt: now,
        })
        .returning({ id: checkRuns.id });

      const [log] = await this.db
        .insert(toolInvocationLogs)
        .values({
          ownerUserId,
          taskId: taskData.task.id,
          copyVersionId: taskData.currentVersionId,
          connectionId: conn.id,
          action: `mcp.invoke:${binding.mcpToolName}`,
          status: "succeeded",
          durationMs: res.durationMs,
          requestSummary,
          responseSummary: buildSanitizedMcpResponseSummary({
            responseBytes: res.responseBytes,
            status: res.output.status,
            suggestionCount: res.output.suggestions.length,
          }),
          sanitizedErrorCode: null,
          createdAt: now,
        })
        .returning({ id: toolInvocationLogs.id });

      return {
        taskId: taskData.task.id,
        buttonKey: input.buttonKey,
        connectionId: conn.id,
        mcpToolName: binding.mcpToolName,
        ok: true,
        checkRunId: createdCheck!.id,
        checkStatus: res.output.status,
        contentHash,
        durationMs: res.durationMs,
        sanitizedOutput: res.output,
        sanitizedErrorCode: null,
        errorMessage: null,
        logId: log!.id,
      };
    } catch (error) {
      const errCode: McpErrorCode =
        error instanceof ApiMcpGatewayError ? error.code : "MCP_NETWORK_ERROR";
      const errMsg = error instanceof Error ? error.message : String(error);
      const durationMs = Date.now() - started;

      const [log] = await this.db
        .insert(toolInvocationLogs)
        .values({
          ownerUserId,
          taskId: taskData.task.id,
          copyVersionId: taskData.currentVersionId,
          connectionId: conn.id,
          action: `mcp.invoke:${binding.mcpToolName}`,
          status: "failed",
          durationMs,
          requestSummary,
          responseSummary: {},
          sanitizedErrorCode: errCode,
          createdAt: now,
        })
        .returning({ id: toolInvocationLogs.id });

      return {
        taskId: taskData.task.id,
        buttonKey: input.buttonKey,
        connectionId: conn.id,
        mcpToolName: binding.mcpToolName,
        ok: false,
        checkRunId: null,
        checkStatus: null,
        contentHash,
        durationMs,
        sanitizedOutput: null,
        sanitizedErrorCode: errCode,
        errorMessage: errMsg,
        logId: log!.id,
      };
    }
  }

  async listLogs(ownerUserId: string, limit = 50): Promise<ToolInvocationLogItem[]> {
    const rows = await this.db
      .select()
      .from(toolInvocationLogs)
      .where(eq(toolInvocationLogs.ownerUserId, ownerUserId))
      .orderBy(desc(toolInvocationLogs.createdAt))
      .limit(limit);

    return rows.map((r) => ({
      id: r.id,
      taskId: r.taskId,
      copyVersionId: r.copyVersionId,
      connectionId: r.connectionId,
      action: r.action,
      status: r.status,
      durationMs: r.durationMs,
      requestSummary: r.requestSummary ?? {},
      responseSummary: r.responseSummary ?? {},
      sanitizedErrorCode: r.sanitizedErrorCode,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}
