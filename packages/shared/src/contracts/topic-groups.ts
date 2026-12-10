import { z } from "zod";
import { CheckRunStatusSchema } from "./checks.js";
import { BeijingDateSchema, UuidSchema } from "./common.js";
import {
  BodyFetchStatusSchema,
  PlatformSchema,
  TaskImageModeSchema,
  TaskWorkStatusSchema,
} from "./enums.js";

const OptionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const BatchCreateTopicGroupTargetSchema = z.object({
  accountId: UuidSchema,
  topicAngle: OptionalTrimmed(500),
  tradeFocus: OptionalTrimmed(200),
  openingHook: OptionalTrimmed(500),
  mainSellingPoint: OptionalTrimmed(500),
  confirmedFacts: z.array(z.string().trim().min(1).max(300)).max(30).default([]),
  mustKeepItems: z.array(z.string().trim().min(1).max(200)).max(30).default([]),
  selectedComments: z.array(z.string().trim().min(1).max(500)).max(30).default([]),
  imageMode: TaskImageModeSchema.default("before_after"),
});
export type BatchCreateTopicGroupTarget = z.infer<typeof BatchCreateTopicGroupTargetSchema>;

export const BatchCreateTopicGroupRequestSchema = z.object({
  referencePostId: UuidSchema,
  referencePostRevisionId: UuidSchema.nullable().optional(),
  targets: z.array(BatchCreateTopicGroupTargetSchema).min(1, "请至少选择一个目标账号").max(20),
});
export type BatchCreateTopicGroupRequest = z.infer<typeof BatchCreateTopicGroupRequestSchema>;

export const TopicGroupReferenceSummarySchema = z.object({
  id: UuidSchema,
  title: z.string(),
  url: z.string().nullable(),
  bodyFetchStatus: BodyFetchStatusSchema,
  publishedDateBj: BeijingDateSchema.nullable(),
});
export type TopicGroupReferenceSummary = z.infer<typeof TopicGroupReferenceSummarySchema>;

export const TopicGroupSiblingBuiltinCheckSchema = z.object({
  status: CheckRunStatusSchema,
  isFresh: z.boolean(),
  charCount: z.number().int().nonnegative().nullable(),
  dupNumerator: z.number().int().nonnegative().nullable(),
  dupDenominator: z.number().int().nonnegative().nullable(),
  dupRatio: z.number().nullable(),
});
export type TopicGroupSiblingBuiltinCheck = z.infer<typeof TopicGroupSiblingBuiltinCheckSchema>;

export const TopicGroupSiblingItemSchema = z.object({
  taskId: UuidSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  platform: PlatformSchema,
  city: z.string().nullable(),
  tradeRole: z.string().nullable(),
  workStatus: TaskWorkStatusSchema,
  topicAngle: z.string().nullable(),
  tradeFocus: z.string().nullable(),
  openingHook: z.string().nullable(),
  mainSellingPoint: z.string().nullable(),
  selectedComments: z.array(z.string()),
  imageMode: TaskImageModeSchema,
  draftTitle: z.string(),
  draftBody: z.string(),
  draftHashtags: z.array(z.string()),
  draftBatchToken: z.string().nullable(),
  draftRevision: z.number().int().positive(),
  hasDraftContent: z.boolean(),
  draftUpdatedAt: z.string().datetime(),
  latestBuiltinCheck: TopicGroupSiblingBuiltinCheckSchema.nullable(),
});
export type TopicGroupSiblingItem = z.infer<typeof TopicGroupSiblingItemSchema>;

export const TopicGroupSiblingWarningSchema = z.object({
  kind: z.enum(["same_trade_similar_angle", "high_sibling_text_overlap"]),
  taskIds: z.array(UuidSchema).min(2),
  message: z.string().min(1),
});
export type TopicGroupSiblingWarning = z.infer<typeof TopicGroupSiblingWarningSchema>;

export const TopicGroupSummarySchema = z.object({
  topicGroupId: UuidSchema,
  referencePost: TopicGroupReferenceSummarySchema.nullable(),
  totalTasks: z.number().int().positive(),
  statusCounts: z.object({
    pendingCopy: z.number().int().nonnegative(),
    editing: z.number().int().nonnegative(),
    pendingReview: z.number().int().nonnegative(),
    readyToPublish: z.number().int().nonnegative(),
    completed: z.number().int().nonnegative(),
  }),
  accountNicknames: z.array(z.string()),
  latestUpdatedAt: z.string().datetime(),
});
export type TopicGroupSummary = z.infer<typeof TopicGroupSummarySchema>;

export const TopicGroupDetailSchema = z.object({
  topicGroupId: UuidSchema,
  referencePost: TopicGroupReferenceSummarySchema.nullable(),
  siblings: z.array(TopicGroupSiblingItemSchema),
  siblingWarnings: z.array(TopicGroupSiblingWarningSchema),
});
export type TopicGroupDetail = z.infer<typeof TopicGroupDetailSchema>;

export const TopicGroupListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(TopicGroupSummarySchema),
});
export type TopicGroupListResponse = z.infer<typeof TopicGroupListResponseSchema>;

export const TopicGroupDetailResponseSchema = z.object({
  requestId: z.string().min(1),
  group: TopicGroupDetailSchema,
});
export type TopicGroupDetailResponse = z.infer<typeof TopicGroupDetailResponseSchema>;

export const BatchCreateTopicGroupResponseSchema = z.object({
  requestId: z.string().min(1),
  group: TopicGroupDetailSchema,
});
export type BatchCreateTopicGroupResponse = z.infer<typeof BatchCreateTopicGroupResponseSchema>;
