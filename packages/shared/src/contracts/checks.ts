import { z } from "zod";
import { Sha256HexSchema, UuidSchema } from "./common.js";

export const RiskWordSeveritySchema = z.enum(["must_fix", "context_warn"]);
export type RiskWordSeverity = z.infer<typeof RiskWordSeveritySchema>;

export const CheckRunTypeSchema = z.enum(["builtin", "lingke_api", "lingke_manual", "mcp"]);
export type CheckRunType = z.infer<typeof CheckRunTypeSchema>;

export const CheckRunStatusSchema = z.enum(["passed", "warn", "blocked", "failed"]);
export type CheckRunStatus = z.infer<typeof CheckRunStatusSchema>;

export const RiskWordRuleItemSchema = z.object({
  word: z.string().trim().min(1, "风险词不能为空").max(80),
  severity: RiskWordSeveritySchema,
  reason: z.string().trim().min(1, "提示原因不能为空").max(200),
  suggestion: z
    .string()
    .trim()
    .max(200)
    .transform((v) => (v === "" ? undefined : v))
    .optional(),
});
export type RiskWordRuleItem = z.infer<typeof RiskWordRuleItemSchema>;

export const RiskWordRuleVersionSchema = z.object({
  id: UuidSchema,
  versionNo: z.number().int().positive(),
  items: z.array(RiskWordRuleItemSchema),
  isActive: z.boolean(),
  createdAt: z.string().datetime(),
});
export type RiskWordRuleVersion = z.infer<typeof RiskWordRuleVersionSchema>;

export const CreateRiskWordRuleVersionRequestSchema = z
  .object({
    items: z.array(RiskWordRuleItemSchema).max(500),
  })
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    value.items.forEach((item, index) => {
      const normalized = item.word.toLowerCase();
      if (seen.has(normalized)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["items", index, "word"],
          message: `Duplicate risk word: ${item.word}`,
        });
      }
      seen.add(normalized);
    });
  });
export type CreateRiskWordRuleVersionRequest = z.infer<
  typeof CreateRiskWordRuleVersionRequestSchema
>;

export const RiskWordRuleVersionsResponseSchema = z.object({
  requestId: z.string().min(1),
  activeVersion: RiskWordRuleVersionSchema.nullable(),
  versions: z.array(RiskWordRuleVersionSchema),
});
export type RiskWordRuleVersionsResponse = z.infer<typeof RiskWordRuleVersionsResponseSchema>;

export const CreateRiskWordRuleVersionResponseSchema = z.object({
  requestId: z.string().min(1),
  version: RiskWordRuleVersionSchema,
});
export type CreateRiskWordRuleVersionResponse = z.infer<
  typeof CreateRiskWordRuleVersionResponseSchema
>;

export const PlaceholderHitSchema = z.object({
  field: z.enum(["title", "body", "hashtag"]),
  matchText: z.string().min(1),
  sentence: z.string(),
  index: z.number().int().nonnegative(),
});
export type PlaceholderHit = z.infer<typeof PlaceholderHitSchema>;

export const RiskHitSchema = z.object({
  field: z.enum(["title", "body", "hashtag"]),
  word: z.string().min(1),
  severity: RiskWordSeveritySchema,
  reason: z.string(),
  suggestion: z.string().optional(),
  sentence: z.string(),
  index: z.number().int().nonnegative(),
});
export type RiskHit = z.infer<typeof RiskHitSchema>;

export const DupMatchSchema = z.object({
  sourceType: z.enum(["task_reference", "reference_post", "other_task_draft"]),
  sourceId: UuidSchema,
  sourceTitle: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  length: z.number().int().min(12),
  matchedText: z.string().min(12),
});
export type DupMatch = z.infer<typeof DupMatchSchema>;

export const MustKeepCheckItemSchema = z.object({
  item: z.string(),
  found: z.boolean(),
});
export type MustKeepCheckItem = z.infer<typeof MustKeepCheckItemSchema>;

export const CheckRunSummaryMetaSchema = z.object({
  charLimit: z.number().int().positive().optional(),
  charOverflow: z.number().int().nonnegative().optional(),
  titleCharCount: z.number().int().nonnegative().optional(),
  hashtagsCount: z.number().int().nonnegative().optional(),
  isBodyEmpty: z.boolean().optional(),
  mustKeepChecks: z.array(MustKeepCheckItemSchema).optional(),
  dupThreshold: z.number().optional(),
  dupExceeded: z.boolean().optional(),
  sampleScope: z
    .object({
      referenceCount: z.number().int().nonnegative(),
      otherTaskCount: z.number().int().nonnegative(),
    })
    .optional(),
  lexiconScope: z.string().optional(),
  manualNote: z.string().optional(),
});
export type CheckRunSummaryMeta = z.infer<typeof CheckRunSummaryMetaSchema>;

export const ReviewerOverrideEntrySchema = z.object({
  confirmed: z.literal(true),
  reason: z.string().trim().min(1, "请填写人工核对理由").max(300),
  confirmedAt: z.string().datetime(),
});
export type ReviewerOverrideEntry = z.infer<typeof ReviewerOverrideEntrySchema>;

export const CheckRunSchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema,
  copyVersionId: UuidSchema.nullable(),
  contentHash: Sha256HexSchema,
  isStale: z.boolean(),
  checkType: CheckRunTypeSchema,
  ruleVersionId: UuidSchema.nullable(),
  toolConnectionId: UuidSchema.nullable(),
  status: CheckRunStatusSchema,
  charCount: z.number().int().nonnegative().nullable(),
  placeholderHits: z.array(PlaceholderHitSchema),
  riskHits: z.array(RiskHitSchema),
  dupNumerator: z.number().int().nonnegative().nullable(),
  dupDenominator: z.number().int().nonnegative().nullable(),
  dupRatio: z.number().nonnegative().nullable(),
  dupMatches: z.array(DupMatchSchema),
  sanitizedResult: CheckRunSummaryMetaSchema,
  reviewerOverrides: z.record(z.string(), ReviewerOverrideEntrySchema),
  createdAt: z.string().datetime(),
});
export type CheckRun = z.infer<typeof CheckRunSchema>;

export const RunBuiltinCheckRequestSchema = z.object({
  charLimit: z.number().int().min(100).max(5000).default(900),
});
export type RunBuiltinCheckRequest = z.infer<typeof RunBuiltinCheckRequestSchema>;

export const RecordLingkeManualCheckRequestSchema = z.object({
  status: z.enum(["passed", "warn", "blocked"]),
  note: z.string().trim().max(1000).default(""),
});
export type RecordLingkeManualCheckRequest = z.infer<typeof RecordLingkeManualCheckRequestSchema>;

export const UpdateCheckOverridesRequestSchema = z.object({
  overrides: z
    .record(
      z.string().trim().min(1).max(80),
      z.object({
        reason: z.string().trim().min(1, "请填写保留/核对理由").max(300),
      }),
    )
    .refine((obj) => Object.keys(obj).length > 0, {
      message: "At least one override entry is required",
    }),
});
export type UpdateCheckOverridesRequest = z.infer<typeof UpdateCheckOverridesRequestSchema>;

export const CheckRunResponseSchema = z.object({
  requestId: z.string().min(1),
  checkRun: CheckRunSchema,
});
export type CheckRunResponse = z.infer<typeof CheckRunResponseSchema>;

export const CheckRunListResponseSchema = z.object({
  requestId: z.string().min(1),
  currentContentHash: Sha256HexSchema,
  items: z.array(CheckRunSchema),
});
export type CheckRunListResponse = z.infer<typeof CheckRunListResponseSchema>;
