import { z } from "zod";
import { UuidSchema } from "./common.js";
import { ToolConnectionKindSchema } from "./enums.js";
import { TaskCopyDraftSchema } from "./tasks.js";
import { TemplateDependencyStatusSchema } from "./templates.js";

export const ButtonKeySchema = z.enum(["prepare_doubao", "check_copy", "prepare_images"]);
export type ButtonKey = z.infer<typeof ButtonKeySchema>;

export const ButtonBindingTargetTypeSchema = z.enum(["skill", "mcp"]);
export type ButtonBindingTargetType = z.infer<typeof ButtonBindingTargetTypeSchema>;

export const ButtonBindingStatusSchema = z.enum([
  "enabled",
  "paused_contract_changed",
  "disabled",
]);
export type ButtonBindingStatus = z.infer<typeof ButtonBindingStatusSchema>;

export const SkillOutputTypeSchema = z.enum([
  "doubao_prompt",
  "image_prompt_plan",
  "check_advisory",
]);
export type SkillOutputType = z.infer<typeof SkillOutputTypeSchema>;

export const SkillVariableDefSchema = z.object({
  key: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_.-]{1,64}$/, "变量名仅支持字母、数字、下划线、点或连字符"),
  label: z.string().trim().min(1).max(80),
  required: z.boolean().default(false),
  defaultValue: z.string().max(1000).optional(),
  sourceField: z.string().trim().max(64).optional(),
});
export type SkillVariableDef = z.infer<typeof SkillVariableDefSchema>;

export const SkillStepKindSchema = z.enum([
  "fill_fields",
  "render_prompt",
  "invoke_tool",
  "local_script",
  "external_model",
]);
export type SkillStepKind = z.infer<typeof SkillStepKindSchema>;

export const SkillStepDefSchema = z.object({
  id: z.string().trim().min(1).max(64),
  kind: SkillStepKindSchema,
  label: z.string().trim().min(1).max(120),
  requiredToolKind: ToolConnectionKindSchema.optional(),
});
export type SkillStepDef = z.infer<typeof SkillStepDefSchema>;

export const SkillDependencyDefSchema = z.object({
  kind: z.enum(["builtin_executor", "tool_connection", "local_script", "external_model"]),
  name: z.string().trim().min(1).max(120),
  requiredToolKind: ToolConnectionKindSchema.optional(),
});
export type SkillDependencyDef = z.infer<typeof SkillDependencyDefSchema>;

export const SkillMissingDependencySchema = z.object({
  code: z.enum(["UNSUPPORTED_STEP", "UNSUPPORTED_DEPENDENCY", "MISSING_TOOL_CONNECTION"]),
  name: z.string().min(1),
  message: z.string().min(1),
});
export type SkillMissingDependency = z.infer<typeof SkillMissingDependencySchema>;

export const SkillValidationReportSchema = z.object({
  dependencyStatus: TemplateDependencyStatusSchema,
  missingDependencies: z.array(SkillMissingDependencySchema),
  detectedPlaceholders: z.array(z.string()),
  undeclaredPlaceholders: z.array(z.string()),
});
export type SkillValidationReport = z.infer<typeof SkillValidationReportSchema>;

export const SkillVersionItemSchema = z.object({
  id: UuidSchema,
  templateId: UuidSchema,
  versionNo: z.number().int().positive(),
  applicableButton: ButtonKeySchema,
  outputType: SkillOutputTypeSchema,
  description: z.string(),
  contentBody: z.string().min(1),
  variables: z.array(SkillVariableDefSchema),
  steps: z.array(SkillStepDefSchema),
  dependencies: z.array(SkillDependencyDefSchema),
  dependencyStatus: TemplateDependencyStatusSchema,
  missingDependencies: z.array(SkillMissingDependencySchema),
  createdAt: z.string().datetime(),
});
export type SkillVersionItem = z.infer<typeof SkillVersionItemSchema>;

export const SkillSummarySchema = z.object({
  id: UuidSchema,
  name: z.string().min(1).max(120),
  isGlobal: z.boolean(),
  boundAccountIds: z.array(UuidSchema),
  latestVersionNo: z.number().int().positive(),
  latestVersionId: UuidSchema,
  applicableButton: ButtonKeySchema,
  outputType: SkillOutputTypeSchema,
  dependencyStatus: TemplateDependencyStatusSchema,
  missingDependencies: z.array(SkillMissingDependencySchema),
  boundButtonStatus: ButtonBindingStatusSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type SkillSummary = z.infer<typeof SkillSummarySchema>;

export const SkillDetailSchema = SkillSummarySchema.extend({
  versions: z.array(SkillVersionItemSchema).min(1),
});
export type SkillDetail = z.infer<typeof SkillDetailSchema>;

export const ImportSkillRequestSchema = z.object({
  name: z.string().trim().min(1, "Skill 名称不能为空").max(120),
  description: z.string().trim().max(500).default(""),
  isGlobal: z.boolean().default(true),
  boundAccountIds: z.array(UuidSchema).max(100).default([]),
  applicableButton: ButtonKeySchema.default("prepare_doubao"),
  outputType: SkillOutputTypeSchema.default("doubao_prompt"),
  variables: z.array(SkillVariableDefSchema).max(50).default([]),
  steps: z
    .array(SkillStepDefSchema)
    .min(1)
    .max(20)
    .default([
      { id: "fill", kind: "fill_fields", label: "读取任务字段与账号资料" },
      { id: "render", kind: "render_prompt", label: "拼接输出完整指令" },
    ]),
  dependencies: z
    .array(SkillDependencyDefSchema)
    .max(20)
    .default([{ kind: "builtin_executor", name: "工作台内置步骤执行器" }]),
  contentBody: z.string().trim().min(1, "Skill 指令模板内容不能为空").max(50000),
});
export type ImportSkillRequest = z.infer<typeof ImportSkillRequestSchema>;

export const AppendSkillVersionRequestSchema = z.object({
  description: z.string().trim().max(500).default(""),
  applicableButton: ButtonKeySchema.optional(),
  outputType: SkillOutputTypeSchema.optional(),
  variables: z.array(SkillVariableDefSchema).max(50).optional(),
  steps: z.array(SkillStepDefSchema).min(1).max(20).optional(),
  dependencies: z.array(SkillDependencyDefSchema).max(20).optional(),
  contentBody: z.string().trim().min(1, "新版本指令模板内容不能为空").max(50000),
});
export type AppendSkillVersionRequest = z.infer<typeof AppendSkillVersionRequestSchema>;

export const SkillDetailResponseSchema = z.object({
  requestId: z.string().min(1),
  skill: SkillDetailSchema,
  validation: SkillValidationReportSchema,
});
export type SkillDetailResponse = z.infer<typeof SkillDetailResponseSchema>;

export const SkillListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(SkillSummarySchema),
});
export type SkillListResponse = z.infer<typeof SkillListResponseSchema>;

export const SkillDryRunRequestSchema = z.object({
  taskId: UuidSchema,
  versionId: UuidSchema.optional(),
  fieldMapping: z.record(z.string(), z.string().max(64)).default({}),
  extraVars: z.record(z.string(), z.string().max(2000)).default({}),
});
export type SkillDryRunRequest = z.infer<typeof SkillDryRunRequestSchema>;

export const SkillStepTraceItemSchema = z.object({
  stepId: z.string(),
  kind: SkillStepKindSchema,
  label: z.string(),
  status: z.enum(["ok", "blocked"]),
  detail: z.string(),
});
export type SkillStepTraceItem = z.infer<typeof SkillStepTraceItemSchema>;

export const SkillDryRunResponseSchema = z.object({
  requestId: z.string().min(1),
  skillId: UuidSchema,
  versionId: UuidSchema,
  versionNo: z.number().int().positive(),
  taskId: UuidSchema,
  ok: z.boolean(),
  dependencyStatus: TemplateDependencyStatusSchema,
  missingDependencies: z.array(SkillMissingDependencySchema),
  missingRequiredVariables: z.array(z.object({ key: z.string(), label: z.string() })),
  unresolvedPlaceholders: z.array(z.string()),
  resolvedVariables: z.record(z.string(), z.string()),
  renderedOutput: z.string(),
  stepTrace: z.array(SkillStepTraceItemSchema),
});
export type SkillDryRunResponse = z.infer<typeof SkillDryRunResponseSchema>;

export const ButtonBindingItemSchema = z.object({
  id: UuidSchema,
  buttonKey: ButtonKeySchema,
  targetType: ButtonBindingTargetTypeSchema,
  targetTemplateId: UuidSchema.nullable(),
  targetTemplateName: z.string().nullable(),
  targetConnectionId: UuidSchema.nullable(),
  mcpToolName: z.string().nullable(),
  fieldMapping: z.record(z.string(), z.string()),
  status: ButtonBindingStatusSchema,
  dependencyStatus: TemplateDependencyStatusSchema.nullable(),
  updatedAt: z.string().datetime(),
});
export type ButtonBindingItem = z.infer<typeof ButtonBindingItemSchema>;

export const ButtonBindingListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(ButtonBindingItemSchema),
});
export type ButtonBindingListResponse = z.infer<typeof ButtonBindingListResponseSchema>;

export const UpsertSkillButtonBindingRequestSchema = z.object({
  skillId: UuidSchema,
  fieldMapping: z.record(z.string(), z.string().max(64)).default({}),
  status: z.enum(["enabled", "disabled"]).default("enabled"),
});
export type UpsertSkillButtonBindingRequest = z.infer<typeof UpsertSkillButtonBindingRequestSchema>;

export const ButtonBindingResponseSchema = z.object({
  requestId: z.string().min(1),
  binding: ButtonBindingItemSchema,
});
export type ButtonBindingResponse = z.infer<typeof ButtonBindingResponseSchema>;

export const RunTaskSkillRequestSchema = z.object({
  buttonKey: ButtonKeySchema.default("prepare_doubao"),
  skillId: UuidSchema.optional(),
  versionId: UuidSchema.optional(),
  extraVars: z.record(z.string(), z.string().max(2000)).default({}),
});
export type RunTaskSkillRequest = z.infer<typeof RunTaskSkillRequestSchema>;

export const RunTaskSkillResponseSchema = z.object({
  requestId: z.string().min(1),
  taskId: UuidSchema,
  buttonKey: ButtonKeySchema,
  skillId: UuidSchema,
  skillName: z.string().min(1),
  versionId: UuidSchema,
  versionNo: z.number().int().positive(),
  outputType: SkillOutputTypeSchema,
  batchToken: z.string().nullable(),
  renderedOutput: z.string(),
  resolvedVariables: z.record(z.string(), z.string()),
  unresolvedPlaceholders: z.array(z.string()),
  stepTrace: z.array(SkillStepTraceItemSchema),
  draft: TaskCopyDraftSchema.nullable(),
});
export type RunTaskSkillResponse = z.infer<typeof RunTaskSkillResponseSchema>;
