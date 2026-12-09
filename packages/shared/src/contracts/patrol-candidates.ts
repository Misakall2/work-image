import { z } from "zod";
import { BeijingDateSchema, UuidSchema } from "./common.js";
import { BodyFetchStatusSchema, PlatformSchema, TaskImageModeSchema, TaskWorkStatusSchema } from "./enums.js";
import {
  OldPostDeltaEvaluationSchema,
  PostUserReadStateItemSchema,
  SameDayAgeEvaluationSchema,
} from "./patrol-metrics.js";
import { PatrolRunSummarySchema } from "./patrol.js";

export const PatrolCandidateBucketSchema = z.enum([
  "above_normal",
  "worth_watching",
  "old_post_reflow",
]);
export type PatrolCandidateBucket = z.infer<typeof PatrolCandidateBucketSchema>;

export const PatrolCandidateInquiryHighlightSchema = z.object({
  id: UuidSchema,
  authorName: z.string().nullable(),
  content: z.string().min(1),
  commentedAt: z.string().datetime(),
});
export type PatrolCandidateInquiryHighlight = z.infer<typeof PatrolCandidateInquiryHighlightSchema>;

export const PatrolCandidateCardSchema = z.object({
  postId: UuidSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  platform: PlatformSchema,
  platformPostId: z.string().min(1),
  url: z.string().nullable(),
  title: z.string(),
  bodyFetchStatus: BodyFetchStatusSchema,
  publishedAt: z.string().datetime().nullable(),
  publishedDateBj: BeijingDateSchema.nullable(),
  /** Exact latest snapshot ID rendered on this card; pass back when locking human read baseline. */
  latestSnapshotId: UuidSchema,
  latestObservedAt: z.string().datetime(),
  dayAge: z.number().int().nullable(),
  likesCount: z.number().int().nonnegative().nullable(),
  commentsCount: z.number().int().nonnegative().nullable(),
  bucket: PatrolCandidateBucketSchema,
  isRead: z.boolean(),
  readState: PostUserReadStateItemSchema.nullable(),
  sameDayAgeEvaluation: SameDayAgeEvaluationSchema.nullable(),
  oldPostDeltaEvaluation: OldPostDeltaEvaluationSchema.nullable(),
  newInquiryHighlights: z.array(PatrolCandidateInquiryHighlightSchema),
  reasonSummary: z.string().min(1),
});
export type PatrolCandidateCard = z.infer<typeof PatrolCandidateCardSchema>;

export const PatrolFailedAccountItemSchema = z.object({
  patrolRunId: UuidSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  status: z.enum(["failed", "partial"]),
  errorCode: z.string().nullable(),
  missingFields: z.array(z.string()),
  observedAt: z.string().datetime(),
});
export type PatrolFailedAccountItem = z.infer<typeof PatrolFailedAccountItemSchema>;

export const PatrolHomepageOverviewSchema = z.object({
  totalAccounts: z.number().int().nonnegative(),
  boundProfileCount: z.number().int().nonnegative(),
  pendingProfileCount: z.number().int().nonnegative(),
  fixedPostingCount: z.number().int().nonnegative(),
  latestRecentRun: PatrolRunSummarySchema.nullable(),
  latestHistoryRun: PatrolRunSummarySchema.nullable(),
  failedAccounts: z.array(PatrolFailedAccountItemSchema),
});
export type PatrolHomepageOverview = z.infer<typeof PatrolHomepageOverviewSchema>;

export const GetPatrolCandidatesQuerySchema = z.object({
  platform: PlatformSchema.default("xhs"),
  ratioThreshold: z.coerce.number().min(1).max(10).default(1.5),
  recentDays: z.coerce.number().int().min(1).max(30).default(14),
  accountId: UuidSchema.optional(),
  includeRead: z
    .union([z.boolean(), z.enum(["true", "false"])])
    .transform((v) => v === true || v === "true")
    .default(false),
});
export type GetPatrolCandidatesQuery = z.infer<typeof GetPatrolCandidatesQuerySchema>;

export const PatrolCandidatesDashboardResponseSchema = z.object({
  requestId: z.string().min(1),
  todayBeijingDate: BeijingDateSchema,
  platform: PlatformSchema,
  ratioThreshold: z.number().positive(),
  recentDays: z.number().int().positive(),
  patrolOverview: PatrolHomepageOverviewSchema,
  counts: z.object({
    aboveNormalCount: z.number().int().nonnegative(),
    worthWatchingCount: z.number().int().nonnegative(),
    oldPostReflowCount: z.number().int().nonnegative(),
    totalActiveCandidates: z.number().int().nonnegative(),
    inspectedPostsCount: z.number().int().nonnegative(),
  }),
  aboveNormal: z.array(PatrolCandidateCardSchema),
  worthWatching: z.array(PatrolCandidateCardSchema),
  oldPostReflow: z.array(PatrolCandidateCardSchema),
  emptyStateReason: z.string().nullable(),
});
export type PatrolCandidatesDashboardResponse = z.infer<
  typeof PatrolCandidatesDashboardResponseSchema
>;

export const SelectTasksFromCandidateRequestSchema = z.object({
  targetAccountIds: z.array(UuidSchema).min(1).max(30),
  selectedCommentIds: z.array(UuidSchema).max(50).default([]),
  angleNotes: z.string().trim().max(2000).optional(),
  imageMode: TaskImageModeSchema.default("before_after"),
  /** Optional snapshot ID rendered when selecting; locks human detail_viewed baseline atomically. */
  baselineSnapshotId: UuidSchema.optional(),
});
export type SelectTasksFromCandidateRequest = z.infer<typeof SelectTasksFromCandidateRequestSchema>;

export const SelectTasksFromCandidateResponseSchema = z.object({
  requestId: z.string().min(1),
  sourcePostId: UuidSchema,
  topicGroupId: UuidSchema,
  selectedCommentCount: z.number().int().nonnegative(),
  createdTasks: z.array(
    z.object({
      taskId: UuidSchema,
      targetAccountId: UuidSchema,
      targetAccountNickname: z.string().min(1),
      targetAccountPlatformCode: z.string().min(1),
      workStatus: TaskWorkStatusSchema,
    }),
  ),
});
export type SelectTasksFromCandidateResponse = z.infer<
  typeof SelectTasksFromCandidateResponseSchema
>;
