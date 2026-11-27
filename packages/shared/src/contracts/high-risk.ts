import { z } from "zod";
import { BeijingDateSchema, Sha256HexSchema, UuidSchema } from "./common.js";
import { ImageAttemptStatusSchema, PlatformSchema, TaskWorkStatusSchema } from "./enums.js";

/**
 * 1. CSRF / Device Revoked (HTTP 403)
 * Spec §2.9: { code, message, requestId, requiresRelogin }
 */
export const AuthSecurityErrorCodeSchema = z.enum(["CSRF_INVALID", "DEVICE_REVOKED"]);
export type AuthSecurityErrorCode = z.infer<typeof AuthSecurityErrorCodeSchema>;

export const AuthSecurityErrorSchema = z
  .object({
    code: AuthSecurityErrorCodeSchema,
    message: z.string().min(1),
    requestId: z.string().min(1),
    requiresRelogin: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.code === "DEVICE_REVOKED" && !value.requiresRelogin) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["requiresRelogin"],
        message: "DEVICE_REVOKED must set requiresRelogin to true",
      });
    }
  });
export type AuthSecurityError = z.infer<typeof AuthSecurityErrorSchema>;

/**
 * 2. Revision Release Circuit Breaker (HTTP 409)
 * Spec §2.9: { code, message, taskId, requestedReleaseId, activeReleaseId, taskWorkStatus, canArchiveOldRelease }
 */
export const ReleaseClaimErrorCodeSchema = z.enum(["RELEASE_SUSPENDED", "RELEASE_SUPERSEDED"]);
export type ReleaseClaimErrorCode = z.infer<typeof ReleaseClaimErrorCodeSchema>;

export const ReleaseClaimErrorSchema = z
  .object({
    code: ReleaseClaimErrorCodeSchema,
    message: z.string().min(1),
    requestId: z.string().min(1),
    taskId: UuidSchema,
    requestedReleaseId: UuidSchema,
    activeReleaseId: UuidSchema.nullable(),
    taskWorkStatus: TaskWorkStatusSchema,
    canArchiveOldRelease: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.code === "RELEASE_SUPERSEDED" && value.activeReleaseId === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["activeReleaseId"],
        message: "RELEASE_SUPERSEDED should point to the current activeReleaseId",
      });
    }
  });
export type ReleaseClaimError = z.infer<typeof ReleaseClaimErrorSchema>;

/**
 * 3. Cross-Day Price Confirmation Guard (HTTP 428)
 * Spec §2.9: { code, message, releaseId, approvedDateBj, todayDateBj, quoteVersion, quoteSnapshot }
 */
export const QuoteSnapshotItemSchema = z.object({
  itemName: z.string().min(1),
  amountText: z.string().min(1),
  unit: z.string().min(1),
  scopeNote: z.string().optional(),
});
export type QuoteSnapshotItem = z.infer<typeof QuoteSnapshotItemSchema>;

export const QuoteSnapshotSchema = z.object({
  quoteVersion: z.number().int().positive(),
  currency: z.literal("CNY").default("CNY"),
  items: z.array(QuoteSnapshotItemSchema).min(1),
  note: z.string().optional(),
});
export type QuoteSnapshot = z.infer<typeof QuoteSnapshotSchema>;

export const PriceConfirmRequiredErrorSchema = z
  .object({
    code: z.literal("PRICE_CONFIRM_REQUIRED"),
    message: z.string().min(1),
    requestId: z.string().min(1),
    releaseId: UuidSchema,
    approvedDateBj: BeijingDateSchema,
    todayDateBj: BeijingDateSchema,
    quoteVersion: z.number().int().positive(),
    quoteSnapshot: QuoteSnapshotSchema,
  })
  .superRefine((value, ctx) => {
    if (value.todayDateBj <= value.approvedDateBj) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["todayDateBj"],
        message: "PRICE_CONFIRM_REQUIRED applies only when todayDateBj > approvedDateBj",
      });
    }
    if (value.quoteSnapshot.quoteVersion !== value.quoteVersion) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["quoteSnapshot", "quoteVersion"],
        message: "quoteSnapshot.quoteVersion must match quoteVersion",
      });
    }
  });
export type PriceConfirmRequiredError = z.infer<typeof PriceConfirmRequiredErrorSchema>;

/**
 * 4. Dual-Device Copy Draft Optimistic Lock Conflict (HTTP 409)
 * Spec §2.9: { code, message, taskId, clientRevision, serverRevision, serverDraft, conflictBackupVersionId }
 */
export const CopyDraftSnapshotSchema = z.object({
  title: z.string(),
  body: z.string(),
  hashtags: z.array(z.string()),
  contentHash: Sha256HexSchema,
  updatedAt: z.string().datetime(),
  updatedByDeviceId: UuidSchema.nullable(),
});
export type CopyDraftSnapshot = z.infer<typeof CopyDraftSnapshotSchema>;

export const DraftRevisionConflictErrorSchema = z
  .object({
    code: z.literal("DRAFT_REVISION_CONFLICT"),
    message: z.string().min(1),
    requestId: z.string().min(1),
    taskId: UuidSchema,
    clientRevision: z.number().int().nonnegative(),
    serverRevision: z.number().int().positive(),
    serverDraft: CopyDraftSnapshotSchema,
    conflictBackupVersionId: UuidSchema,
  })
  .superRefine((value, ctx) => {
    if (value.serverRevision <= value.clientRevision) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["serverRevision"],
        message: "serverRevision must be greater than clientRevision on conflict",
      });
    }
  });
export type DraftRevisionConflictError = z.infer<typeof DraftRevisionConflictErrorSchema>;

/**
 * 5. Same-Account Same-Day Daily Schedule Conflict (HTTP 409)
 * Spec §2.9: { code, message, accountId, platform, scheduleDateBj, existingScheduleId, existingTaskId, existingTaskTitle, existingVersion }
 */
export const ScheduleConflictErrorSchema = z.object({
  code: z.literal("SCHEDULE_CONFLICT"),
  message: z.string().min(1),
  requestId: z.string().min(1),
  accountId: UuidSchema,
  platform: PlatformSchema,
  scheduleDateBj: BeijingDateSchema,
  existingScheduleId: UuidSchema,
  existingTaskId: UuidSchema,
  existingTaskTitle: z.string(),
  existingVersion: z.number().int().positive(),
});
export type ScheduleConflictError = z.infer<typeof ScheduleConflictErrorSchema>;

export const ScheduleReplaceConfirmationSchema = z.object({
  replaceExisting: z.literal(true),
  expectedVersion: z.number().int().positive(),
  reason: z.string().trim().min(1).max(200).optional(),
});
export type ScheduleReplaceConfirmation = z.infer<typeof ScheduleReplaceConfirmationSchema>;

/**
 * 6. Image Generation Submission & Idempotent Reuse (HTTP 202 Accepted / HTTP 200 OK)
 * Spec §2.9: { attemptId, taskId, slotId, attemptNo, idempotencyKey, reused, status, slotEpochAtStart, supportsJobQuery, requiresManualRetryConfirm }
 */
export const ImageGenerationRetryOptionsSchema = z.object({
  forceNewAttempt: z.boolean().default(false),
});
export type ImageGenerationRetryOptions = z.infer<typeof ImageGenerationRetryOptionsSchema>;

export const ImageGenerationAttemptResponseSchema = z
  .object({
    requestId: z.string().min(1),
    attemptId: UuidSchema,
    taskId: UuidSchema,
    slotId: UuidSchema,
    attemptNo: z.number().int().positive(),
    idempotencyKey: Sha256HexSchema,
    reused: z.boolean(),
    status: ImageAttemptStatusSchema,
    slotEpochAtStart: z.number().int().nonnegative(),
    supportsJobQuery: z.boolean(),
    requiresManualRetryConfirm: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.status === "uncertain_timeout" && !value.requiresManualRetryConfirm) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["requiresManualRetryConfirm"],
        message: "uncertain_timeout must require explicit manual retry confirmation",
      });
    }
  });
export type ImageGenerationAttemptResponse = z.infer<typeof ImageGenerationAttemptResponseSchema>;

export const HighRiskErrorCodeSchema = z.enum([
  "CSRF_INVALID",
  "DEVICE_REVOKED",
  "RELEASE_SUSPENDED",
  "RELEASE_SUPERSEDED",
  "PRICE_CONFIRM_REQUIRED",
  "DRAFT_REVISION_CONFLICT",
  "SCHEDULE_CONFLICT",
]);
export type HighRiskErrorCode = z.infer<typeof HighRiskErrorCodeSchema>;

export const HTTP_STATUS_BY_HIGH_RISK_CODE = {
  CSRF_INVALID: 403,
  DEVICE_REVOKED: 403,
  RELEASE_SUSPENDED: 409,
  RELEASE_SUPERSEDED: 409,
  PRICE_CONFIRM_REQUIRED: 428,
  DRAFT_REVISION_CONFLICT: 409,
  SCHEDULE_CONFLICT: 409,
} as const satisfies Record<HighRiskErrorCode, number>;

export const HighRiskErrorSchema = z.union([
  AuthSecurityErrorSchema,
  ReleaseClaimErrorSchema,
  PriceConfirmRequiredErrorSchema,
  DraftRevisionConflictErrorSchema,
  ScheduleConflictErrorSchema,
]);
export type HighRiskError = z.infer<typeof HighRiskErrorSchema>;
