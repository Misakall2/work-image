import { z } from "zod";

export const PlatformSchema = z.enum(["xhs", "douyin"]);
export type Platform = z.infer<typeof PlatformSchema>;

export const DeviceTypeSchema = z.enum(["pc", "mobile"]);
export type DeviceType = z.infer<typeof DeviceTypeSchema>;

export const ProfileBindStatusSchema = z.enum(["bound", "pending_profile"]);
export type ProfileBindStatus = z.infer<typeof ProfileBindStatusSchema>;

export const DailyScheduleSourceTypeSchema = z.enum(["new_today", "carry_over"]);
export type DailyScheduleSourceType = z.infer<typeof DailyScheduleSourceTypeSchema>;

export const DailyScheduleStatusSchema = z.enum(["planned", "paused", "published"]);
export type DailyScheduleStatus = z.infer<typeof DailyScheduleStatusSchema>;

export const DailyScheduleEventTypeSchema = z.enum([
  "created",
  "replaced",
  "paused",
  "resumed",
  "published",
]);
export type DailyScheduleEventType = z.infer<typeof DailyScheduleEventTypeSchema>;

export const PatrolAccountStatusSchema = z.enum([
  "valid",
  "partial",
  "failed",
  "pending_profile",
]);
export type PatrolAccountStatus = z.infer<typeof PatrolAccountStatusSchema>;

export const BodyFetchStatusSchema = z.enum(["ok", "missing", "manual_filled"]);
export type BodyFetchStatus = z.infer<typeof BodyFetchStatusSchema>;

export const TaskWorkStatusSchema = z.enum([
  "pending_copy",
  "editing",
  "pending_review",
  "ready_to_publish",
  "completed",
]);
export type TaskWorkStatus = z.infer<typeof TaskWorkStatusSchema>;

export const TaskImageModeSchema = z.enum(["before_after", "standalone"]);
export type TaskImageMode = z.infer<typeof TaskImageModeSchema>;

export const ReleaseStatusSchema = z.enum(["active", "suspended", "superseded", "published"]);
export type ReleaseStatus = z.infer<typeof ReleaseStatusSchema>;

export const CopyVersionKindSchema = z.enum([
  "doubao_import",
  "manual_checkpoint",
  "submitted_review",
  "conflict_backup",
  "released",
]);
export type CopyVersionKind = z.infer<typeof CopyVersionKindSchema>;

export const ImageAttemptStatusSchema = z.enum([
  "queued",
  "running",
  "succeeded",
  "failed",
  "uncertain_timeout",
  "succeeded_stale",
]);
export type ImageAttemptStatus = z.infer<typeof ImageAttemptStatusSchema>;

export const PublishMatchStatusSchema = z.enum(["pending", "confirmed", "dismissed"]);
export type PublishMatchStatus = z.infer<typeof PublishMatchStatusSchema>;

export const ToolConnectionKindSchema = z.enum([
  "image_relay",
  "remote_mcp",
  "lingke",
  "patrol_source",
]);
export type ToolConnectionKind = z.infer<typeof ToolConnectionKindSchema>;
