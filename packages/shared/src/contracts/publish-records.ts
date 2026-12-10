import { z } from "zod";
import { BeijingDateSchema, UuidSchema } from "./common.js";
import {
  DeviceTypeSchema,
  PlatformSchema,
  ReleaseStatusSchema,
  TaskWorkStatusSchema,
} from "./enums.js";

export const PublishConfirmMethodSchema = z.enum(["manual", "patrol_match"]);
export type PublishConfirmMethod = z.infer<typeof PublishConfirmMethodSchema>;

export const NewerActiveReleaseActionSchema = z.enum(["keep_active", "supersede_and_complete"]);
export type NewerActiveReleaseAction = z.infer<typeof NewerActiveReleaseActionSchema>;

const OptionalNullableUrl = z
  .string()
  .trim()
  .max(2000)
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional()
  .refine(
    (v) => v === undefined || v === null || /^https?:\/\/.+/i.test(v),
    "作品链接必须以 http:// 或 https:// 开头",
  );

const OptionalNullablePostId = z
  .string()
  .trim()
  .max(120)
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

const OptionalNullableDatetime = z
  .string()
  .trim()
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional()
  .refine(
    (v) => v === undefined || v === null || !Number.isNaN(Date.parse(v)),
    "平台发布时间必须为合法 ISO 时间格式",
  );

export const ConfirmPublishRequestSchema = z.object({
  platformPostUrl: OptionalNullableUrl,
  platformPostId: OptionalNullablePostId,
  platformPublishedAt: OptionalNullableDatetime,
  newerActiveReleaseAction: NewerActiveReleaseActionSchema.default("keep_active"),
});
export type ConfirmPublishRequest = z.infer<typeof ConfirmPublishRequestSchema>;

export const UpdatePublishRecordRequestSchema = z.object({
  platformPostUrl: OptionalNullableUrl,
  platformPostId: OptionalNullablePostId,
  platformPublishedAt: OptionalNullableDatetime,
});
export type UpdatePublishRecordRequest = z.infer<typeof UpdatePublishRecordRequestSchema>;

export const PublishRecordSummarySchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  taskId: UuidSchema,
  releaseId: UuidSchema,
  releaseNo: z.number().int().positive(),
  titleSnapshot: z.string(),
  isPrimary: z.boolean(),
  confirmMethod: PublishConfirmMethodSchema,
  platformPostId: z.string().nullable(),
  platformPostUrl: z.string().nullable(),
  platformPublishedAt: z.string().datetime().nullable(),
  confirmedAt: z.string().datetime(),
  effectivePublishDateBj: BeijingDateSchema,
});
export type PublishRecordSummary = z.infer<typeof PublishRecordSummarySchema>;

export const ConfirmPublishResponseSchema = z.object({
  requestId: z.string().min(1),
  reused: z.boolean(),
  workStatus: TaskWorkStatusSchema,
  releaseStatus: ReleaseStatusSchema,
  record: PublishRecordSummarySchema,
  hasActiveNewerRelease: z.boolean(),
  activeNewerReleaseId: UuidSchema.nullable(),
});
export type ConfirmPublishResponse = z.infer<typeof ConfirmPublishResponseSchema>;

export const PublishRecordResponseSchema = z.object({
  requestId: z.string().min(1),
  record: PublishRecordSummarySchema,
});
export type PublishRecordResponse = z.infer<typeof PublishRecordResponseSchema>;

export const PublishRecordListQuerySchema = z.object({
  taskId: UuidSchema.optional(),
  accountId: UuidSchema.optional(),
});
export type PublishRecordListQuery = z.infer<typeof PublishRecordListQuerySchema>;

export const PublishRecordListResponseSchema = z.object({
  requestId: z.string().min(1),
  deviceType: DeviceTypeSchema,
  enforcedPhoneGroupId: UuidSchema.nullable(),
  items: z.array(PublishRecordSummarySchema),
});
export type PublishRecordListResponse = z.infer<typeof PublishRecordListResponseSchema>;

export const ClaimHistoryReleaseItemSchema = z.object({
  releaseId: UuidSchema,
  taskId: UuidSchema,
  accountId: UuidSchema,
  phoneGroupId: UuidSchema.nullable(),
  platform: PlatformSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  releaseNo: z.number().int().positive(),
  titleSnapshot: z.string(),
  releaseStatus: ReleaseStatusSchema,
  wasEverClaimable: z.boolean(),
  approvedAt: z.string().datetime(),
  approvedDateBj: BeijingDateSchema,
  hasPrice: z.boolean(),
  quoteVersion: z.number().int().positive(),
  hasNewerActiveRelease: z.boolean(),
  activeNewerReleaseId: UuidSchema.nullable(),
  publishRecord: PublishRecordSummarySchema.nullable(),
});
export type ClaimHistoryReleaseItem = z.infer<typeof ClaimHistoryReleaseItemSchema>;

export const ClaimHistoryListResponseSchema = z.object({
  requestId: z.string().min(1),
  deviceType: DeviceTypeSchema,
  enforcedPhoneGroupId: UuidSchema.nullable(),
  items: z.array(ClaimHistoryReleaseItemSchema),
});
export type ClaimHistoryListResponse = z.infer<typeof ClaimHistoryListResponseSchema>;
