import { z } from "zod";
import {
  BeijingDateSchema,
  PaginationQuerySchema,
  Sha256HexSchema,
  UuidSchema,
  createPaginatedResponseSchema,
} from "./common.js";
import { BodyFetchStatusSchema, PlatformSchema } from "./enums.js";

export const ReferencePostSourceTypeSchema = z.enum(["patrol", "manual"]);
export type ReferencePostSourceType = z.infer<typeof ReferencePostSourceTypeSchema>;

export const ReferencePostRevisionSourceSchema = z.enum([
  "patrol_fetch",
  "manual_fill",
  "manual_edit",
]);
export type ReferencePostRevisionSource = z.infer<typeof ReferencePostRevisionSourceSchema>;

export const ManualRevisionSourceSchema = z.enum(["manual_fill", "manual_edit"]);
export type ManualRevisionSource = z.infer<typeof ManualRevisionSourceSchema>;

export const ReferencePostAccountSummarySchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  nickname: z.string().min(1).max(100),
  platformAccountCode: z.string().min(1).max(80),
});
export type ReferencePostAccountSummary = z.infer<typeof ReferencePostAccountSummarySchema>;

export const ReferencePostRevisionSchema = z.object({
  id: UuidSchema,
  postId: UuidSchema,
  platform: PlatformSchema,
  revisionNo: z.number().int().positive(),
  source: ReferencePostRevisionSourceSchema,
  title: z.string(),
  body: z.string().min(1),
  contentHash: Sha256HexSchema,
  actorUserId: UuidSchema.nullable(),
  patrolRunId: UuidSchema.nullable(),
  createdAt: z.string().datetime(),
});
export type ReferencePostRevision = z.infer<typeof ReferencePostRevisionSchema>;

export const ReferencePostSchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  accountId: UuidSchema,
  account: ReferencePostAccountSummarySchema,
  platformPostId: z.string().min(1).max(160),
  sourceType: ReferencePostSourceTypeSchema,
  url: z.string().url().nullable(),
  title: z.string(),
  body: z.string().nullable(),
  bodyFetchStatus: BodyFetchStatusSchema,
  currentRevisionId: UuidSchema.nullable(),
  revisionCount: z.number().int().nonnegative(),
  publishedAt: z.string().datetime().nullable(),
  publishedDateBj: BeijingDateSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ReferencePost = z.infer<typeof ReferencePostSchema>;

export const ReferencePostDetailSchema = ReferencePostSchema.extend({
  revisions: z.array(ReferencePostRevisionSchema),
});
export type ReferencePostDetail = z.infer<typeof ReferencePostDetailSchema>;

const OptionalNullableTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

const OptionalNullableUrl = z
  .union([z.literal(""), z.string().trim().url().max(1000)])
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

const OptionalNullableDatetime = z
  .union([z.literal(""), z.string().trim().datetime({ offset: true })])
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

export const CreateReferencePostRequestSchema = z.object({
  accountId: UuidSchema,
  platformPostId: OptionalNullableTrimmedString(160),
  url: OptionalNullableUrl,
  title: z.string().trim().min(1, "参考作品标题不能为空").max(300),
  body: OptionalNullableTrimmedString(50000),
  publishedAt: OptionalNullableDatetime,
});
export type CreateReferencePostRequest = z.infer<typeof CreateReferencePostRequestSchema>;

export const CreateReferencePostRevisionRequestSchema = z.object({
  title: z.string().trim().min(1, "修订标题不能为空").max(300).optional(),
  body: z.string().trim().min(1, "参考作品正文不能为空").max(50000),
  source: ManualRevisionSourceSchema.optional(),
});
export type CreateReferencePostRevisionRequest = z.infer<
  typeof CreateReferencePostRevisionRequestSchema
>;

export const ListReferencePostsQuerySchema = PaginationQuerySchema.extend({
  platform: PlatformSchema.optional(),
  accountId: UuidSchema.optional(),
  bodyFetchStatus: BodyFetchStatusSchema.optional(),
  sourceType: ReferencePostSourceTypeSchema.optional(),
  q: z.string().trim().max(100).optional(),
});
export type ListReferencePostsQuery = z.infer<typeof ListReferencePostsQuerySchema>;

export const ReferencePostDetailResponseSchema = z.object({
  requestId: z.string().min(1),
  post: ReferencePostDetailSchema,
});
export type ReferencePostDetailResponse = z.infer<typeof ReferencePostDetailResponseSchema>;

export const CreateReferencePostRevisionResponseSchema = z.object({
  requestId: z.string().min(1),
  post: ReferencePostDetailSchema,
  revision: ReferencePostRevisionSchema,
});
export type CreateReferencePostRevisionResponse = z.infer<
  typeof CreateReferencePostRevisionResponseSchema
>;

export const ReferencePostListResponseSchema = createPaginatedResponseSchema(ReferencePostSchema);
export type ReferencePostListResponse = z.infer<typeof ReferencePostListResponseSchema>;
