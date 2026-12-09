import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  accounts,
  backupRuns,
  createDb,
  createDbPool,
  mediaAssets,
  releaseAssets,
  taskCopyVersions,
  taskImageSlots,
  taskReleases,
  tasks,
  users,
} from "@work-image/db";
import {
  OPS_BACKUP_MONITOR_QUEUE_NAME,
  OPS_BACKUP_QUEUE_NAME,
  OPS_STORAGE_GC_QUEUE_NAME,
  todayBeijingDate,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import PgBoss from "pg-boss";
import {
  InMemoryBackupArchiveStorage,
  InMemoryOpsAlertDispatcher,
  runPostgresBackup,
  runPostgresRestoreDrill,
} from "./backup.js";
import { registerOpsWorkers, scheduleOpsCronJobs } from "./queue.js";
import { InMemoryGcObjectStorage, runStorageGc } from "./storage-gc.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image";

async function waitFor(condition: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for pg-boss ops job`);
}

async function run(): Promise<void> {
  const pool = createDbPool(DATABASE_URL, 6);
  const db = createDb(pool);
  const suffix = Date.now().toString(36);
  const backupKey32B = randomBytes(32);

  const backupStorage = new InMemoryBackupArchiveStorage();
  const gcStorage = new InMemoryGcObjectStorage();
  const alerts = new InMemoryOpsAlertDispatcher();

  // Seed stale backup keys to verify retention pruning alongside real backup
  const todayBj = todayBeijingDate();
  await backupStorage.putBackupArchive(
    "backups/pg/2025-01-15/expired-old-daily.dump.enc",
    Buffer.from("stale-archive"),
  );
  await backupStorage.putBackupArchive(
    `backups/pg/${todayBj}/recent-keep.dump.enc`,
    Buffer.from("recent-archive"),
  );

  const boss = new PgBoss({ connectionString: DATABASE_URL, max: 5 });

  try {
    // Seed realistic business data + release-protected & GC-eligible assets
    const [user] = await db
      .insert(users)
      .values({
        username: `ops-worker-${suffix}`,
        passwordHash: "argon2id-test-hash",
      })
      .returning();
    assert.ok(user);

    const [account] = await db
      .insert(accounts)
      .values({
        ownerUserId: user.id,
        platform: "xhs",
        nickname: `测试账号-${suffix}`,
        platformAccountCode: `xhs_ops_${suffix}`,
      })
      .returning();
    assert.ok(account);

    const now = new Date();
    const fortyDaysAgo = new Date(now.getTime() - 40 * 24 * 60 * 60 * 1000);
    const twentyDaysAgo = new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000);
    const thirtyHoursAgo = new Date(now.getTime() - 30 * 60 * 60 * 1000);
    const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);

    // Task 1: Soft-deleted 40 days ago (has BOTH a release-protected asset AND a non-release asset)
    const [deletedTask] = await db
      .insert(tasks)
      .values({
        ownerUserId: user.id,
        platform: "xhs",
        accountId: account.id,
        workStatus: "completed",
        deletedAt: fortyDaysAgo,
      })
      .returning();
    assert.ok(deletedTask);

    const [deletedTaskCopyVer] = await db
      .insert(taskCopyVersions)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        versionNo: 1,
        versionKind: "released",
        isCurrent: true,
        title: "已定稿不可删标题",
        body: "已定稿不可删正文",
        hashtags: ["装修"],
        contentHash: "a".repeat(64),
      })
      .returning();
    assert.ok(deletedTaskCopyVer);

    const [release] = await db
      .insert(taskReleases)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        platform: "xhs",
        accountId: account.id,
        releaseNo: 1,
        copyVersionId: deletedTaskCopyVer.id,
        contentHash: "a".repeat(64),
        titleSnapshot: "已定稿不可删标题",
        bodySnapshot: "已定稿不可删正文",
        hashtagsSnapshot: ["装修"],
        quoteVersion: 1,
        hasPrice: false,
        releaseStatus: "published",
        approvedDateBj: todayBj,
      })
      .returning();
    assert.ok(release);

    const protectedKey = `tasks/${user.id}/${deletedTask.id}/before/protected-${suffix}.png`;
    const [protectedAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        storageKey: protectedKey,
        sha256: "b".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 2048,
        assetKind: "before",
        createdAt: fortyDaysAgo,
      })
      .returning();
    assert.ok(protectedAsset);
    gcStorage.put(protectedKey, 2048, fortyDaysAgo);

    await db.insert(releaseAssets).values({
      releaseId: release.id,
      taskId: deletedTask.id,
      ownerUserId: user.id,
      assetId: protectedAsset.id,
      sortOrder: 0,
      isCover: true,
    });

    const deletableSoftKey = `tasks/${user.id}/${deletedTask.id}/after/soft-del-${suffix}.png`;
    const [deletableSoftAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        storageKey: deletableSoftKey,
        sha256: "c".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 1024,
        assetKind: "after",
        createdAt: fortyDaysAgo,
      })
      .returning();
    assert.ok(deletableSoftAsset);
    gcStorage.put(deletableSoftKey, 1024, fortyDaysAgo);

    // Task 2: Live task with 1 selected asset + 1 stale (>14d) unselected candidate asset
    const [liveTask] = await db
      .insert(tasks)
      .values({
        ownerUserId: user.id,
        platform: "xhs",
        accountId: account.id,
        workStatus: "editing",
      })
      .returning();
    assert.ok(liveTask);

    const [slot] = await db
      .insert(taskImageSlots)
      .values({
        taskId: liveTask.id,
        ownerUserId: user.id,
        slotType: "before",
        sortOrder: 0,
      })
      .returning();
    assert.ok(slot);

    const selectedKey = `tasks/${user.id}/${liveTask.id}/before/selected-${suffix}.png`;
    const [selectedAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: liveTask.id,
        ownerUserId: user.id,
        slotId: slot.id,
        storageKey: selectedKey,
        sha256: "d".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 3072,
        assetKind: "before",
        createdAt: twentyDaysAgo,
      })
      .returning();
    assert.ok(selectedAsset);
    gcStorage.put(selectedKey, 3072, twentyDaysAgo);

    await db
      .update(taskImageSlots)
      .set({ selectedAssetId: selectedAsset.id })
      .where(eq(taskImageSlots.id, slot.id));

    const staleUnselectedKey = `tasks/${user.id}/${liveTask.id}/before/stale-candidate-${suffix}.png`;
    const [staleUnselectedAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: liveTask.id,
        ownerUserId: user.id,
        slotId: slot.id,
        storageKey: staleUnselectedKey,
        sha256: "e".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 1536,
        assetKind: "before",
        createdAt: twentyDaysAgo,
      })
      .returning();
    assert.ok(staleUnselectedAsset);
    gcStorage.put(staleUnselectedKey, 1536, twentyDaysAgo);

    // Storage-only orphan files (not in media_assets): one >24h (should delete), one <24h (must skip)
    const oldOrphanKey = `tasks/${user.id}/rollback/old-orphan-${suffix}.png`;
    const freshOrphanKey = `tasks/${user.id}/uploading/fresh-orphan-${suffix}.png`;
    gcStorage.put(oldOrphanKey, 512, thirtyHoursAgo);
    gcStorage.put(freshOrphanKey, 512, twoHoursAgo);

    // 1. Start real pg-boss, register ops workers & Beijing-timezone schedules, trigger real encrypted pg_dump backup
    await boss.start();
    await registerOpsWorkers(boss, {
      db,
      databaseUrl: DATABASE_URL,
      backupStorage,
      gcStorage,
      backupEncryptionKey32B: backupKey32B,
      alertDispatcher: alerts,
    });
    await scheduleOpsCronJobs(boss);

    // Clear any pre-existing backup_runs for deterministic check
    await db.delete(backupRuns);

    await boss.send(OPS_BACKUP_QUEUE_NAME, {});
    await waitFor(async () => {
      const rows = await db.select().from(backupRuns);
      return rows.some((r) => r.status === "succeeded" && r.verifiedOk);
    }, 30_000);

    const [verifiedBackup] = await db.select().from(backupRuns);
    assert.ok(verifiedBackup);
    assert.equal(verifiedBackup.status, "succeeded");
    assert.equal(verifiedBackup.verifiedOk, true);
    assert.ok((verifiedBackup.sizeBytes ?? 0) > 0);
    assert.ok(verifiedBackup.storageKey?.startsWith(`backups/pg/${todayBj}/`));
    assert.ok(verifiedBackup.storageKey?.endsWith(".dump.enc"));
    // Verify retention pruned the 2025-01-15 stale key while retaining today's keys
    assert.equal(
      backupStorage.keys().includes("backups/pg/2025-01-15/expired-old-daily.dump.enc"),
      false,
    );
    assert.equal(backupStorage.keys().includes(verifiedBackup.storageKey!), true);
    console.log(
      "PASS [1/4]: Real pg-boss ops-pg-backup ran pg_dump --format=custom, verified pg_restore --list, encrypted archive, and pruned expired backup.",
    );

    // 2. Run REAL Restore Drill into isolated scratch database and verify row counts + composite FK attack rejection
    const drill = await runPostgresRestoreDrill({
      sourceDb: db,
      databaseUrl: DATABASE_URL,
      storage: backupStorage,
      storageKey: verifiedBackup.storageKey!,
      backupRunId: verifiedBackup.id,
      backupEncryptionKey32B: backupKey32B,
    });
    assert.equal(drill.ok, true, `Restore drill failed: ${JSON.stringify(drill)}`);
    assert.ok(drill.tocEntriesCount > 10);
    assert.ok(drill.foreignKeyConstraintCount > 20);
    assert.equal(drill.crossOwnerFkAttackBlocked, true);
    assert.equal(
      drill.tableChecks.every((t) => t.matched),
      true,
    );
    console.log(
      `PASS [2/4]: Real automated restore drill restored into ${drill.restoredDatabase}, matched all ${drill.tableChecks.length} core tables (${drill.foreignKeyConstraintCount} FKs), blocked composite FK forgery, and dropped scratch DB.`,
    );

    // 3. Failure & 04:00 missed-run alerting
    const failResult = await runPostgresBackup({
      db,
      databaseUrl: DATABASE_URL,
      storage: backupStorage,
      pgTools: {
        dumpCustomArchive: async () => Buffer.alloc(0), // Triggers 0-byte integrity failure
        verifyArchiveList: async () => ({ tocEntriesCount: 0 }),
        restoreCustomArchive: async () => undefined,
      },
      alertDispatcher: alerts,
    });
    assert.equal(failResult.run.status, "failed");
    assert.equal(failResult.run.verifiedOk, false);
    assert.ok(alerts.events.some((e) => e.reason === "BACKUP_FAILED"));

    // Simulate missed daily backup at 04:00 BJ monitor
    await db.delete(backupRuns);
    const alertCountBefore = alerts.events.length;
    await boss.send(OPS_BACKUP_MONITOR_QUEUE_NAME, {});
    await waitFor(async () => alerts.events.length > alertCountBefore, 15_000);
    assert.equal(alerts.events[alerts.events.length - 1]?.reason, "BACKUP_MISSED_TODAY");
    console.log(
      "PASS [3/4]: Backup failure alert (BACKUP_FAILED) and 04:00 missed-run monitor alert (BACKUP_MISSED_TODAY) verified.",
    );

    // 4. Object Storage GC: dryRun leaves everything untouched; real run enforces all 3 rules & protects release_assets
    const dryReport = await runStorageGc({
      db,
      storage: gcStorage,
      dryRun: true,
      now,
    });
    assert.equal(dryReport.dryRun, true);
    assert.equal(dryReport.softDeletedTaskAssetsDeleted, 1);
    assert.equal(dryReport.staleUnselectedAssetsDeleted, 1);
    assert.equal(dryReport.orphanStorageObjectsDeleted, 1);
    assert.equal(dryReport.protectedReleaseAssetsSkipped, 1);
    assert.equal(dryReport.recentOrphanObjectsSkipped, 1);
    // Dry run must NOT delete anything
    assert.equal(gcStorage.has(deletableSoftKey), true);
    assert.equal(gcStorage.has(staleUnselectedKey), true);
    assert.equal(gcStorage.has(oldOrphanKey), true);

    await boss.send(OPS_STORAGE_GC_QUEUE_NAME, { dryRun: false });
    await waitFor(async () => !gcStorage.has(oldOrphanKey), 15_000);

    // Verify exact post-GC invariants:
    // - Release-protected asset on 40-day soft-deleted task MUST still exist in DB & storage
    const [protectedStillThere] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, protectedAsset.id));
    assert.ok(protectedStillThere, "Release-referenced asset must NEVER be deleted by GC");
    assert.equal(gcStorage.has(protectedKey), true);

    // - Selected live asset & <24h fresh upload orphan MUST still exist
    assert.equal(gcStorage.has(selectedKey), true);
    assert.equal(gcStorage.has(freshOrphanKey), true);

    // - >30d non-release soft-deleted asset, >14d unselected candidate, and >24h orphan MUST be gone
    const [softGone] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, deletableSoftAsset.id));
    assert.equal(softGone, undefined);
    assert.equal(gcStorage.has(deletableSoftKey), false);

    const [staleGone] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, staleUnselectedAsset.id));
    assert.equal(staleGone, undefined);
    assert.equal(gcStorage.has(staleUnselectedKey), false);
    assert.equal(gcStorage.has(oldOrphanKey), false);

    console.log(
      "PASS [4/4]: Object Storage GC protected release_assets & <24h uploads while cleaning >30d soft-deleted, >14d unselected, and >24h orphan files.",
    );
    console.log("ALL 4 PG 16 + PG-BOSS OPS BACKUP, RESTORE DRILL & STORAGE GC CHECKS PASSED.");
  } finally {
    await boss.stop({ graceful: true, timeout: 5_000 }).catch(() => undefined);
    await pool.end();
  }
}

run().catch((err) => {
  console.error("PG 16 OPS WORKER INTEGRATION TEST FAILED:", err);
  process.exit(1);
});
