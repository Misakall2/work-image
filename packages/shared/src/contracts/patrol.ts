import { z } from "zod";
import {
  PaginationQuerySchema,
  UuidSchema,
  createPaginatedResponseSchema,
} from "./common.js";
import { PatrolAccountStatusSchema, PlatformSchema } from "./enums.js";

export const PATROL_ACCOUNT_QUEUE_NAME = "patrol-account" as const;

export const PatrolRunModeSchema = z.enum([
  "scheduled_0900",
  "manual_boot",
  "history_backfill",
  "single_retry",
]);
export type PatrolRunMode = z.infer<typeof PatrolRunModeSchema>;

export const PatrolFetchModeSchema = z.enum(["recent_14d", "history_backfill"]);
export type PatrolFetchMode = z.infer<typeof PatrolFetchModeSchema>;

export const PatrolAdapterCapabilitiesSchema = z.object({
  supportsExactProfileMatch: z.boolean(),
  supportsPostBody: z.boolean(),
  supportsCommentDetail: z.boolean(),
  supportsUnattendedSchedule: z.boolean(),
  supportsHistoryPagination: z.boolean(),
});
export type PatrolAdapterCapabilities = z.infer<typeof PatrolAdapterCapabilitiesSchema>;

export type FieldState<T> =
  | { status: "ok"; value: T }
  | { status: "null_unknown" }
  | { status: "error"; code: string };

export function createFieldStateSchema<T extends z.ZodTypeAny>(valueSchema: T) {
  return z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), value: valueSchema }),
    z.object({ status: z.literal("null_unknown") }),
    z.object({ status: z.literal("error"), code: z.string().min(1).max(80) }),
  ]);
}

export const PatrolPostItemSchema = z.object({
  platformPostId: z.string().trim().min(1).nullable(),
  url: z.string().trim().url().nullable(),
  title: createFieldStateSchema(z.string()),
  body: createFieldStateSchema(z.string()),
  publishedAt: createFieldStateSchema(z.string().min(1)),
  observedAt: z.string().datetime(),
  likesCount: createFieldStateSchema(z.number().int().nonnegative()),
  commentsCount: createFieldStateSchema(z.number().int().nonnegative()),
});
export type PatrolPostItem = z.infer<typeof PatrolPostItemSchema>;

export const PatrolCommentItemSchema = z.object({
  platformCommentId: z.string().trim().min(1).nullable(),
  authorName: z.string().nullable(),
  content: z.string().min(1),
  commentedAt: z.string().datetime().nullable(),
});
export type PatrolCommentItem = z.infer<typeof PatrolCommentItemSchema>;

export const PatrolAccountJobPayloadSchema = z.object({
  patrolRunId: UuidSchema,
  ownerUserId: UuidSchema,
  platform: PlatformSchema,
  accountId: UuidSchema,
  fetchMode: PatrolFetchModeSchema.default("recent_14d"),
  attemptNo: z.number().int().positive().default(1),
});
export type PatrolAccountJobPayload = z.infer<typeof PatrolAccountJobPayloadSchema>;

// ---------------------------------------------------------------------------
// Patrol Run & Coverage REST Contracts
// ---------------------------------------------------------------------------

export const StartPatrolRunRequestSchema = z.object({
  platform: PlatformSchema.default("xhs"),
  mode: z.enum(["scheduled_0900", "manual_boot", "history_backfill"]).default("manual_boot"),
  adapterName: z.string().trim().min(1).max(80).default("mock_patrol_adapter"),
  accountIds: z.array(UuidSchema).max(500).optional(),
});
export type StartPatrolRunRequest = z.infer<typeof StartPatrolRunRequestSchema>;

export const RetryPatrolAccountRequestSchema = z.object({
  accountId: UuidSchema,
});
export type RetryPatrolAccountRequest = z.infer<typeof RetryPatrolAccountRequestSchema>;

export const PatrolCoverageSummarySchema = z.object({
  totalAccounts: z.number().int().nonnegative(),
  validCount: z.number().int().nonnegative(),
  partialCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  pendingProfileCount: z.number().int().nonnegative(),
  completedAccountsCount: z.number().int().nonnegative(),
  validCoverageRatio: z.number().min(0).max(1),
  hasCoverageGap: z.boolean(),
  bodyAvailableCount: z.number().int().nonnegative(),
  bodyMissingCount: z.number().int().nonnegative(),
  bodyAvailabilityRatio: z.number().min(0).max(1).nullable(),
});
export type PatrolCoverageSummary = z.infer<typeof PatrolCoverageSummarySchema>;

export const PatrolAccountResultItemSchema = z.object({
  id: UuidSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  status: PatrolAccountStatusSchema,
  isEmptyVerified: z.boolean(),
  postsSeen: z.number().int().nonnegative(),
  missingFields: z.array(z.string()),
  errorCode: z.string().nullable(),
  observedAt: z.string().datetime(),
});
export type PatrolAccountResultItem = z.infer<typeof PatrolAccountResultItemSchema>;

export const PatrolRunSummarySchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  mode: PatrolRunModeSchema,
  adapterName: z.string().min(1),
  coverage: PatrolCoverageSummarySchema,
  firstCandidateAt: z.string().datetime().nullable(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
});
export type PatrolRunSummary = z.infer<typeof PatrolRunSummarySchema>;

export const PatrolRunDetailSchema = PatrolRunSummarySchema.extend({
  accountResults: z.array(PatrolAccountResultItemSchema),
});
export type PatrolRunDetail = z.infer<typeof PatrolRunDetailSchema>;

export const PatrolRunResponseSchema = z.object({
  requestId: z.string().min(1),
  run: PatrolRunDetailSchema,
  enqueuedAccountCount: z.number().int().nonnegative().optional(),
});
export type PatrolRunResponse = z.infer<typeof PatrolRunResponseSchema>;

export const RetryPatrolAccountResponseSchema = z.object({
  requestId: z.string().min(1),
  patrolRunId: UuidSchema,
  accountId: UuidSchema,
  attemptNo: z.number().int().positive(),
  enqueued: z.boolean(),
});
export type RetryPatrolAccountResponse = z.infer<typeof RetryPatrolAccountResponseSchema>;

export const ListPatrolRunsQuerySchema = PaginationQuerySchema.extend({
  platform: PlatformSchema.optional(),
  mode: PatrolRunModeSchema.optional(),
});
export type ListPatrolRunsQuery = z.infer<typeof ListPatrolRunsQuerySchema>;

export const PatrolRunListResponseSchema = createPaginatedResponseSchema(PatrolRunSummarySchema);
export type PatrolRunListResponse = z.infer<typeof PatrolRunListResponseSchema>;
