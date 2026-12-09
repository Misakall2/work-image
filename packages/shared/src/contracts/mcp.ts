import { z } from "zod";
import { CheckRunStatusSchema } from "./checks.js";
import { Sha256HexSchema, UuidSchema } from "./common.js";
import { ToolConnectionKindSchema } from "./enums.js";
import { ButtonBindingItemSchema, ButtonKeySchema } from "./skills.js";

export const MCP_INVOKE_QUEUE_NAME = "mcp-invoke" as const;

export const MCP_SECURITY_LIMITS = {
  timeoutMs: 15_000,
  maxResponseBytes: 256 * 1024, // 256 KB per Tech Spec §2.7
  maxConcurrencyPerConnection: 2,
  defaultRetries: 0,
  maxIdempotentReadOnlyRetries: 1,
} as const;

export const McpErrorCodeSchema = z.enum([
  "MCP_HOST_NOT_ALLOWED",
  "MCP_SSRF_BLOCKED",
  "MCP_REDIRECT_BLOCKED",
  "MCP_TOOL_NOT_ALLOWED",
  "MCP_CONTRACT_CHANGED",
  "MCP_TIMEOUT",
  "MCP_RESPONSE_TOO_LARGE",
  "MCP_CONCURRENCY_LIMIT",
  "MCP_NETWORK_ERROR",
  "MCP_MALFORMED_JSON",
  "MCP_OUTPUT_SCHEMA_INVALID",
  "MCP_SENSITIVE_FIELD_BLOCKED",
  "MCP_CONNECTION_DISABLED",
]);
export type McpErrorCode = z.infer<typeof McpErrorCodeSchema>;

export const McpDiscoveredToolSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(1000).default(""),
  inputSchema: z.record(z.string(), z.unknown()).default({}),
  contractHash: Sha256HexSchema,
  idempotentReadOnly: z.boolean().default(false),
});
export type McpDiscoveredTool = z.infer<typeof McpDiscoveredToolSchema>;

export const McpSuggestionItemSchema = z.object({
  excerpt: z.string().max(500).optional(),
  reason: z.string().min(1).max(500),
  suggestion: z.string().max(500).optional(),
  severity: z.enum(["must_fix", "context_warn"]).default("context_warn"),
});
export type McpSuggestionItem = z.infer<typeof McpSuggestionItemSchema>;

/**
 * Strict output schema enforced on all MCP check/advisory responses before persistence (§2.7).
 */
export const McpCopyCheckOutputSchema = z.object({
  status: z.enum(["passed", "warn", "blocked"]),
  summary: z.string().min(1).max(2000),
  suggestions: z.array(McpSuggestionItemSchema).max(50).default([]),
});
export type McpCopyCheckOutput = z.infer<typeof McpCopyCheckOutputSchema>;

export const CreateMcpConnectionRequestSchema = z.object({
  name: z.string().trim().min(1, "连接名称不能为空").max(120),
  baseUrl: z.string().trim().url("请输入合法的远程 MCP 服务地址").max(500),
  authHeaderName: z.string().trim().min(1).max(64).default("Authorization"),
  apiKey: z.string().trim().min(1).max(500).optional(),
  customHeaders: z.record(z.string().trim().min(1).max(64), z.string().max(500)).default({}),
});
export type CreateMcpConnectionRequest = z.infer<typeof CreateMcpConnectionRequestSchema>;

export const ToolConnectionSummarySchema = z.object({
  id: UuidSchema,
  kind: ToolConnectionKindSchema,
  name: z.string().min(1),
  baseUrl: z.string().url(),
  status: z.enum(["active", "disabled", "error"]),
  allowedTools: z.array(z.string()),
  discoveredTools: z.array(McpDiscoveredToolSchema),
  credentialKeyVersion: z.number().int().positive(),
  hasCredentials: z.boolean(),
  lastTestedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ToolConnectionSummary = z.infer<typeof ToolConnectionSummarySchema>;

export const ToolConnectionResponseSchema = z.object({
  requestId: z.string().min(1),
  connection: ToolConnectionSummarySchema,
});
export type ToolConnectionResponse = z.infer<typeof ToolConnectionResponseSchema>;

export const ToolConnectionListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(ToolConnectionSummarySchema),
});
export type ToolConnectionListResponse = z.infer<typeof ToolConnectionListResponseSchema>;

export const DiscoverMcpToolsResponseSchema = z.object({
  requestId: z.string().min(1),
  connection: ToolConnectionSummarySchema,
  tools: z.array(McpDiscoveredToolSchema),
  pausedBindingsCount: z.number().int().nonnegative(),
  pausedBindingIds: z.array(UuidSchema),
});
export type DiscoverMcpToolsResponse = z.infer<typeof DiscoverMcpToolsResponseSchema>;

export const McpDryRunRequestSchema = z.object({
  taskId: UuidSchema,
  mcpToolName: z.string().trim().min(1).max(120),
  fieldMapping: z.record(z.string().trim().min(1).max(64), z.string().trim().min(1).max(64)),
});
export type McpDryRunRequest = z.infer<typeof McpDryRunRequestSchema>;

export const McpDryRunResponseSchema = z.object({
  requestId: z.string().min(1),
  connectionId: UuidSchema,
  mcpToolName: z.string().min(1),
  contractHash: Sha256HexSchema,
  ok: z.boolean(),
  durationMs: z.number().int().nonnegative(),
  sanitizedOutput: McpCopyCheckOutputSchema.nullable(),
  sanitizedErrorCode: McpErrorCodeSchema.nullable(),
  errorMessage: z.string().nullable(),
  logId: UuidSchema,
});
export type McpDryRunResponse = z.infer<typeof McpDryRunResponseSchema>;

export const BindMcpButtonRequestSchema = z.object({
  connectionId: UuidSchema,
  mcpToolName: z.string().trim().min(1).max(120),
  fieldMapping: z.record(z.string().trim().min(1).max(64), z.string().trim().min(1).max(64)),
  expectedContractHash: Sha256HexSchema,
  status: z.enum(["enabled", "disabled"]).default("enabled"),
});
export type BindMcpButtonRequest = z.infer<typeof BindMcpButtonRequestSchema>;

export const BindMcpButtonResponseSchema = z.object({
  requestId: z.string().min(1),
  binding: ButtonBindingItemSchema,
  contractHash: Sha256HexSchema,
});
export type BindMcpButtonResponse = z.infer<typeof BindMcpButtonResponseSchema>;

export const RunTaskMcpRequestSchema = z.object({
  buttonKey: ButtonKeySchema.default("check_copy"),
});
export type RunTaskMcpRequest = z.infer<typeof RunTaskMcpRequestSchema>;

export const RunTaskMcpResponseSchema = z.object({
  requestId: z.string().min(1),
  taskId: UuidSchema,
  buttonKey: ButtonKeySchema,
  connectionId: UuidSchema,
  mcpToolName: z.string().min(1),
  ok: z.boolean(),
  checkRunId: UuidSchema.nullable(),
  checkStatus: CheckRunStatusSchema.nullable(),
  contentHash: Sha256HexSchema,
  durationMs: z.number().int().nonnegative(),
  sanitizedOutput: McpCopyCheckOutputSchema.nullable(),
  sanitizedErrorCode: McpErrorCodeSchema.nullable(),
  errorMessage: z.string().nullable(),
  logId: UuidSchema,
});
export type RunTaskMcpResponse = z.infer<typeof RunTaskMcpResponseSchema>;

export const ToolInvocationLogItemSchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema.nullable(),
  copyVersionId: UuidSchema.nullable(),
  connectionId: UuidSchema,
  action: z.string().min(1),
  status: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  requestSummary: z.record(z.string(), z.unknown()),
  responseSummary: z.record(z.string(), z.unknown()),
  sanitizedErrorCode: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type ToolInvocationLogItem = z.infer<typeof ToolInvocationLogItemSchema>;

export const ListToolInvocationLogsResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(ToolInvocationLogItemSchema),
});
export type ListToolInvocationLogsResponse = z.infer<typeof ListToolInvocationLogsResponseSchema>;

export const McpInvokeJobPayloadSchema = z.object({
  ownerUserId: UuidSchema,
  taskId: UuidSchema,
  buttonKey: ButtonKeySchema.default("check_copy"),
});
export type McpInvokeJobPayload = z.infer<typeof McpInvokeJobPayloadSchema>;
