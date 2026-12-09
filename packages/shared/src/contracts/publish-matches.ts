import { z } from "zod";
import { BeijingDateSchema, UuidSchema } from "./common.js";
import {
  BodyFetchStatusSchema,
  DeviceTypeSchema,
  PlatformSchema,
  ReleaseStatusSchema,
  TaskWorkStatusSchema,
} from "./enums.js";
import {
  NewerActiveReleaseActionSchema,
  PublishRecordSummarySchema,
} from "./publish-records.js";

export const MATCH_PUBLISH_QUEUE_NAME = "match-publish" as const;

export const PublishMatchCandidateStatusSchema = z.enum(["pending", "confirmed", "dismissed"]);
export type PublishMatchCandidateStatus = z.infer<typeof PublishMatchCandidateStatusSchema>;

export const MatchPublishJobPayloadSchema = z.object({
  ownerUserId: UuidSchema,
  platform: PlatformSchema,
  accountId: UuidSchema,
  patrolRunId: UuidSchema.nullable().optional(),
  minScore: z.number().min(0.1).max(1).default(0.4),
});
export type MatchPublishJobPayload = z.infer<typeof MatchPublishJobPayloadSchema>;

export const ScanPublishMatchesRequestSchema = z.object({
  platform: PlatformSchema.default("xhs"),
  accountId: UuidSchema.optional(),
  patrolRunId: UuidSchema.optional(),
  minScore: z.number().min(0.1).max(1).default(0.4),
});
export type ScanPublishMatchesRequest = z.infer<typeof ScanPublishMatchesRequestSchema>;

export const ScanPublishMatchesResponseSchema = z.object({
  requestId: z.string().min(1),
  platform: PlatformSchema,
  scannedAccountsCount: z.number().int().nonnegative(),
  eligibleReleasesCount: z.number().int().nonnegative(),
  scannedPostsCount: z.number().int().nonnegative(),
  upsertedPendingCount: z.number().int().nonnegative(),
  dismissedStaleCount: z.number().int().nonnegative(),
});
export type ScanPublishMatchesResponse = z.infer<typeof ScanPublishMatchesResponseSchema>;

export const ListPublishMatchesQuerySchema = z.object({
  status: PublishMatchCandidateStatusSchema.default("pending"),
  platform: PlatformSchema.optional(),
  accountId: UuidSchema.optional(),
  taskId: UuidSchema.optional(),
  matchedPostId: UuidSchema.optional(),
});
export type ListPublishMatchesQuery = z.infer<typeof ListPublishMatchesQuerySchema>;

export const PublishMatchCandidateItemSchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  phoneGroupId: UuidSchema.nullable(),
  taskId: UuidSchema,
  taskWorkStatus: TaskWorkStatusSchema,
  matchedReleaseId: UuidSchema,
  matchedReleaseNo: z.number().int().positive(),
  matchedReleaseStatus: ReleaseStatusSchema,
  matchedReleaseTitle: z.string(),
  matchedReleaseApprovedAt: z.string().datetime(),
  matchedReleaseApprovedDateBj: BeijingDateSchema,
  hasNewerActiveRelease: z.boolean(),
  activeNewerReleaseId: UuidSchema.nullable(),
  matchedPostId: UuidSchema,
  matchedPlatformPostId: z.string().min(1),
  matchedPostUrl: z.string().nullable(),
  matchedPostTitle: z.string(),
  matchedPostPublishedAt: z.string().datetime().nullable(),
  matchedPostPublishedDateBj: BeijingDateSchema.nullable(),
  matchedPostBodyStatus: BodyFetchStatusSchema,
  firstPatrolRunId: UuidSchema.nullable(),
  lastPatrolRunId: UuidSchema.nullable(),
  similarityScore: z.number().min(0).max(1),
  status: PublishMatchCandidateStatusSchema,
  /** Number of pending match candidates referencing the same matchedPostId (for side-by-side disambiguation). */
  competingCandidateCount: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type PublishMatchCandidateItem = z.infer<typeof PublishMatchCandidateItemSchema>;

export const ListPublishMatchesResponseSchema = z.object({
  requestId: z.string().min(1),
  deviceType: DeviceTypeSchema,
  enforcedPhoneGroupId: UuidSchema.nullable(),
  items: z.array(PublishMatchCandidateItemSchema),
});
export type ListPublishMatchesResponse = z.infer<typeof ListPublishMatchesResponseSchema>;

export const ConfirmPublishMatchRequestSchema = z.object({
  newerActiveReleaseAction: NewerActiveReleaseActionSchema.default("keep_active"),
});
export type ConfirmPublishMatchRequest = z.infer<typeof ConfirmPublishMatchRequestSchema>;

export const ConfirmPublishMatchResponseSchema = z.object({
  requestId: z.string().min(1),
  candidateId: UuidSchema,
  status: PublishMatchCandidateStatusSchema,
  reused: z.boolean(),
  workStatus: TaskWorkStatusSchema,
  releaseStatus: ReleaseStatusSchema,
  record: PublishRecordSummarySchema,
  hasActiveNewerRelease: z.boolean(),
  activeNewerReleaseId: UuidSchema.nullable(),
  dismissedCompetingCount: z.number().int().nonnegative(),
});
export type ConfirmPublishMatchResponse = z.infer<typeof ConfirmPublishMatchResponseSchema>;

export const DismissPublishMatchResponseSchema = z.object({
  requestId: z.string().min(1),
  candidateId: UuidSchema,
  status: PublishMatchCandidateStatusSchema,
});
export type DismissPublishMatchResponse = z.infer<typeof DismissPublishMatchResponseSchema>;
