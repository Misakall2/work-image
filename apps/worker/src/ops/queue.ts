import type { AppDatabase } from "@work-image/db";
import {
  BEIJING_TIMEZONE,
  OPS_BACKUP_MONITOR_QUEUE_NAME,
  OPS_BACKUP_QUEUE_NAME,
  OPS_CRON_SCHEDULES,
  OPS_STORAGE_GC_QUEUE_NAME,
} from "@work-image/shared";
import type PgBoss from "pg-boss";
import {
  type BackupArchiveStorage,
  type OpsAlertDispatcher,
  type PgDumpRestoreTools,
  runBackupMonitorCheck,
  runPostgresBackup,
} from "./backup.js";
import { type GcObjectStorage, runStorageGc } from "./storage-gc.js";

export interface OpsWorkerDeps {
  db: AppDatabase;
  databaseUrl: string;
  backupStorage: BackupArchiveStorage;
  gcStorage?: GcObjectStorage;
  pgTools?: PgDumpRestoreTools;
  backupEncryptionKey32B?: Buffer;
  alertDispatcher?: OpsAlertDispatcher;
}

export interface OpsStorageGcJobData {
  dryRun?: boolean;
}

/**
 * Register pg-boss workers for daily PG backup, 04:00 missed-run monitor, and 04:00 object storage GC
 * (Tech Spec §1.4 & §4.2 / §4.3).
 */
export async function registerOpsWorkers(
  boss: PgBoss,
  deps: OpsWorkerDeps,
): Promise<{
  backupWorkerId: string;
  monitorWorkerId: string;
  gcWorkerId: string;
}> {
  await boss.createQueue(OPS_BACKUP_QUEUE_NAME);
  await boss.createQueue(OPS_BACKUP_MONITOR_QUEUE_NAME);
  await boss.createQueue(OPS_STORAGE_GC_QUEUE_NAME);

  const backupWorkerId = await boss.work(
    OPS_BACKUP_QUEUE_NAME,
    { batchSize: 1, pollingIntervalSeconds: 1 },
    async () => {
      await runPostgresBackup({
        db: deps.db,
        databaseUrl: deps.databaseUrl,
        storage: deps.backupStorage,
        pgTools: deps.pgTools,
        backupEncryptionKey32B: deps.backupEncryptionKey32B,
        alertDispatcher: deps.alertDispatcher,
      });
    },
  );

  const monitorWorkerId = await boss.work(
    OPS_BACKUP_MONITOR_QUEUE_NAME,
    { batchSize: 1, pollingIntervalSeconds: 1 },
    async () => {
      await runBackupMonitorCheck({
        db: deps.db,
        alertDispatcher: deps.alertDispatcher,
      });
    },
  );

  const gcWorkerId = await boss.work<OpsStorageGcJobData>(
    OPS_STORAGE_GC_QUEUE_NAME,
    { batchSize: 1, pollingIntervalSeconds: 1 },
    async (jobs) => {
      for (const job of jobs) {
        await runStorageGc({
          db: deps.db,
          storage: deps.gcStorage,
          dryRun: job.data?.dryRun ?? false,
        });
      }
    },
  );

  return { backupWorkerId, monitorWorkerId, gcWorkerId };
}

/**
 * Register Beijing-timezone (`Asia/Shanghai`) cron schedules per Tech Spec §1.4:
 * - `0 3 * * *` -> PostgreSQL full backup
 * - `0 4 * * *` -> Backup missed-run monitor
 * - `0 4 * * *` -> Object storage orphan GC
 */
export async function scheduleOpsCronJobs(boss: PgBoss): Promise<void> {
  await boss.schedule(
    OPS_BACKUP_QUEUE_NAME,
    OPS_CRON_SCHEDULES.pgBackup,
    {},
    { tz: BEIJING_TIMEZONE },
  );
  await boss.schedule(
    OPS_BACKUP_MONITOR_QUEUE_NAME,
    OPS_CRON_SCHEDULES.backupMonitor,
    {},
    { tz: BEIJING_TIMEZONE },
  );
  await boss.schedule(
    OPS_STORAGE_GC_QUEUE_NAME,
    OPS_CRON_SCHEDULES.storageGc,
    { dryRun: false },
    { tz: BEIJING_TIMEZONE },
  );
}
