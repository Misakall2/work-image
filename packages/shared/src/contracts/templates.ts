import { z } from "zod";
import { PaginationQuerySchema, UuidSchema, createPaginatedResponseSchema } from "./common.js";

export const TemplateKindSchema = z.enum(["writing", "image", "skill"]);
export type TemplateKind = z.infer<typeof TemplateKindSchema>;

export const TemplateDependencyStatusSchema = z.enum(["ready", "missing_dep"]);
export type TemplateDependencyStatus = z.infer<typeof TemplateDependencyStatusSchema>;

/**
 * Built-in writing template starter derived from PRD §5.1.
 */
export const DEFAULT_WRITING_TEMPLATE_BODY = [
  "请用{{city}}{{trade_role}}（对外称呼：{{public_title}}）的第一人称来写这篇{{platform_label}}图文笔记，写给正在装修、想知道到场该看什么的业主。",
  "目标账号：{{account_nickname}}（平台号：{{account_code}}），服务区域：{{service_area}}。",
  "写作语气：{{default_tone}}。语气真诚、口语化，避免贬低同行、负面评价和夸大承诺。",
  "团队优势：{{team_advantages}}。",
  "选题角度：{{topic_angle}}；开头切入点：{{opening_hook}}；主卖点：{{main_selling_point}}。",
  "本篇已确认事实（只能使用这些有依据的事实，缺少的必需姓名写【待填】）：",
  "{{confirmed_facts}}",
  "必须保留信息（逐项自然写入正文）：",
  "{{must_keep_items}}",
  "本篇要回答的业主问题/评论：",
  "{{selected_comments}}",
  "参考作品原文（借鉴提问顺序与解释方法，不要照抄原句）：",
  "参考标题：{{reference_title}}",
  "参考正文：{{reference_body}}",
  "输出格式要求：分别输出「标题：」「正文：」「话题：」（用 #话题 格式），正文控制在 900 字以内。",
].join("\n");

export const TemplateVersionSchema = z.object({
  id: UuidSchema,
  templateId: UuidSchema,
  versionNo: z.number().int().positive(),
  contentBody: z.string().min(1),
  inputSchema: z.record(z.string(), z.unknown()),
  stepsSpec: z.record(z.string(), z.unknown()),
  dependencyStatus: TemplateDependencyStatusSchema,
  createdAt: z.string().datetime(),
});
export type TemplateVersion = z.infer<typeof TemplateVersionSchema>;

export const TemplateSummarySchema = z.object({
  id: UuidSchema,
  kind: TemplateKindSchema,
  name: z.string().min(1).max(120),
  isGlobal: z.boolean(),
  boundAccountIds: z.array(UuidSchema),
  latestVersionNo: z.number().int().positive(),
  latestVersionId: UuidSchema,
  dependencyStatus: TemplateDependencyStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type TemplateSummary = z.infer<typeof TemplateSummarySchema>;

export const TemplateDetailSchema = TemplateSummarySchema.extend({
  versions: z.array(TemplateVersionSchema).min(1),
});
export type TemplateDetail = z.infer<typeof TemplateDetailSchema>;

export const CreateTemplateRequestSchema = z.object({
  kind: TemplateKindSchema.default("writing"),
  name: z.string().trim().min(1, "模板名称不能为空").max(120),
  isGlobal: z.boolean().default(true),
  boundAccountIds: z.array(UuidSchema).max(100).default([]),
  contentBody: z.string().trim().min(1, "模板内容不能为空").max(50000),
  inputSchema: z.record(z.string(), z.unknown()).default({}),
  stepsSpec: z.record(z.string(), z.unknown()).default({}),
  dependencyStatus: TemplateDependencyStatusSchema.default("ready"),
});
export type CreateTemplateRequest = z.infer<typeof CreateTemplateRequestSchema>;

export const UpdateTemplateRequestSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  isGlobal: z.boolean().optional(),
  boundAccountIds: z.array(UuidSchema).max(100).optional(),
});
export type UpdateTemplateRequest = z.infer<typeof UpdateTemplateRequestSchema>;

export const CreateTemplateVersionRequestSchema = z.object({
  contentBody: z.string().trim().min(1, "新版本模板内容不能为空").max(50000),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  stepsSpec: z.record(z.string(), z.unknown()).optional(),
  dependencyStatus: TemplateDependencyStatusSchema.optional(),
});
export type CreateTemplateVersionRequest = z.infer<typeof CreateTemplateVersionRequestSchema>;

export const ListTemplatesQuerySchema = PaginationQuerySchema.extend({
  kind: TemplateKindSchema.optional(),
  accountId: UuidSchema.optional(),
  q: z.string().trim().max(100).optional(),
});
export type ListTemplatesQuery = z.infer<typeof ListTemplatesQuerySchema>;

export const TemplateDetailResponseSchema = z.object({
  requestId: z.string().min(1),
  template: TemplateDetailSchema,
});
export type TemplateDetailResponse = z.infer<typeof TemplateDetailResponseSchema>;

export const CreateTemplateVersionResponseSchema = z.object({
  requestId: z.string().min(1),
  template: TemplateDetailSchema,
  version: TemplateVersionSchema,
});
export type CreateTemplateVersionResponse = z.infer<typeof CreateTemplateVersionResponseSchema>;

export const TemplateListResponseSchema = createPaginatedResponseSchema(TemplateSummarySchema);
export type TemplateListResponse = z.infer<typeof TemplateListResponseSchema>;
