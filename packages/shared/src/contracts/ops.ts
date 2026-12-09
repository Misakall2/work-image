import { z } from "zod";

export const OPS_BACKUP_QUEUE_NAME = "ops-pg-backup" as const;
export const OPS_BACKUP_MONITOR_QUEUE_NAME = "ops-backup-monitor" as const;
export const OPS_STORAGE_GC_QUEUE_NAME = "ops-storage-gc" as const;

export const OPS_CRON_SCHEDULES = {
  /** Daily 03:00 Asia/Shanghai PostgreSQL full backup (Tech Spec §1.4 & §4.2) */
  pgBackup: "0 3 * * *",
  /** Daily 04:00 Asia/Shanghai backup missed-run monitor (Tech Spec §1.4 & §4.2) */
  backupMonitor: "0 4 * * *",
  /** Daily 04:00 Asia/Shanghai object storage GC (Tech Spec §1.4 & §4.3) */
  storageGc: "0 4 * * *",
} as const;

export const BackupTargetSchema = z.enum(["postgres", "s3_sync"]);
export type BackupTarget = z.infer<typeof BackupTargetSchema>;

export const BackupRunStatusSchema = z.enum(["running", "succeeded", "failed"]);
export type BackupRunStatus = z.infer<typeof BackupRunStatusSchema>;

export const BackupAlertReasonSchema = z.enum([
  "BACKUP_FAILED",
  "BACKUP_MISSED_TODAY",
]);
export type BackupAlertReason = z.infer<typeof BackupAlertReasonSchema>;

export const BackupRunItemSchema = z.object({
  id: z.string().uuid(),
  backupDateBj: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  target: BackupTargetSchema,
  status: BackupRunStatusSchema,
  storageKey: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative().nullable(),
  verifiedOk: z.boolean(),
  errorSummary: z.string().nullable(),
  startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().nullable(),
});
export type BackupRunItem = z.infer<typeof BackupRunItemSchema>;

export const BackupHealthStatusResponseSchema = z.object({
  todayDateBj: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hasVerifiedTodayBackup: z.boolean(),
  needsAlertBanner: z.boolean(),
  alertReason: BackupAlertReasonSchema.nullable(),
  alertMessage: z.string().nullable(),
  rpoTargetHours: z.number().int().positive(),
  rtoTargetMinutes: z.number().int().positive(),
  latestRun: BackupRunItemSchema.nullable(),
  recentRuns: z.array(BackupRunItemSchema),
});
export type BackupHealthStatusResponse = z.infer<typeof BackupHealthStatusResponseSchema>;

export const TriggerBackupRequestSchema = z.object({
  target: BackupTargetSchema.default("postgres"),
});
export type TriggerBackupRequest = z.infer<typeof TriggerBackupRequestSchema>;

export const TriggerBackupResponseSchema = z.object({
  run: BackupRunItemSchema,
  prunedBackupKeys: z.array(z.string()),
});
export type TriggerBackupResponse = z.infer<typeof TriggerBackupResponseSchema>;

export const TriggerStorageGcRequestSchema = z.object({
  dryRun: z.boolean().default(true),
});
export type TriggerStorageGcRequest = z.infer<typeof TriggerStorageGcRequestSchema>;

export const StorageGcReportSchema = z.object({
  dryRun: z.boolean(),
  scannedAt: z.string().datetime(),
  softDeletedTaskAssetsDeleted: z.number().int().nonnegative(),
  staleUnselectedAssetsDeleted: z.number().int().nonnegative(),
  orphanStorageObjectsDeleted: z.number().int().nonnegative(),
  protectedReleaseAssetsSkipped: z.number().int().nonnegative(),
  recentOrphanObjectsSkipped: z.number().int().nonnegative(),
  deletedAssetIds: z.array(z.string().uuid()),
  deletedStorageKeys: z.array(z.string()),
});
export type StorageGcReport = z.infer<typeof StorageGcReportSchema>;

export const TriggerStorageGcResponseSchema = z.object({
  report: StorageGcReportSchema,
});
export type TriggerStorageGcResponse = z.infer<typeof TriggerStorageGcResponseSchema>;

export const RestoreDrillTableCheckSchema = z.object({
  table: z.string(),
  sourceRows: z.number().int().nonnegative(),
  restoredRows: z.number().int().nonnegative(),
  matched: z.boolean(),
});
export type RestoreDrillTableCheck = z.infer<typeof RestoreDrillTableCheckSchema>;

export const RestoreDrillReportSchema = z.object({
  ok: z.boolean(),
  backupRunId: z.string().uuid().nullable(),
  storageKey: z.string(),
  restoredDatabase: z.string(),
  tocEntriesCount: z.number().int().nonnegative(),
  foreignKeyConstraintCount: z.number().int().nonnegative(),
  crossOwnerFkAttackBlocked: z.boolean(),
  tableChecks: z.array(RestoreDrillTableCheckSchema),
  durationMs: z.number().int().nonnegative(),
});
export type RestoreDrillReport = z.infer<typeof RestoreDrillReportSchema>;
