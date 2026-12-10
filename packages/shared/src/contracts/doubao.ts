import { z } from "zod";
import { UuidSchema } from "./common.js";
import { PlatformSchema, TaskWorkStatusSchema } from "./enums.js";
import { DraftRevisionConflictErrorSchema } from "./high-risk.js";
import { TaskCopyDraftSchema, TaskCopyVersionSchema } from "./tasks.js";

export const PrepareDoubaoPromptRequestSchema = z.object({
  templateId: UuidSchema.nullable().optional(),
  templateVersionId: UuidSchema.nullable().optional(),
  extraVars: z.record(z.string(), z.string().max(2000)).default({}),
});
export type PrepareDoubaoPromptRequest = z.infer<typeof PrepareDoubaoPromptRequestSchema>;

export const PrepareDoubaoPromptResponseSchema = z.object({
  requestId: z.string().min(1),
  taskId: UuidSchema,
  batchToken: z.string().min(1),
  templateVersionId: UuidSchema.nullable(),
  renderedPrompt: z.string().min(1),
  unresolvedVariables: z.array(z.string()),
  draft: TaskCopyDraftSchema,
});
export type PrepareDoubaoPromptResponse = z.infer<typeof PrepareDoubaoPromptResponseSchema>;

export const BatchPrepareDoubaoRequestSchema = z.object({
  taskIds: z.array(UuidSchema).min(1, "请至少选择一篇任务").max(20),
  templateId: UuidSchema.nullable().optional(),
  templateVersionId: UuidSchema.nullable().optional(),
});
export type BatchPrepareDoubaoRequest = z.infer<typeof BatchPrepareDoubaoRequestSchema>;

export const BatchPrepareDoubaoItemSchema = z.object({
  taskId: UuidSchema,
  accountNickname: z.string().min(1),
  platformAccountCode: z.string().min(1),
  platform: PlatformSchema,
  batchToken: z.string().min(1),
  templateVersionId: UuidSchema.nullable(),
  renderedPrompt: z.string().min(1),
  unresolvedVariables: z.array(z.string()),
});
export type BatchPrepareDoubaoItem = z.infer<typeof BatchPrepareDoubaoItemSchema>;

export const BatchPrepareDoubaoResponseSchema = z.object({
  requestId: z.string().min(1),
  combinedPrompt: z.string().min(1),
  items: z.array(BatchPrepareDoubaoItemSchema),
});
export type BatchPrepareDoubaoResponse = z.infer<typeof BatchPrepareDoubaoResponseSchema>;

export const ImportDoubaoCopyRequestSchema = z.object({
  expectedRevision: z.number().int().positive(),
  title: z.string().trim().min(1, "回填标题不能为空").max(300),
  body: z.string().trim().min(1, "回填正文不能为空").max(50000),
  hashtags: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
});
export type ImportDoubaoCopyRequest = z.infer<typeof ImportDoubaoCopyRequestSchema>;

export const ImportDoubaoCopyResponseSchema = z.object({
  requestId: z.string().min(1),
  taskWorkStatus: TaskWorkStatusSchema,
  draft: TaskCopyDraftSchema,
  version: TaskCopyVersionSchema,
});
export type ImportDoubaoCopyResponse = z.infer<typeof ImportDoubaoCopyResponseSchema>;

export const BatchParseDoubaoRequestSchema = z.object({
  taskIds: z.array(UuidSchema).min(1).max(20),
  rawOutput: z.string().trim().min(1, "请粘贴豆包批量输出文本").max(200000),
});
export type BatchParseDoubaoRequest = z.infer<typeof BatchParseDoubaoRequestSchema>;

export const ParsedDoubaoBlockSchema = z.object({
  index: z.number().int().nonnegative(),
  rawToken: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  hashtags: z.array(z.string()),
  rawExcerpt: z.string(),
});
export type ParsedDoubaoBlock = z.infer<typeof ParsedDoubaoBlockSchema>;

export const BatchMatchedDoubaoItemSchema = z.object({
  taskId: UuidSchema,
  accountNickname: z.string().min(1),
  platformAccountCode: z.string().min(1),
  platform: PlatformSchema,
  expectedRevision: z.number().int().positive(),
  batchToken: z.string().min(1),
  title: z.string(),
  body: z.string(),
  hashtags: z.array(z.string()),
  blockIndex: z.number().int().nonnegative(),
  alreadyPopulated: z.boolean().default(false),
});
export type BatchMatchedDoubaoItem = z.infer<typeof BatchMatchedDoubaoItemSchema>;

export const BatchMissingDoubaoTaskSchema = z.object({
  taskId: UuidSchema,
  accountNickname: z.string().min(1),
  platformAccountCode: z.string().min(1),
  platform: PlatformSchema,
  expectedRevision: z.number().int().positive(),
  batchToken: z.string().nullable(),
  currentDraftTitle: z.string(),
  alreadyPopulated: z.boolean().default(false),
});
export type BatchMissingDoubaoTask = z.infer<typeof BatchMissingDoubaoTaskSchema>;

export const BatchAmbiguousDoubaoReasonSchema = z.enum([
  "missing_token",
  "unknown_token",
  "duplicate_token",
]);
export type BatchAmbiguousDoubaoReason = z.infer<typeof BatchAmbiguousDoubaoReasonSchema>;

export const BatchAmbiguousDoubaoBlockSchema = z.object({
  block: ParsedDoubaoBlockSchema,
  reason: BatchAmbiguousDoubaoReasonSchema,
});
export type BatchAmbiguousDoubaoBlock = z.infer<typeof BatchAmbiguousDoubaoBlockSchema>;

export const BatchParseDoubaoResponseSchema = z.object({
  requestId: z.string().min(1),
  matched: z.array(BatchMatchedDoubaoItemSchema),
  missingTasks: z.array(BatchMissingDoubaoTaskSchema),
  ambiguousBlocks: z.array(BatchAmbiguousDoubaoBlockSchema),
});
export type BatchParseDoubaoResponse = z.infer<typeof BatchParseDoubaoResponseSchema>;

export const BatchImportDoubaoItemInputSchema = z.object({
  taskId: UuidSchema,
  expectedRevision: z.number().int().positive(),
  title: z.string().trim().min(1, "回填标题不能为空").max(300),
  body: z.string().trim().min(1, "回填正文不能为空").max(50000),
  hashtags: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
});
export type BatchImportDoubaoItemInput = z.infer<typeof BatchImportDoubaoItemInputSchema>;

export const BatchImportDoubaoRequestSchema = z.object({
  items: z.array(BatchImportDoubaoItemInputSchema).min(1).max(20),
  /** When true, tasks that already contain non-empty draft body are skipped rather than overwritten (PRD §7.3 gap-fill protection). */
  skipAlreadyPopulated: z.boolean().default(false),
});
export type BatchImportDoubaoRequest = z.infer<typeof BatchImportDoubaoRequestSchema>;

export const BatchImportDoubaoItemResultSchema = z.object({
  taskId: UuidSchema,
  status: z.enum(["imported", "skipped_already_populated", "conflict", "not_found"]),
  taskWorkStatus: TaskWorkStatusSchema.optional(),
  draft: TaskCopyDraftSchema.optional(),
  version: TaskCopyVersionSchema.optional(),
  conflict: DraftRevisionConflictErrorSchema.optional(),
});
export type BatchImportDoubaoItemResult = z.infer<typeof BatchImportDoubaoItemResultSchema>;

export const BatchImportDoubaoResponseSchema = z.object({
  requestId: z.string().min(1),
  results: z.array(BatchImportDoubaoItemResultSchema),
});
export type BatchImportDoubaoResponse = z.infer<typeof BatchImportDoubaoResponseSchema>;
