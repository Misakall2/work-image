import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import {
  type AppDatabase,
  imageGenerationAttempts,
  mediaAssets,
  releaseAssets,
  taskImageSlots,
  tasks,
} from "@work-image/db";
import { STORAGE_GC_POLICY, type StorageGcReport } from "@work-image/shared";
import { inArray, isNotNull, lte, sql } from "drizzle-orm";

export interface GcStorageObjectEntry {
  storageKey: string;
  sizeBytes: number;
  lastModified: Date;
}

export interface GcObjectStorage {
  listObjects(prefix: string): Promise<GcStorageObjectEntry[]>;
  deleteObject(storageKey: string): Promise<void>;
}

export class S3GcObjectStorage implements GcObjectStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: {
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
    forcePathStyle?: boolean;
  }) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: config.forcePathStyle ?? true,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async listObjects(prefix: string): Promise<GcStorageObjectEntry[]> {
    const items: GcStorageObjectEntry[] = [];
    let continuationToken: string | undefined;

    do {
      const res = await this.client.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          ContinuationToken: continuationToken,
        }),
      );
      for (const obj of res.Contents ?? []) {
        if (!obj.Key) continue;
        items.push({
          storageKey: obj.Key,
          sizeBytes: obj.Size ?? 0,
          lastModified: obj.LastModified ?? new Date(0),
        });
      }
      continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
    } while (continuationToken);

    return items;
  }

  async deleteObject(storageKey: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: storageKey,
      }),
    );
  }

  destroy(): void {
    this.client.destroy();
  }
}

export class InMemoryGcObjectStorage implements GcObjectStorage {
  private readonly objects = new Map<string, { sizeBytes: number; lastModified: Date }>();

  put(storageKey: string, sizeBytes: number, lastModified: Date = new Date()): void {
    this.objects.set(storageKey, { sizeBytes, lastModified });
  }

  has(storageKey: string): boolean {
    return this.objects.has(storageKey);
  }

  async listObjects(prefix: string): Promise<GcStorageObjectEntry[]> {
    const out: GcStorageObjectEntry[] = [];
    for (const [storageKey, meta] of this.objects.entries()) {
      if (storageKey.startsWith(prefix)) {
        out.push({
          storageKey,
          sizeBytes: meta.sizeBytes,
          lastModified: meta.lastModified,
        });
      }
    }
    return out;
  }

  async deleteObject(storageKey: string): Promise<void> {
    this.objects.delete(storageKey);
  }
}

export interface RunStorageGcParams {
  db: AppDatabase;
  storage?: GcObjectStorage;
  dryRun?: boolean;
  now?: Date;
  storagePrefix?: string;
}

/**
 * Object Storage & Media Asset Garbage Collection (Tech Spec §4.3):
 *
 * Hard Protection:
 * - ANY `media_assets` row (or `storage_key`) referenced by `release_assets` is NEVER deleted
 *   at either the DB layer (`ON DELETE RESTRICT`) or the object storage layer.
 *
 * Three GC Scopes:
 * 1. Soft-deleted tasks older than 30 days: clean up their non-release `media_assets` and storage objects.
 * 2. Unselected & unreferenced candidate `media_assets` older than 14 days (not in `release_assets`,
 *    not `selected_asset_id` / `shared_from_asset_id` on `task_image_slots`, not `ref_asset_id` on `image_generation_attempts`).
 * 3. Orphan storage objects under `tasks/` with NO matching row in `media_assets` AND `lastModified` older than 24 hours
 *    (24h grace window prevents deleting in-flight uploads).
 */
export async function runStorageGc(params: RunStorageGcParams): Promise<StorageGcReport> {
  const now = params.now ?? new Date();
  const dryRun = params.dryRun ?? false;
  const storagePrefix = params.storagePrefix ?? "tasks/";

  const softDeleteCutoff = new Date(
    now.getTime() - STORAGE_GC_POLICY.softDeletedTaskRetentionDays * 24 * 60 * 60 * 1000,
  );
  const unselectedCutoff = new Date(
    now.getTime() - STORAGE_GC_POLICY.unselectedCandidateRetentionDays * 24 * 60 * 60 * 1000,
  );
  const orphanGraceCutoff = new Date(
    now.getTime() - STORAGE_GC_POLICY.orphanObjectGraceHours * 60 * 60 * 1000,
  );

  // 1. Collect all release-protected asset IDs & storage keys
  const releaseAssetRows = await params.db
    .select({
      assetId: releaseAssets.assetId,
    })
    .from(releaseAssets);
  const protectedReleaseAssetIds = new Set<string>(releaseAssetRows.map((r) => r.assetId));

  // Fetch all media assets so we can compute exact reference sets & shared storage_key protection
  const allAssets = await params.db.select().from(mediaAssets);
  const protectedReleaseStorageKeys = new Set<string>();
  for (const asset of allAssets) {
    if (protectedReleaseAssetIds.has(asset.id)) {
      protectedReleaseStorageKeys.add(asset.storageKey);
    }
  }

  // 2. Collect soft-deleted tasks past 30-day retention
  const expiredDeletedTasks = await params.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(sql`${tasks.deletedAt} IS NOT NULL AND ${tasks.deletedAt} <= ${softDeleteCutoff}`);
  const expiredDeletedTaskIds = new Set<string>(expiredDeletedTasks.map((t) => t.id));

  // 3. Collect all slot & attempt references to media_assets
  const slotRefs = await params.db
    .select({
      taskId: taskImageSlots.taskId,
      selectedAssetId: taskImageSlots.selectedAssetId,
      sharedFromAssetId: taskImageSlots.sharedFromAssetId,
    })
    .from(taskImageSlots);

  const attemptRefs = await params.db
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
      if (!expiredDeletedTaskIds.has(s.taskId)) {
        liveReferencedAssetIds.add(s.selectedAssetId);
      }
    }
    if (s.sharedFromAssetId) {
      allSlotOrAttemptReferencedIds.add(s.sharedFromAssetId);
      if (!expiredDeletedTaskIds.has(s.taskId)) {
        liveReferencedAssetIds.add(s.sharedFromAssetId);
      }
    }
  }
  for (const a of attemptRefs) {
    if (a.refAssetId) {
      allSlotOrAttemptReferencedIds.add(a.refAssetId);
      if (!expiredDeletedTaskIds.has(a.taskId)) {
        liveReferencedAssetIds.add(a.refAssetId);
      }
    }
  }

  // Classify DB media_assets candidates
  const softDeletedToDelete: Array<typeof mediaAssets.$inferSelect> = [];
  const staleUnselectedToDelete: Array<typeof mediaAssets.$inferSelect> = [];
  let protectedReleaseAssetsSkipped = 0;

  for (const asset of allAssets) {
    if (expiredDeletedTaskIds.has(asset.taskId)) {
      if (protectedReleaseAssetIds.has(asset.id) || liveReferencedAssetIds.has(asset.id)) {
        if (protectedReleaseAssetIds.has(asset.id)) {
          protectedReleaseAssetsSkipped += 1;
        }
        continue;
      }
      softDeletedToDelete.push(asset);
      continue;
    }

    // Rule 2: > 14d unselected & completely unreferenced candidate images
    if (asset.createdAt.getTime() <= unselectedCutoff.getTime()) {
      if (protectedReleaseAssetIds.has(asset.id)) {
        continue;
      }
      if (!allSlotOrAttemptReferencedIds.has(asset.id)) {
        staleUnselectedToDelete.push(asset);
      }
    }
  }

  const assetsToDelete = [...softDeletedToDelete, ...staleUnselectedToDelete];
  const deleteAssetIdSet = new Set(assetsToDelete.map((a) => a.id));

  // Determine which storage keys will still be referenced by surviving media_assets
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

  // Execute DB deletion inside a single transaction (unless dryRun)
  if (!dryRun && deletedAssetIds.length > 0) {
    await params.db.transaction(async (tx) => {
      // Null out dangling pointers ONLY on expired soft-deleted tasks before deleting their media_assets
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

      // Delete media_assets rows (protected by DB ON DELETE RESTRICT on release_assets as second defense)
      await tx.delete(mediaAssets).where(inArray(mediaAssets.id, deletedAssetIds));
    });
  }

  // Delete storage objects corresponding to removed DB assets
  const deletedStorageKeys: string[] = [];
  for (const key of storageKeysToDeleteFromDb) {
    if (!dryRun && params.storage) {
      await params.storage.deleteObject(key);
    }
    deletedStorageKeys.push(key);
  }

  // Rule 3: Scan object storage for orphan files (> 24h old and not referenced by any surviving media_assets)
  let orphanStorageObjectsDeleted = 0;
  let recentOrphanObjectsSkipped = 0;

  if (params.storage) {
    const listedObjects = await params.storage.listObjects(storagePrefix);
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
        await params.storage.deleteObject(obj.storageKey);
      }
      orphanStorageObjectsDeleted += 1;
      deletedStorageKeys.push(obj.storageKey);
    }
  }

  void lte;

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
