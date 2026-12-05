import { z } from "zod";
import { CheckRunSchema } from "./checks.js";
import { BeijingDateSchema, Sha256HexSchema, UuidSchema } from "./common.js";
import {
  PlatformSchema,
  ReleaseStatusSchema,
  TaskImageModeSchema,
  TaskWorkStatusSchema,
} from "./enums.js";
import { AllowedImageMimeSchema } from "./image-relay.js";
import { ImageSlotTypeSchema, MediaAssetSummarySchema } from "./image-slots.js";
import { TaskQuoteItemSchema } from "./quotes.js";

export const ReviewBlockerCodeSchema = z.enum([
  "MISSING_TITLE",
  "MISSING_BODY",
  "BODY_TOO_LONG",
  "BUILTIN_CHECK_MISSING",
  "BUILTIN_CHECK_STALE",
  "UNRESOLVED_PLACEHOLDERS",
  "UNRESOLVED_MUST_FIX_RISKS",
  "BUILTIN_CHECK_FAILED",
  "LINGKE_CHECK_MISSING",
  "LINGKE_CHECK_STALE",
  "UNFILLED_QUOTE_AMOUNTS",
  "COPY_QUOTE_NOT_VERIFIED",
  "NO_SELECTED_IMAGES",
  "MISSING_COVER_IMAGE",
  "MULTIPLE_COVER_IMAGES",
  "DUPLICATE_SELECTED_ASSET",
  "BEFORE_AFTER_INCOMPLETE",
  "IMAGE_NEEDS_RECHECK",
  "QUOTE_IMAGE_STALE",
  "QUOTE_IMAGE_UNCONFIRMED",
  "UNACKNOWLEDGED_WARNINGS",
]);
export type ReviewBlockerCode = z.infer<typeof ReviewBlockerCodeSchema>;

export const ReviewBlockerSchema = z.object({
  code: ReviewBlockerCodeSchema,
  message: z.string().min(1),
  section: z.enum(["copy", "checks", "quotes", "images"]),
  targetId: z.string().nullable().optional(),
});
export type ReviewBlocker = z.infer<typeof ReviewBlockerSchema>;

export const ReviewWarningCodeSchema = z.enum([
  "CONTEXT_RISK_WORDS",
  "DUP_THRESHOLD_EXCEEDED",
  "MUST_KEEP_NOT_DETECTED",
]);
export type ReviewWarningCode = z.infer<typeof ReviewWarningCodeSchema>;

export const ReviewWarningSchema = z.object({
  code: ReviewWarningCodeSchema,
  message: z.string().min(1),
  overridden: z.boolean(),
});
export type ReviewWarning = z.infer<typeof ReviewWarningSchema>;

export const ReviewSlotAssetSelectionSchema = z.object({
  slotId: UuidSchema,
  assetId: UuidSchema,
  isCover: z.boolean(),
});
export type ReviewSlotAssetSelection = z.infer<typeof ReviewSlotAssetSelectionSchema>;

export const ReviewSelectedSlotSchema = z.object({
  slotId: UuidSchema,
  slotType: ImageSlotTypeSchema,
  sortOrder: z.number().int().nonnegative(),
  isCover: z.boolean(),
  paragraphRef: z.string().nullable(),
  needsRecheck: z.boolean(),
  asset: MediaAssetSummarySchema,
});
export type ReviewSelectedSlot = z.infer<typeof ReviewSelectedSlotSchema>;

export const ReleaseAssetSummarySchema = z.object({
  assetId: UuidSchema,
  sortOrder: z.number().int().nonnegative(),
  isCover: z.boolean(),
  boundQuoteVersion: z.number().int().positive().nullable(),
  storageKey: z.string().min(1),
  mimeType: AllowedImageMimeSchema,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fileSize: z.number().int().positive(),
  assetKind: z.string().min(1),
  auditSnapshot: z.record(z.string(), z.unknown()),
});
export type ReleaseAssetSummary = z.infer<typeof ReleaseAssetSummarySchema>;

export const TaskReleaseSummarySchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema,
  accountId: UuidSchema,
  platform: PlatformSchema,
  releaseNo: z.number().int().positive(),
  copyVersionId: UuidSchema,
  contentHash: Sha256HexSchema,
  titleSnapshot: z.string(),
  bodySnapshot: z.string(),
  hashtagsSnapshot: z.array(z.string()),
  quoteSnapshot: z.record(z.string(), z.unknown()),
  quoteVersion: z.number().int().positive(),
  hasPrice: z.boolean(),
  releaseStatus: ReleaseStatusSchema,
  wasEverClaimable: z.boolean(),
  approvedAt: z.string().datetime(),
  approvedDateBj: BeijingDateSchema,
  assets: z.array(ReleaseAssetSummarySchema),
});
export type TaskReleaseSummary = z.infer<typeof TaskReleaseSummarySchema>;

export const TaskReviewSummarySchema = z.object({
  task: z.object({
    id: UuidSchema,
    platform: PlatformSchema,
    accountId: UuidSchema,
    accountNickname: z.string(),
    accountPlatformCode: z.string(),
    workStatus: TaskWorkStatusSchema,
    imageMode: TaskImageModeSchema,
    quoteVersion: z.number().int().positive(),
    hasPrice: z.boolean(),
    activeReleaseId: UuidSchema.nullable(),
    latestPublishedReleaseId: UuidSchema.nullable(),
    confirmedFacts: z.array(z.string()),
    mustKeepItems: z.array(z.string()),
  }),
  draft: z.object({
    title: z.string(),
    body: z.string(),
    hashtags: z.array(z.string()),
    contentHash: Sha256HexSchema,
    revision: z.number().int().positive(),
    quoteVerifiedVersion: z.number().int().positive().nullable(),
    updatedAt: z.string().datetime(),
  }),
  checks: z.object({
    latestBuiltin: CheckRunSchema.nullable(),
    latestLingke: CheckRunSchema.nullable(),
  }),
  quoteItems: z.array(TaskQuoteItemSchema),
  selectedSlots: z.array(ReviewSelectedSlotSchema),
  expectedSlotAssetOrder: z.array(ReviewSlotAssetSelectionSchema),
  blockers: z.array(ReviewBlockerSchema),
  warnings: z.array(ReviewWarningSchema),
  canApprove: z.boolean(),
  releases: z.array(TaskReleaseSummarySchema),
});
export type TaskReviewSummary = z.infer<typeof TaskReviewSummarySchema>;

export const SubmitReviewRequestSchema = z.object({
  note: z.string().trim().max(500).nullable().optional(),
});
export type SubmitReviewRequest = z.infer<typeof SubmitReviewRequestSchema>;

export const RejectReviewRequestSchema = z.object({
  reason: z.string().trim().min(1, "请填写退回修改原因").max(500),
});
export type RejectReviewRequest = z.infer<typeof RejectReviewRequestSchema>;

export const ApproveReviewRequestSchema = z.object({
  expectedDraftRevision: z.number().int().positive(),
  expectedContentHash: Sha256HexSchema,
  expectedQuoteVersion: z.number().int().positive(),
  expectedSlotAssetOrder: z.array(ReviewSlotAssetSelectionSchema).min(1, "至少需要一张已选发布图片"),
  confirmFactsAndMustKeep: z.literal(true),
  confirmImageCopyAlignment: z.literal(true),
  confirmFinalQuotesAndOrder: z.literal(true),
  confirmWarningsReviewed: z.boolean().default(false),
});
export type ApproveReviewRequest = z.infer<typeof ApproveReviewRequestSchema>;

export const StartRevisionRequestSchema = z.object({
  reason: z.string().trim().max(500).nullable().optional(),
});
export type StartRevisionRequest = z.infer<typeof StartRevisionRequestSchema>;

export const TaskReviewSummaryResponseSchema = z.object({
  requestId: z.string().min(1),
  review: TaskReviewSummarySchema,
});
export type TaskReviewSummaryResponse = z.infer<typeof TaskReviewSummaryResponseSchema>;

export const TaskReleaseActionResponseSchema = z.object({
  requestId: z.string().min(1),
  workStatus: TaskWorkStatusSchema,
  release: TaskReleaseSummarySchema.nullable(),
  suspendedReleaseId: UuidSchema.nullable().optional(),
  internalNote: z.string().nullable().optional(),
});
export type TaskReleaseActionResponse = z.infer<typeof TaskReleaseActionResponseSchema>;

export const TaskReleaseListResponseSchema = z.object({
  requestId: z.string().min(1),
  items: z.array(TaskReleaseSummarySchema),
});
export type TaskReleaseListResponse = z.infer<typeof TaskReleaseListResponseSchema>;
