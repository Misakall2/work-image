import { z } from "zod";
import {
  BeijingDateSchema,
  PaginationQuerySchema,
  UuidSchema,
  createPaginatedResponseSchema,
} from "./common.js";
import {
  DailyScheduleEventTypeSchema,
  DailyScheduleSourceTypeSchema,
  DailyScheduleStatusSchema,
  PlatformSchema,
  TaskWorkStatusSchema,
} from "./enums.js";

export const ScheduleCandidateTaskSchema = z.object({
  taskId: UuidSchema,
  title: z.string(),
  topicAngle: z.string().nullable(),
  workStatus: TaskWorkStatusSchema,
  hasPrice: z.boolean(),
  activeReleaseId: UuidSchema.nullable(),
  activeReleaseNo: z.number().int().positive().nullable(),
  activeReleaseApprovedDateBj: BeijingDateSchema.nullable(),
  updatedAt: z.string().datetime(),
});
export type ScheduleCandidateTask = z.infer<typeof ScheduleCandidateTaskSchema>;

export const DailyScheduleItemSchema = z.object({
  id: UuidSchema,
  accountId: UuidSchema,
  platform: PlatformSchema,
  scheduleDateBj: BeijingDateSchema,
  taskId: UuidSchema,
  taskTitle: z.string(),
  taskWorkStatus: TaskWorkStatusSchema,
  hasPrice: z.boolean(),
  activeReleaseId: UuidSchema.nullable(),
  activeReleaseNo: z.number().int().positive().nullable(),
  activeReleaseApprovedDateBj: BeijingDateSchema.nullable(),
  sourceType: DailyScheduleSourceTypeSchema,
  status: DailyScheduleStatusSchema,
  isTempAdded: z.boolean(),
  version: z.number().int().positive(),
  updatedByDeviceId: UuidSchema.nullable(),
  updatedAt: z.string().datetime(),
});
export type DailyScheduleItem = z.infer<typeof DailyScheduleItemSchema>;

export const DailyScheduleAccountRowSchema = z.object({
  accountId: UuidSchema,
  platform: PlatformSchema,
  platformAccountCode: z.string().min(1),
  nickname: z.string().min(1),
  phoneGroupId: UuidSchema.nullable(),
  isMyPostingAccount: z.boolean(),
  schedule: DailyScheduleItemSchema.nullable(),
  /** Ready-to-publish tasks from earlier/current approvals that can be carried over with "今天发这篇". */
  carryOverCandidates: z.array(ScheduleCandidateTaskSchema),
  /** Other active/in-progress non-completed tasks belonging to this account. */
  availableTasks: z.array(ScheduleCandidateTaskSchema),
});
export type DailyScheduleAccountRow = z.infer<typeof DailyScheduleAccountRowSchema>;

export const DailyScheduleBoardSummarySchema = z.object({
  scheduleDateBj: BeijingDateSchema,
  todayDateBj: BeijingDateSchema,
  fixedPostingCount: z.number().int().nonnegative(),
  tempAddedCount: z.number().int().nonnegative(),
  plannedCount: z.number().int().nonnegative(),
  pausedCount: z.number().int().nonnegative(),
  publishedCount: z.number().int().nonnegative(),
  unscheduledFixedCount: z.number().int().nonnegative(),
  carryOverCount: z.number().int().nonnegative(),
});
export type DailyScheduleBoardSummary = z.infer<typeof DailyScheduleBoardSummarySchema>;

export const GetDailySchedulesQuerySchema = z.object({
  date: BeijingDateSchema.optional(),
});
export type GetDailySchedulesQuery = z.infer<typeof GetDailySchedulesQuerySchema>;

export const DailyScheduleBoardResponseSchema = z.object({
  requestId: z.string().min(1),
  enforcedPhoneGroupId: UuidSchema.nullable(),
  summary: DailyScheduleBoardSummarySchema,
  rows: z.array(DailyScheduleAccountRowSchema),
  /** Non-fixed posting accounts owned by the operator that can be temporarily added for this date only. */
  tempAddableAccounts: z.array(
    z.object({
      id: UuidSchema,
      platform: PlatformSchema,
      platformAccountCode: z.string().min(1),
      nickname: z.string().min(1),
      phoneGroupId: UuidSchema.nullable(),
    }),
  ),
});
export type DailyScheduleBoardResponse = z.infer<typeof DailyScheduleBoardResponseSchema>;

export const UpsertDailyScheduleRequestSchema = z.object({
  accountId: UuidSchema,
  scheduleDateBj: BeijingDateSchema.optional(),
  taskId: UuidSchema,
  sourceType: DailyScheduleSourceTypeSchema.default("new_today"),
  isTempAdded: z.boolean().optional(),
  replaceExisting: z.boolean().default(false),
  expectedVersion: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(200).optional(),
});
export type UpsertDailyScheduleRequest = z.infer<typeof UpsertDailyScheduleRequestSchema>;

export const DailyScheduleMutationResponseSchema = z.object({
  requestId: z.string().min(1),
  action: z.enum(["created", "replaced", "paused", "resumed"]),
  schedule: DailyScheduleItemSchema,
  replacedTaskId: UuidSchema.nullable(),
});
export type DailyScheduleMutationResponse = z.infer<typeof DailyScheduleMutationResponseSchema>;

export const ScheduleStatusChangeRequestSchema = z.object({
  expectedVersion: z.number().int().positive().optional(),
  reason: z.string().trim().min(1).max(200).optional(),
});
export type ScheduleStatusChangeRequest = z.infer<typeof ScheduleStatusChangeRequestSchema>;

export const DailyScheduleEventSchema = z.object({
  id: UuidSchema,
  scheduleId: UuidSchema,
  accountId: UuidSchema,
  accountNickname: z.string().min(1),
  accountPlatformCode: z.string().min(1),
  platform: PlatformSchema,
  scheduleDateBj: BeijingDateSchema,
  eventType: DailyScheduleEventTypeSchema,
  oldTaskId: UuidSchema.nullable(),
  oldTaskTitle: z.string().nullable(),
  newTaskId: UuidSchema.nullable(),
  newTaskTitle: z.string().nullable(),
  oldSourceType: DailyScheduleSourceTypeSchema.nullable(),
  newSourceType: DailyScheduleSourceTypeSchema.nullable(),
  actorUserId: UuidSchema,
  actorUsername: z.string().min(1),
  actorDeviceId: UuidSchema.nullable(),
  actorDeviceName: z.string().nullable(),
  reason: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type DailyScheduleEvent = z.infer<typeof DailyScheduleEventSchema>;

export const ListDailyScheduleEventsQuerySchema = PaginationQuerySchema.extend({
  date: BeijingDateSchema.optional(),
  accountId: UuidSchema.optional(),
  scheduleId: UuidSchema.optional(),
  eventType: DailyScheduleEventTypeSchema.optional(),
});
export type ListDailyScheduleEventsQuery = z.infer<typeof ListDailyScheduleEventsQuerySchema>;

export const DailyScheduleEventListResponseSchema = createPaginatedResponseSchema(
  DailyScheduleEventSchema,
);
export type DailyScheduleEventListResponse = z.infer<typeof DailyScheduleEventListResponseSchema>;
