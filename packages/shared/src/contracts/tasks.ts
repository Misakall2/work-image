import { z } from "zod";
import {
  PaginationQuerySchema,
  Sha256HexSchema,
  UuidSchema,
  createPaginatedResponseSchema,
} from "./common.js";
import {
  BodyFetchStatusSchema,
  CopyVersionKindSchema,
  PlatformSchema,
  TaskImageModeSchema,
  TaskWorkStatusSchema,
} from "./enums.js";
import { ReferencePostAccountSummarySchema } from "./reference-posts.js";

const OptionalNullableTrimmedString = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();

export const TaskAccountProfileSnapshotSchema = z.object({
  nickname: z.string().min(1),
  platformAccountCode: z.string().min(1),
  platform: PlatformSchema,
  city: z.string().nullable(),
  tradeRole: z.string().nullable(),
  publicTitle: z.string().nullable(),
  serviceArea: z.string().nullable(),
  teamAdvantages: z.array(z.string()),
  defaultTone: z.string().nullable(),
  defaultWritingTemplateId: UuidSchema.nullable(),
  capturedAt: z.string().datetime(),
});
export type TaskAccountProfileSnapshot = z.infer<typeof TaskAccountProfileSnapshotSchema>;

export const TaskReferenceSummarySchema = z.object({
  postId: UuidSchema,
  platform: PlatformSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountCode: z.string().min(1),
  title: z.string(),
  url: z.string().url().nullable(),
  bodyFetchStatus: BodyFetchStatusSchema,
  lockedRevisionId: UuidSchema.nullable(),
  lockedRevisionNo: z.number().int().positive().nullable(),
  lockedTitle: z.string().nullable(),
  lockedBody: z.string().nullable(),
  lockedContentHash: Sha256HexSchema.nullable(),
});
export type TaskReferenceSummary = z.infer<typeof TaskReferenceSummarySchema>;

export const TaskCopyDraftSchema = z.object({
  taskId: UuidSchema,
  title: z.string(),
  body: z.string(),
  hashtags: z.array(z.string()),
  contentHash: Sha256HexSchema,
  doubaoPromptRendered: z.string().nullable(),
  templateVersionId: UuidSchema.nullable(),
  batchToken: z.string().nullable(),
  quoteVerifiedVersion: z.number().int().positive().nullable(),
  revision: z.number().int().positive(),
  updatedByDeviceId: UuidSchema.nullable(),
  updatedAt: z.string().datetime(),
});
export type TaskCopyDraft = z.infer<typeof TaskCopyDraftSchema>;

export const TaskCopyVersionSchema = z.object({
  id: UuidSchema,
  taskId: UuidSchema,
  versionNo: z.number().int().positive(),
  versionKind: CopyVersionKindSchema,
  isCurrent: z.boolean(),
  title: z.string(),
  body: z.string(),
  hashtags: z.array(z.string()),
  contentHash: Sha256HexSchema,
  doubaoPromptRendered: z.string().nullable(),
  templateVersionId: UuidSchema.nullable(),
  createdByDeviceId: UuidSchema.nullable(),
  submittedAt: z.string().datetime().nullable(),
  supersededAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type TaskCopyVersion = z.infer<typeof TaskCopyVersionSchema>;

export const TaskSummarySchema = z.object({
  id: UuidSchema,
  platform: PlatformSchema,
  accountId: UuidSchema,
  account: ReferencePostAccountSummarySchema,
  referencePostId: UuidSchema.nullable(),
  referencePostRevisionId: UuidSchema.nullable(),
  topicGroupId: UuidSchema.nullable(),
  workStatus: TaskWorkStatusSchema,
  topicAngle: z.string().nullable(),
  tradeFocus: z.string().nullable(),
  openingHook: z.string().nullable(),
  mainSellingPoint: z.string().nullable(),
  imageMode: TaskImageModeSchema,
  quoteVersion: z.number().int().positive(),
  hasPrice: z.boolean(),
  draftTitle: z.string(),
  draftRevision: z.number().int().positive(),
  draftUpdatedAt: z.string().datetime(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type TaskSummary = z.infer<typeof TaskSummarySchema>;

export const TaskDetailSchema = TaskSummarySchema.extend({
  accountProfileSnapshot: TaskAccountProfileSnapshotSchema.nullable(),
  confirmedFacts: z.array(z.string()),
  mustKeepItems: z.array(z.string()),
  selectedComments: z.array(z.string()),
  sharedSceneVars: z.record(z.string(), z.unknown()),
  reference: TaskReferenceSummarySchema.nullable(),
  draft: TaskCopyDraftSchema,
  versions: z.array(TaskCopyVersionSchema),
});
export type TaskDetail = z.infer<typeof TaskDetailSchema>;

const StringListField = z
  .array(z.string().trim().min(1).max(300))
  .max(50)
  .default([]);

export const CreateTaskRequestSchema = z
  .object({
    accountId: UuidSchema,
    referencePostId: UuidSchema.nullable().optional(),
    referencePostRevisionId: UuidSchema.nullable().optional(),
    topicGroupId: UuidSchema.nullable().optional(),
    topicAngle: OptionalNullableTrimmedString(300),
    tradeFocus: OptionalNullableTrimmedString(120),
    openingHook: OptionalNullableTrimmedString(300),
    mainSellingPoint: OptionalNullableTrimmedString(300),
    confirmedFacts: StringListField,
    mustKeepItems: StringListField,
    selectedComments: StringListField,
    imageMode: TaskImageModeSchema.default("before_after"),
    sharedSceneVars: z.record(z.string(), z.unknown()).default({}),
  })
  .superRefine((value, ctx) => {
    if (value.referencePostRevisionId && !value.referencePostId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["referencePostRevisionId"],
        message: "referencePostRevisionId requires referencePostId",
      });
    }
  });
export type CreateTaskRequest = z.infer<typeof CreateTaskRequestSchema>;

export const UpdateTaskBriefRequestSchema = z.object({
  topicAngle: OptionalNullableTrimmedString(300),
  tradeFocus: OptionalNullableTrimmedString(120),
  openingHook: OptionalNullableTrimmedString(300),
  mainSellingPoint: OptionalNullableTrimmedString(300),
  confirmedFacts: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  mustKeepItems: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  selectedComments: z.array(z.string().trim().min(1).max(300)).max(50).optional(),
  imageMode: TaskImageModeSchema.optional(),
  sharedSceneVars: z.record(z.string(), z.unknown()).optional(),
  refreshAccountSnapshot: z.boolean().optional(),
});
export type UpdateTaskBriefRequest = z.infer<typeof UpdateTaskBriefRequestSchema>;

export const SaveTaskDraftRequestSchema = z.object({
  expectedRevision: z.number().int().positive(),
  title: z.string().max(300),
  body: z.string().max(50000),
  hashtags: z
    .array(z.string().trim().min(1).max(60))
    .max(30)
    .default([]),
});
export type SaveTaskDraftRequest = z.infer<typeof SaveTaskDraftRequestSchema>;

export const CreateTaskCopyVersionRequestSchema = z.object({
  versionKind: z.enum(["manual_checkpoint"]).default("manual_checkpoint"),
});
export type CreateTaskCopyVersionRequest = z.infer<typeof CreateTaskCopyVersionRequestSchema>;

export const CloneTaskToAccountRequestSchema = z.object({
  targetAccountId: UuidSchema,
  topicAngle: OptionalNullableTrimmedString(300),
  tradeFocus: OptionalNullableTrimmedString(120),
  openingHook: OptionalNullableTrimmedString(300),
  mainSellingPoint: OptionalNullableTrimmedString(300),
});
export type CloneTaskToAccountRequest = z.infer<typeof CloneTaskToAccountRequestSchema>;

export const ListTasksQuerySchema = PaginationQuerySchema.extend({
  platform: PlatformSchema.optional(),
  accountId: UuidSchema.optional(),
  workStatus: TaskWorkStatusSchema.optional(),
  referencePostId: UuidSchema.optional(),
  topicGroupId: UuidSchema.optional(),
  q: z.string().trim().max(100).optional(),
});
export type ListTasksQuery = z.infer<typeof ListTasksQuerySchema>;

export const TaskDetailResponseSchema = z.object({
  requestId: z.string().min(1),
  task: TaskDetailSchema,
});
export type TaskDetailResponse = z.infer<typeof TaskDetailResponseSchema>;

export const TaskListResponseSchema = createPaginatedResponseSchema(TaskSummarySchema);
export type TaskListResponse = z.infer<typeof TaskListResponseSchema>;

export const SaveTaskDraftResponseSchema = z.object({
  requestId: z.string().min(1),
  taskWorkStatus: TaskWorkStatusSchema,
  draft: TaskCopyDraftSchema,
});
export type SaveTaskDraftResponse = z.infer<typeof SaveTaskDraftResponseSchema>;

export const CreateTaskCopyVersionResponseSchema = z.object({
  requestId: z.string().min(1),
  version: TaskCopyVersionSchema,
  versions: z.array(TaskCopyVersionSchema),
});
export type CreateTaskCopyVersionResponse = z.infer<typeof CreateTaskCopyVersionResponseSchema>;

export const DeleteTaskResponseSchema = z.object({
  requestId: z.string().min(1),
  taskId: UuidSchema,
  deletedAt: z.string().datetime(),
});
export type DeleteTaskResponse = z.infer<typeof DeleteTaskResponseSchema>;
