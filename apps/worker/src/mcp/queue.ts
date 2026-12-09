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
  MCP_INVOKE_QUEUE_NAME,
  type McpDiscoveredTool,
  type McpErrorCode,
  type McpInvokeJobPayload,
  McpInvokeJobPayloadSchema,
  type SharedCredentialKeyRing,
  buildMinimalMcpArguments,
  buildSanitizedMcpRequestSummary,
  buildSanitizedMcpResponseSummary,
  decryptSharedCredentials,
} from "@work-image/shared";
import { and, desc, eq, isNull } from "drizzle-orm";
import type PgBoss from "pg-boss";
import {
  type McpAuthCredentials,
  McpGatewayError,
  type McpSecurityGateway,
} from "./gateway.js";

function toStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export interface ProcessMcpInvokeOutcome {
  ok: boolean;
  taskId: string;
  connectionId: string;
  mcpToolName: string;
  checkRunId: string | null;
  logId: string;
  sanitizedErrorCode: McpErrorCode | null;
}

/**
 * Worker-side MCP execution handler (Tech Spec §2.7):
 * - Decrypts AES-256-GCM credentials inside Worker ONLY (never exposed to web/logs)
 * - Enforces tool allowlist, contract_hash lock (auto-pauses binding on drift), minimal field projection
 * - Calls remote MCP via McpSecurityGateway (SSRF/Host Allowlist/256KB/15s/Zod schema/HTML escape)
 * - Writes `check_runs(check_type='mcp', content_hash=...)` on success & sanitized `tool_invocation_logs` always
 * - On ANY error/timeout/disconnect/schema mismatch, preserves existing task draft & builtin checks 100% intact!
 */
export async function processMcpInvokeJob(params: {
  db: AppDatabase;
  gateway: McpSecurityGateway;
  keyRing: SharedCredentialKeyRing;
  payload: McpInvokeJobPayload;
  nowFn?: () => Date;
}): Promise<ProcessMcpInvokeOutcome> {
  const { db, gateway, keyRing, payload } = params;
  const now = (params.nowFn ?? (() => new Date()))();

  const [binding] = await db
    .select()
    .from(buttonBindings)
    .where(
      and(
        eq(buttonBindings.ownerUserId, payload.ownerUserId),
        eq(buttonBindings.buttonKey, payload.buttonKey),
        eq(buttonBindings.targetType, "mcp"),
      ),
    )
    .limit(1);

  if (!binding || !binding.targetConnectionId || !binding.mcpToolName) {
    throw new Error(`No MCP button binding found for ${payload.buttonKey}`);
  }
  if (binding.status !== "enabled") {
    throw new McpGatewayError(
      binding.status === "paused_contract_changed"
        ? "MCP_CONTRACT_CHANGED"
        : "MCP_CONNECTION_DISABLED",
      `MCP binding is currently ${binding.status}`,
    );
  }

  const [connection] = await db
    .select()
    .from(toolConnections)
    .where(
      and(
        eq(toolConnections.id, binding.targetConnectionId),
        eq(toolConnections.ownerUserId, payload.ownerUserId),
      ),
    )
    .limit(1);

  if (!connection || connection.status !== "active") {
    throw new McpGatewayError("MCP_CONNECTION_DISABLED", "MCP connection is not active");
  }

  if (!connection.allowedTools.includes(binding.mcpToolName)) {
    throw new McpGatewayError(
      "MCP_TOOL_NOT_ALLOWED",
      `MCP tool "${binding.mcpToolName}" is not in allowed_tools`,
    );
  }

  const [taskRow] = await db
    .select({
      task: tasks,
      draft: taskCopyDrafts,
      account: accounts,
    })
    .from(tasks)
    .innerJoin(
      taskCopyDrafts,
      and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
    )
    .innerJoin(
      accounts,
      and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
    )
    .where(
      and(
        eq(tasks.id, payload.taskId),
        eq(tasks.ownerUserId, payload.ownerUserId),
        isNull(tasks.deletedAt),
      ),
    )
    .limit(1);

  if (!taskRow) {
    throw new Error(`Task ${payload.taskId} not found`);
  }

  const [currentVersion] = await db
    .select({ id: taskCopyVersions.id })
    .from(taskCopyVersions)
    .where(
      and(
        eq(taskCopyVersions.taskId, taskRow.task.id),
        eq(taskCopyVersions.ownerUserId, payload.ownerUserId),
        eq(taskCopyVersions.isCurrent, true),
      ),
    )
    .orderBy(desc(taskCopyVersions.versionNo))
    .limit(1);

  const decrypted = decryptSharedCredentials(
    connection.encryptedCredentials,
    connection.credentialKeyVersion,
    { ownerUserId: payload.ownerUserId, connectionId: connection.id },
    keyRing,
  ) as McpAuthCredentials;

  const fieldMapping = toStringRecord(binding.fieldMapping);
  const minimal = buildMinimalMcpArguments(fieldMapping, {
    title: taskRow.draft.title,
    body: taskRow.draft.body,
    hashtags: Array.isArray(taskRow.draft.hashtags) ? taskRow.draft.hashtags : [],
    city: taskRow.account.city ?? "",
    trade_role: taskRow.account.tradeRole ?? "",
    topic_angle: taskRow.task.topicAngle ?? "",
    opening_hook: taskRow.task.openingHook ?? "",
    main_selling_point: taskRow.task.mainSellingPoint ?? "",
  });

  if (!minimal.ok) {
    const [log] = await db
      .insert(toolInvocationLogs)
      .values({
        ownerUserId: payload.ownerUserId,
        taskId: taskRow.task.id,
        copyVersionId: currentVersion?.id ?? null,
        connectionId: connection.id,
        action: `mcp.invoke:${binding.mcpToolName}`,
        status: "failed",
        durationMs: 0,
        requestSummary: { toolName: binding.mcpToolName, blockedField: minimal.blockedField },
        responseSummary: {},
        sanitizedErrorCode: "MCP_SENSITIVE_FIELD_BLOCKED",
        createdAt: now,
      })
      .returning({ id: toolInvocationLogs.id });

    return {
      ok: false,
      taskId: taskRow.task.id,
      connectionId: connection.id,
      mcpToolName: binding.mcpToolName,
      checkRunId: null,
      logId: log!.id,
      sanitizedErrorCode: "MCP_SENSITIVE_FIELD_BLOCKED",
    };
  }

  // Check cached contract hash before invoking
  const caps = (connection.capabilities ?? {}) as { discoveredTools?: McpDiscoveredTool[] };
  const cachedTool = (caps.discoveredTools ?? []).find((t) => t.name === binding.mcpToolName);
  if (
    cachedTool &&
    binding.contractHash &&
    cachedTool.contractHash !== binding.contractHash.trim()
  ) {
    await db
      .update(buttonBindings)
      .set({ status: "paused_contract_changed", updatedAt: now })
      .where(eq(buttonBindings.id, binding.id));

    const [log] = await db
      .insert(toolInvocationLogs)
      .values({
        ownerUserId: payload.ownerUserId,
        taskId: taskRow.task.id,
        copyVersionId: currentVersion?.id ?? null,
        connectionId: connection.id,
        action: `mcp.invoke:${binding.mcpToolName}`,
        status: "failed",
        durationMs: 0,
        requestSummary: buildSanitizedMcpRequestSummary({
          mcpToolName: binding.mcpToolName,
          sentFields: minimal.sentFields,
          payloadBytes: 0,
        }),
        responseSummary: {},
        sanitizedErrorCode: "MCP_CONTRACT_CHANGED",
        createdAt: now,
      })
      .returning({ id: toolInvocationLogs.id });

    return {
      ok: false,
      taskId: taskRow.task.id,
      connectionId: connection.id,
      mcpToolName: binding.mcpToolName,
      checkRunId: null,
      logId: log!.id,
      sanitizedErrorCode: "MCP_CONTRACT_CHANGED",
    };
  }

  const payloadBytes = Buffer.byteLength(JSON.stringify(minimal.args), "utf8");
  const requestSummary = buildSanitizedMcpRequestSummary({
    mcpToolName: binding.mcpToolName,
    sentFields: minimal.sentFields,
    payloadBytes,
  });

  const startedAt = Date.now();
  try {
    const res = await gateway.invokeCopyCheckTool({
      connectionId: connection.id,
      baseUrl: connection.baseUrl,
      toolName: binding.mcpToolName,
      argumentsPayload: minimal.args,
      credentials: decrypted,
      idempotentReadOnly: cachedTool?.idempotentReadOnly ?? false,
    });

    const [createdCheck] = await db
      .insert(checkRuns)
      .values({
        ownerUserId: payload.ownerUserId,
        taskId: taskRow.task.id,
        copyVersionId: currentVersion?.id ?? null,
        contentHash: taskRow.draft.contentHash.trim(),
        checkType: "mcp",
        toolConnectionId: connection.id,
        status: res.output.status,
        sanitizedResult: {
          mcpToolName: binding.mcpToolName,
          summary: res.output.summary,
          suggestions: res.output.suggestions,
        },
        createdAt: now,
      })
      .returning({ id: checkRuns.id });

    const [log] = await db
      .insert(toolInvocationLogs)
      .values({
        ownerUserId: payload.ownerUserId,
        taskId: taskRow.task.id,
        copyVersionId: currentVersion?.id ?? null,
        connectionId: connection.id,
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
      ok: true,
      taskId: taskRow.task.id,
      connectionId: connection.id,
      mcpToolName: binding.mcpToolName,
      checkRunId: createdCheck!.id,
      logId: log!.id,
      sanitizedErrorCode: null,
    };
  } catch (error) {
    const errCode: McpErrorCode =
      error instanceof McpGatewayError ? error.code : "MCP_NETWORK_ERROR";
    const respBytes = error instanceof McpGatewayError ? error.responseBytes : 0;

    const [log] = await db
      .insert(toolInvocationLogs)
      .values({
        ownerUserId: payload.ownerUserId,
        taskId: taskRow.task.id,
        copyVersionId: currentVersion?.id ?? null,
        connectionId: connection.id,
        action: `mcp.invoke:${binding.mcpToolName}`,
        status: "failed",
        durationMs: Date.now() - startedAt,
        requestSummary,
        responseSummary: buildSanitizedMcpResponseSummary({ responseBytes: respBytes }),
        sanitizedErrorCode: errCode,
        createdAt: now,
      })
      .returning({ id: toolInvocationLogs.id });

    return {
      ok: false,
      taskId: taskRow.task.id,
      connectionId: connection.id,
      mcpToolName: binding.mcpToolName,
      checkRunId: null,
      logId: log!.id,
      sanitizedErrorCode: errCode,
    };
  }
}

export async function registerMcpInvokeWorker(options: {
  boss: PgBoss;
  db: AppDatabase;
  gateway: McpSecurityGateway;
  keyRing: SharedCredentialKeyRing;
  batchSize?: number;
  pollingIntervalSeconds?: number;
  onProcessed?: (outcome: ProcessMcpInvokeOutcome) => void;
}): Promise<string> {
  await options.boss.createQueue(MCP_INVOKE_QUEUE_NAME);
  return options.boss.work<McpInvokeJobPayload>(
    MCP_INVOKE_QUEUE_NAME,
    {
      batchSize: options.batchSize ?? 2,
      pollingIntervalSeconds: options.pollingIntervalSeconds ?? 1,
    },
    async (jobs) => {
      for (const job of jobs) {
        const parsed = McpInvokeJobPayloadSchema.parse(job.data);
        const outcome = await processMcpInvokeJob({
          db: options.db,
          gateway: options.gateway,
          keyRing: options.keyRing,
          payload: parsed,
        });
        options.onProcessed?.(outcome);
      }
    },
  );
}
