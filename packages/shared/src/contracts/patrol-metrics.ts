import { z } from "zod";
import { BeijingDateSchema, UuidSchema } from "./common.js";
import { PatrolCommentItemSchema } from "./patrol.js";

export const PostReadTypeSchema = z.enum(["detail_viewed", "dismissed"]);
export type PostReadType = z.infer<typeof PostReadTypeSchema>;

export const PostMetricSnapshotItemSchema = z.object({
  id: UuidSchema,
  postId: UuidSchema,
  patrolRunId: UuidSchema,
  observationAttemptNo: z.number().int().positive(),
  observedAt: z.string().datetime(),
  observedDateBj: BeijingDateSchema,
  dayAge: z.number().int().nullable(),
  likesCount: z.number().int().nonnegative().nullable(),
  commentsCount: z.number().int().nonnegative().nullable(),
  isInitialIngest: z.boolean(),
});
export type PostMetricSnapshotItem = z.infer<typeof PostMetricSnapshotItemSchema>;

export const PostCommentRecordSchema = z.object({
  id: UuidSchema,
  postId: UuidSchema,
  platformCommentId: z.string().nullable(),
  isTraceable: z.boolean(),
  authorName: z.string().nullable(),
  content: z.string().min(1),
  commentedAt: z.string().datetime().nullable(),
  isInquiryDetected: z.boolean(),
  firstSeenAt: z.string().datetime(),
});
export type PostCommentRecord = z.infer<typeof PostCommentRecordSchema>;

export const PostUserReadStateItemSchema = z.object({
  postId: UuidSchema,
  lastReadType: PostReadTypeSchema,
  baselineSnapshotId: UuidSchema,
  baselineObservedAt: z.string().datetime(),
  readAt: z.string().datetime(),
});
export type PostUserReadStateItem = z.infer<typeof PostUserReadStateItemSchema>;

export const MetricComparisonDetailSchema = z.object({
  actualValue: z.number().int().nonnegative().nullable(),
  peerSampleCount: z.number().int().nonnegative(),
  peerMedian: z.number().nullable(),
  ratioToMedian: z.number().nullable(),
  deltaFromMedian: z.number().nullable(),
  triggered: z.boolean(),
});

export const SameDayAgeEvaluationSchema = z.object({
  dayAge: z.number().int().nullable(),
  tier: z.enum(["above_normal", "worth_watching"]),
  ratioThreshold: z.number().positive(),
  minPeerSamples: z.number().int().positive(),
  likes: MetricComparisonDetailSchema,
  comments: MetricComparisonDetailSchema,
  triggerReasons: z.array(z.enum(["likes_above_normal", "comments_above_normal"])),
});

export const OldPostDeltaEvaluationSchema = z.object({
  baselineType: z.enum(["human_read", "initial_ingest"]),
  baselineSnapshotId: UuidSchema,
  baselineObservedAt: z.string().datetime(),
  latestSnapshotId: UuidSchema,
  latestObservedAt: z.string().datetime(),
  elapsedHoursSinceBaseline: z.number().nonnegative(),
  baselineLikes: z.number().int().nonnegative().nullable(),
  latestLikes: z.number().int().nonnegative().nullable(),
  likesDelta: z.number().int().nullable(),
  baselineComments: z.number().int().nonnegative().nullable(),
  latestComments: z.number().int().nonnegative().nullable(),
  commentsDelta: z.number().int().nullable(),
  traceableNewInquiryCount: z.number().int().nonnegative(),
  traceableNewInquiryIds: z.array(UuidSchema),
  shouldReflow: z.boolean(),
  triggerReasons: z.array(z.enum(["likes_delta", "comments_delta", "new_inquiry_comment"])),
});

export const GetPostMetricsQuerySchema = z.object({
  ratioThreshold: z.coerce.number().min(1).max(10).default(1.5),
});
export type GetPostMetricsQuery = z.infer<typeof GetPostMetricsQuerySchema>;

export const PostMetricsDetailResponseSchema = z.object({
  requestId: z.string().min(1),
  postId: UuidSchema,
  accountId: UuidSchema,
  publishedDateBj: BeijingDateSchema.nullable(),
  firstSnapshotId: UuidSchema.nullable(),
  latestSnapshotId: UuidSchema.nullable(),
  snapshots: z.array(PostMetricSnapshotItemSchema),
  comments: z.array(PostCommentRecordSchema),
  readState: PostUserReadStateItemSchema.nullable(),
  sameDayAgeEvaluation: SameDayAgeEvaluationSchema.nullable(),
  oldPostDeltaEvaluation: OldPostDeltaEvaluationSchema.nullable(),
});
export type PostMetricsDetailResponse = z.infer<typeof PostMetricsDetailResponseSchema>;

export const IngestPostCommentsRequestSchema = z.object({
  comments: z.array(PatrolCommentItemSchema).min(1).max(500),
});
export type IngestPostCommentsRequest = z.infer<typeof IngestPostCommentsRequestSchema>;

export const IngestPostCommentsResponseSchema = z.object({
  requestId: z.string().min(1),
  postId: UuidSchema,
  receivedCount: z.number().int().nonnegative(),
  insertedCount: z.number().int().nonnegative(),
  deduplicatedCount: z.number().int().nonnegative(),
  traceableInquiryCount: z.number().int().nonnegative(),
});
export type IngestPostCommentsResponse = z.infer<typeof IngestPostCommentsResponseSchema>;

export const MarkPostReadRequestSchema = z.object({
  readType: PostReadTypeSchema,
  /** Exact snapshot ID currently rendered on the operator's screen when viewing or dismissing. */
  baselineSnapshotId: UuidSchema,
});
export type MarkPostReadRequest = z.infer<typeof MarkPostReadRequestSchema>;

export const MarkPostReadResponseSchema = z.object({
  requestId: z.string().min(1),
  readState: PostUserReadStateItemSchema,
  oldPostDeltaEvaluation: OldPostDeltaEvaluationSchema.nullable(),
});
export type MarkPostReadResponse = z.infer<typeof MarkPostReadResponseSchema>;
