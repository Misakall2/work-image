import {
  type AppDatabase,
  backupRuns,
  imageGenerationAttempts,
  mediaAssets,
  releaseAssets,
  taskImageSlots,
  tasks,
} from "@work-image/db";
import {
  type BackupHealthStatusResponse,
  type BackupRunItem,
  type BackupTarget,
  STORAGE_GC_POLICY,
  type StorageGcReport,
  type TriggerBackupResponse,
  evaluateBackupHealth,
  todayBeijingDate,
} from "@work-image/shared";
import { desc, inArray, isNotNull, sql } from "drizzle-orm";

export interface ApiGcStorageEntry {
  storageKey: string;
  sizeBytes: number;
  lastModified: Date;
}

export interface ApiOpsGcStorage {
  listObjects(prefix: string): Promise<ApiGcStorageEntry[]>;
  deleteObject(storageKey: string): Promise<void>;
}

export interface ApiOpsBackupExecutor {
  runBackup(params: {
    db: AppDatabase;
    target: BackupTarget;
    now: Date;
  }): Promise<TriggerBackupResponse>;
}

export interface OpsServiceOptions {
  backupExecutor?: ApiOpsBackupExecutor;
  gcStorage?: ApiOpsGcStorage;
  now?: () => Date;
}

function toBackupRunItem(row: typeof backupRuns.$inferSelect): BackupRunItem {
  return {
    id: row.id,
    backupDateBj: row.backupDateBj,
    target: row.target as BackupRunItem["target"],
    status: row.status as BackupRunItem["status"],
    storageKey: row.storageKey ?? null,
    sizeBytes: row.sizeBytes ?? null,
    verifiedOk: row.verifiedOk,
    errorSummary: row.errorSummary ?? null,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export class OpsService {
  private readonly nowFn: () => Date;

  constructor(
    private readonly db: AppDatabase | null,
    private readonly options: OpsServiceOptions = {},
  ) {
    this.nowFn = options.now ?? (() => new Date());
  }

  private requireDb(): AppDatabase {
    if (!this.db) {
      throw new Error("Database is not configured for OpsService");
    }
    return this.db;
  }

  async getBackupStatus(): Promise<BackupHealthStatusResponse> {
    const db = this.requireDb();
    const now = this.nowFn();

    const rows = await db
      .select()
      .from(backupRuns)
      .orderBy(desc(backupRuns.startedAt))
      .limit(14);

    const recentRuns = rows.map(toBackupRunItem);
    const evaluation = evaluateBackupHealth({
      runs: recentRuns,
      now,
    });

    return {
      todayDateBj: evaluation.todayDateBj,
      hasVerifiedTodayBackup: evaluation.hasVerifiedTodayBackup,
      needsAlertBanner: evaluation.needsAlertBanner,
      alertReason: evaluation.alertReason,
      alertMessage: evaluation.alertMessage,
      rpoTargetHours: 24,
      rtoTargetMinutes: 60,
      latestRun: evaluation.latestRun,
      recentRuns,
    };
  }

  async triggerBackup(target: BackupTarget = "postgres"): Promise<TriggerBackupResponse> {
    const db = this.requireDb();
    const now = this.nowFn();

    if (this.options.backupExecutor) {
      return this.options.backupExecutor.runBackup({ db, target, now });
    }

    // Default safe DB-recorded run when Worker queue / external S3 executor is not injected
    const backupDateBj = todayBeijingDate(now);
    const [row] = await db
      .insert(backupRuns)
      .values({
        backupDateBj,
        target,
        status: "running",
        verifiedOk: false,
        startedAt: now,
      })
      .returning();

    return {
      run: toBackupRunItem(row!),
      prunedBackupKeys: [],
    };
  }

  async runStorageGc(dryRun: boolean): Promise<StorageGcReport> {
    const db = this.requireDb();
    const now = this.nowFn();
    const storage = this.options.gcStorage;

    const softDeleteCutoff = new Date(
      now.getTime() - STORAGE_GC_POLICY.softDeletedTaskRetentionDays * 24 * 60 * 60 * 1000,
    );
    const unselectedCutoff = new Date(
      now.getTime() - STORAGE_GC_POLICY.unselectedCandidateRetentionDays * 24 * 60 * 60 * 1000,
    );
    const orphanGraceCutoff = new Date(
      now.getTime() - STORAGE_GC_POLICY.orphanObjectGraceHours * 60 * 60 * 1000,
    );

    const releaseAssetRows = await db
      .select({ assetId: releaseAssets.assetId })
      .from(releaseAssets);
    const protectedReleaseAssetIds = new Set(releaseAssetRows.map((r) => r.assetId));

    const allAssets = await db.select().from(mediaAssets);
    const protectedReleaseStorageKeys = new Set<string>();
    for (const asset of allAssets) {
      if (protectedReleaseAssetIds.has(asset.id)) {
        protectedReleaseStorageKeys.add(asset.storageKey);
      }
    }

    const expiredDeletedTasks = await db
      .select({ id: tasks.id })
      .from(tasks)
      .where(sql`${tasks.deletedAt} IS NOT NULL AND ${tasks.deletedAt} <= ${softDeleteCutoff}`);
    const expiredDeletedTaskIds = new Set(expiredDeletedTasks.map((t) => t.id));

    const slotRefs = await db
      .select({
        taskId: taskImageSlots.taskId,
        selectedAssetId: taskImageSlots.selectedAssetId,
        sharedFromAssetId: taskImageSlots.sharedFromAssetId,
      })
      .from(taskImageSlots);

    const attemptRefs = await db
      .select({
        taskId: imageGenerationAttempts.taskId,
        refAssetId: imageGenerationAttempts.refAssetId,
      })
      .from(imageGenerationAttempts)
      .where(isNotNull(imageGenerationAttempts.refAssetId));

    const liveReferencedAssetIds = new Set<string>();
    const allSlotOrAttemptReferencedIds = new Set<string>();
    for (const s of slotRefs) {
      if (s.selectedAssetId) {
        allSlotOrAttemptReferencedIds.add(s.selectedAssetId);
        if (!expiredDeletedTaskIds.has(s.taskId)) liveReferencedAssetIds.add(s.selectedAssetId);
      }
      if (s.sharedFromAssetId) {
        allSlotOrAttemptReferencedIds.add(s.sharedFromAssetId);
        if (!expiredDeletedTaskIds.has(s.taskId)) liveReferencedAssetIds.add(s.sharedFromAssetId);
      }
    }
    for (const a of attemptRefs) {
      if (a.refAssetId) {
        allSlotOrAttemptReferencedIds.add(a.refAssetId);
        if (!expiredDeletedTaskIds.has(a.taskId)) liveReferencedAssetIds.add(a.refAssetId);
      }
    }

    const softDeletedToDelete: Array<typeof mediaAssets.$inferSelect> = [];
    const staleUnselectedToDelete: Array<typeof mediaAssets.$inferSelect> = [];
    let protectedReleaseAssetsSkipped = 0;

    for (const asset of allAssets) {
      if (expiredDeletedTaskIds.has(asset.taskId)) {
        if (protectedReleaseAssetIds.has(asset.id) || liveReferencedAssetIds.has(asset.id)) {
          if (protectedReleaseAssetIds.has(asset.id)) protectedReleaseAssetsSkipped += 1;
          continue;
        }
        softDeletedToDelete.push(asset);
        continue;
      }

      if (asset.createdAt.getTime() <= unselectedCutoff.getTime()) {
        if (protectedReleaseAssetIds.has(asset.id)) continue;
        if (!allSlotOrAttemptReferencedIds.has(asset.id)) {
          staleUnselectedToDelete.push(asset);
        }
      }
    }

    const assetsToDelete = [...softDeletedToDelete, ...staleUnselectedToDelete];
    const deleteAssetIdSet = new Set(assetsToDelete.map((a) => a.id));

    const survivingStorageKeys = new Set<string>();
    for (const asset of allAssets) {
      if (!deleteAssetIdSet.has(asset.id)) {
        survivingStorageKeys.add(asset.storageKey);
      }
    }

    const deletedAssetIds = assetsToDelete.map((a) => a.id);
    const storageKeysToDeleteFromDb = new Set<string>();
    for (const asset of assetsToDelete) {
      if (
        !survivingStorageKeys.has(asset.storageKey) &&
        !protectedReleaseStorageKeys.has(asset.storageKey)
      ) {
        storageKeysToDeleteFromDb.add(asset.storageKey);
      }
    }

    if (!dryRun && deletedAssetIds.length > 0) {
      await db.transaction(async (tx) => {
        const expiredTaskIdList = [...expiredDeletedTaskIds];
        if (expiredTaskIdList.length > 0) {
          await tx
            .update(taskImageSlots)
            .set({ selectedAssetId: null })
            .where(
              sql`${taskImageSlots.taskId} IN (${sql.join(
                expiredTaskIdList.map((id) => sql`${id}`),
                sql`, `,
              )}) AND ${taskImageSlots.selectedAssetId} IN (${sql.join(
                deletedAssetIds.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            );
          await tx
            .update(taskImageSlots)
            .set({ sharedFromAssetId: null })
            .where(
              sql`${taskImageSlots.taskId} IN (${sql.join(
                expiredTaskIdList.map((id) => sql`${id}`),
                sql`, `,
              )}) AND ${taskImageSlots.sharedFromAssetId} IN (${sql.join(
                deletedAssetIds.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            );
          await tx
            .update(imageGenerationAttempts)
            .set({ refAssetId: null })
            .where(
              sql`${imageGenerationAttempts.taskId} IN (${sql.join(
                expiredTaskIdList.map((id) => sql`${id}`),
                sql`, `,
              )}) AND ${imageGenerationAttempts.refAssetId} IN (${sql.join(
                deletedAssetIds.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            );
        }

        await tx.delete(mediaAssets).where(inArray(mediaAssets.id, deletedAssetIds));
      });
    }

    const deletedStorageKeys: string[] = [];
    for (const key of storageKeysToDeleteFromDb) {
      if (!dryRun && storage) {
        await storage.deleteObject(key);
      }
      deletedStorageKeys.push(key);
    }

    let orphanStorageObjectsDeleted = 0;
    let recentOrphanObjectsSkipped = 0;
    if (storage) {
      const listedObjects = await storage.listObjects("tasks/");
      const alreadyScheduled = new Set(deletedStorageKeys);
      for (const obj of listedObjects) {
        if (alreadyScheduled.has(obj.storageKey)) continue;
        if (survivingStorageKeys.has(obj.storageKey)) continue;
        if (protectedReleaseStorageKeys.has(obj.storageKey)) continue;
        if (obj.lastModified.getTime() > orphanGraceCutoff.getTime()) {
          recentOrphanObjectsSkipped += 1;
          continue;
        }
        if (!dryRun) {
          await storage.deleteObject(obj.storageKey);
        }
        orphanStorageObjectsDeleted += 1;
        deletedStorageKeys.push(obj.storageKey);
      }
    }

    return {
      dryRun,
      scannedAt: now.toISOString(),
      softDeletedTaskAssetsDeleted: softDeletedToDelete.length,
      staleUnselectedAssetsDeleted: staleUnselectedToDelete.length,
      orphanStorageObjectsDeleted,
      protectedReleaseAssetsSkipped,
      recentOrphanObjectsSkipped,
      deletedAssetIds,
      deletedStorageKeys,
    };
  }
}
