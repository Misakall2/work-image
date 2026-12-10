import assert from "node:assert/strict";
import {
  accounts,
  backupRuns,
  createDb,
  createDbPool,
  mediaAssets,
  releaseAssets,
  taskCopyVersions,
  taskReleases,
  tasks,
  users,
} from "@work-image/db";
import {
  BackupHealthStatusResponseSchema,
  TriggerBackupResponseSchema,
  TriggerStorageGcResponseSchema,
  todayBeijingDate,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import { hashPassword } from "../auth/password.js";
import type { ApiGcStorageEntry, ApiOpsGcStorage } from "./service.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image";

function extractCookie(setCookieHeader: string | string[] | undefined): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const sessionCookie = list.find((item) => item.startsWith("wi_session="));
  assert.ok(sessionCookie, "Expected wi_session cookie");
  return sessionCookie.split(";")[0]!;
}

class MemoryApiGcStorage implements ApiOpsGcStorage {
  private readonly objs = new Map<string, { sizeBytes: number; lastModified: Date }>();

  put(storageKey: string, sizeBytes: number, lastModified: Date): void {
    this.objs.set(storageKey, { sizeBytes, lastModified });
  }

  has(storageKey: string): boolean {
    return this.objs.has(storageKey);
  }

  async listObjects(prefix: string): Promise<ApiGcStorageEntry[]> {
    const out: ApiGcStorageEntry[] = [];
    for (const [storageKey, meta] of this.objs.entries()) {
      if (storageKey.startsWith(prefix)) {
        out.push({ storageKey, sizeBytes: meta.sizeBytes, lastModified: meta.lastModified });
      }
    }
    return out;
  }

  async deleteObject(storageKey: string): Promise<void> {
    this.objs.delete(storageKey);
  }
}

async function run(): Promise<void> {
  const pool = createDbPool(DATABASE_URL, 6);
  const db = createDb(pool);
  const suffix = Date.now().toString(36);
  // Fixed instant at 05:30 Asia/Shanghai (past 04:00 missed-backup cutoff)
  const fixedNow = new Date("2026-12-08T21:30:00.000Z"); // 2026-12-09 05:30:00 Asia/Shanghai
  const todayBj = todayBeijingDate(fixedNow);

  const gcStorage = new MemoryApiGcStorage();

  const app = buildApp({
    logLevel: "silent",
    db,
    authConfig: {
      cookieName: "wi_session",
      cookieSecure: false,
      absoluteTtlDays: 30,
      idleTtlDays: 7,
      csrfHmacKey: Buffer.from("ops-integration-csrf-key-32bytes!", "utf8"),
    },
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 1 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 1 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 1 }),
    },
    now: () => fixedNow,
    opsOptions: {
      gcStorage,
      now: () => fixedNow,
      backupExecutor: {
        async runBackup({ db: runDb, target, now }) {
          const dt = todayBeijingDate(now);
          const storageKey = `backups/pg/${dt}/manual-verified-${suffix}.dump.enc`;
          const [row] = await runDb
            .insert(backupRuns)
            .values({
              backupDateBj: dt,
              target,
              status: "succeeded",
              storageKey,
              sizeBytes: 8192,
              verifiedOk: true,
              errorSummary: null,
              startedAt: now,
              finishedAt: now,
            })
            .returning();
          return {
            run: {
              id: row!.id,
              backupDateBj: row!.backupDateBj,
              target: row!.target as "postgres" | "s3_sync",
              status: row!.status as "succeeded",
              storageKey: row!.storageKey ?? null,
              sizeBytes: row!.sizeBytes ?? null,
              verifiedOk: row!.verifiedOk,
              errorSummary: row!.errorSummary ?? null,
              startedAt: row!.startedAt.toISOString(),
              finishedAt: row!.finishedAt ? row!.finishedAt.toISOString() : null,
            },
            prunedBackupKeys: [],
          };
        },
      },
    },
  });

  try {
    await app.ready();

    // Seed operator user
    const username = `ops-api-${suffix}`;
    const password = "OpsTestPassword!123";
    const passwordHash = await hashPassword(password);
    const [user] = await db
      .insert(users)
      .values({ username, passwordHash })
      .returning();
    assert.ok(user);

    // 1. Auth & CSRF enforcement
    const unauthStatus = await app.inject({ method: "GET", url: "/api/ops/backups/status" });
    assert.equal(unauthStatus.statusCode, 401);

    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username, password, deviceName: "PC-ops-test" },
    });
    assert.equal(loginRes.statusCode, 200);
    const cookie = extractCookie(loginRes.headers["set-cookie"]);
    const csrfToken = (loginRes.json() as { csrfToken: string }).csrfToken;

    const noCsrfBackup = await app.inject({
      method: "POST",
      url: "/api/ops/backups/run",
      headers: { origin: "http://localhost:3000", cookie },
      payload: { target: "postgres" },
    });
    assert.equal(noCsrfBackup.statusCode, 403);
    console.log("PASS [1/5]: /api/ops/* enforces 401 auth & 403 CSRF.");

    // 2. Missing backup after 04:00 BJ triggers red banner; failed backup triggers BACKUP_FAILED
    await db.delete(backupRuns);
    const missedRes = await app.inject({
      method: "GET",
      url: "/api/ops/backups/status",
      headers: { cookie },
    });
    assert.equal(missedRes.statusCode, 200);
    const missedBody = BackupHealthStatusResponseSchema.parse(missedRes.json());
    assert.equal(missedBody.todayDateBj, todayBj);
    assert.equal(missedBody.hasVerifiedTodayBackup, false);
    assert.equal(missedBody.needsAlertBanner, true);
    assert.equal(missedBody.alertReason, "BACKUP_MISSED_TODAY");

    await db.insert(backupRuns).values({
      backupDateBj: todayBj,
      target: "postgres",
      status: "failed",
      verifiedOk: false,
      errorSummary: "disk full simulation",
      startedAt: new Date(fixedNow.getTime() - 30 * 60 * 1000),
      finishedAt: new Date(fixedNow.getTime() - 29 * 60 * 1000),
    });

    const failedRes = await app.inject({
      method: "GET",
      url: "/api/ops/backups/status",
      headers: { cookie },
    });
    assert.equal(failedRes.statusCode, 200);
    const failedBody = BackupHealthStatusResponseSchema.parse(failedRes.json());
    assert.equal(failedBody.needsAlertBanner, true);
    assert.equal(failedBody.alertReason, "BACKUP_FAILED");
    console.log(
      "PASS [2/5]: Missed backup after 04:00 BJ & failed backup both activate red alert banner.",
    );

    // 3. Verified backup run clears the red alert banner automatically
    const runRes = await app.inject({
      method: "POST",
      url: "/api/ops/backups/run",
      headers: { origin: "http://localhost:3000", cookie, "x-csrf-token": csrfToken },
      payload: { target: "postgres" },
    });
    assert.equal(runRes.statusCode, 200);
    const runBody = TriggerBackupResponseSchema.parse(runRes.json());
    assert.equal(runBody.run.status, "succeeded");
    assert.equal(runBody.run.verifiedOk, true);

    const healthyRes = await app.inject({
      method: "GET",
      url: "/api/ops/backups/status",
      headers: { cookie },
    });
    assert.equal(healthyRes.statusCode, 200);
    const healthyBody = BackupHealthStatusResponseSchema.parse(healthyRes.json());
    assert.equal(healthyBody.hasVerifiedTodayBackup, true);
    assert.equal(healthyBody.needsAlertBanner, false);
    assert.equal(healthyBody.alertReason, null);
    console.log("PASS [3/5]: Verified succeeded backup automatically cleared homepage red alert banner.");

    // 4 & 5. Storage GC via API: dryRun vs execute protecting release_assets & <24h uploads
    const [account] = await db
      .insert(accounts)
      .values({
        ownerUserId: user.id,
        platform: "xhs",
        nickname: `GC账号-${suffix}`,
        platformAccountCode: `xhs_gc_${suffix}`,
      })
      .returning();
    assert.ok(account);

    const fortyDaysAgo = new Date(fixedNow.getTime() - 40 * 24 * 60 * 60 * 1000);
    const twentyDaysAgo = new Date(fixedNow.getTime() - 20 * 24 * 60 * 60 * 1000);
    const thirtyHoursAgo = new Date(fixedNow.getTime() - 30 * 60 * 60 * 1000);
    const twoHoursAgo = new Date(fixedNow.getTime() - 2 * 60 * 60 * 1000);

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

    const [copyVer] = await db
      .insert(taskCopyVersions)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        versionNo: 1,
        versionKind: "released",
        isCurrent: true,
        title: "归档发布标题",
        body: "归档发布正文",
        hashtags: ["装修"],
        contentHash: "1".repeat(64),
      })
      .returning();
    assert.ok(copyVer);

    const [rel] = await db
      .insert(taskReleases)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        platform: "xhs",
        accountId: account.id,
        releaseNo: 1,
        copyVersionId: copyVer.id,
        contentHash: "1".repeat(64),
        titleSnapshot: "归档发布标题",
        bodySnapshot: "归档发布正文",
        hashtagsSnapshot: ["装修"],
        quoteVersion: 1,
        hasPrice: false,
        releaseStatus: "published",
        approvedDateBj: todayBj,
      })
      .returning();
    assert.ok(rel);

    const protectedKey = `tasks/${user.id}/${deletedTask.id}/before/api-protected-${suffix}.png`;
    const [protectedAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        storageKey: protectedKey,
        sha256: "2".repeat(64),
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
      releaseId: rel.id,
      taskId: deletedTask.id,
      ownerUserId: user.id,
      assetId: protectedAsset.id,
      sortOrder: 0,
      isCover: true,
    });

    const softDelKey = `tasks/${user.id}/${deletedTask.id}/after/api-softdel-${suffix}.png`;
    const [softDelAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: deletedTask.id,
        ownerUserId: user.id,
        storageKey: softDelKey,
        sha256: "3".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 1024,
        assetKind: "after",
        createdAt: fortyDaysAgo,
      })
      .returning();
    assert.ok(softDelAsset);
    gcStorage.put(softDelKey, 1024, fortyDaysAgo);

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

    const staleCandKey = `tasks/${user.id}/${liveTask.id}/before/api-stale-${suffix}.png`;
    const [staleCandAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: liveTask.id,
        ownerUserId: user.id,
        storageKey: staleCandKey,
        sha256: "4".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 1024,
        assetKind: "before",
        createdAt: twentyDaysAgo,
      })
      .returning();
    assert.ok(staleCandAsset);
    gcStorage.put(staleCandKey, 1024, twentyDaysAgo);

    const oldOrphanKey = `tasks/${user.id}/orphan/old-${suffix}.png`;
    const freshOrphanKey = `tasks/${user.id}/orphan/fresh-${suffix}.png`;
    gcStorage.put(oldOrphanKey, 512, thirtyHoursAgo);
    gcStorage.put(freshOrphanKey, 512, twoHoursAgo);

    // Dry run
    const dryRes = await app.inject({
      method: "POST",
      url: "/api/ops/storage-gc/run",
      headers: { origin: "http://localhost:3000", cookie, "x-csrf-token": csrfToken },
      payload: { dryRun: true },
    });
    assert.equal(dryRes.statusCode, 200);
    const dryBody = TriggerStorageGcResponseSchema.parse(dryRes.json());
    assert.equal(dryBody.report.dryRun, true);
    assert.ok(dryBody.report.softDeletedTaskAssetsDeleted >= 1);
    assert.ok(dryBody.report.staleUnselectedAssetsDeleted >= 1);
    assert.equal(dryBody.report.orphanStorageObjectsDeleted, 1);
    assert.ok(dryBody.report.protectedReleaseAssetsSkipped >= 1);
    assert.equal(dryBody.report.recentOrphanObjectsSkipped, 1);
    assert.equal(gcStorage.has(softDelKey), true);
    assert.equal(gcStorage.has(oldOrphanKey), true);
    console.log("PASS [4/5]: POST /api/ops/storage-gc/run dryRun accurately classified GC targets with zero mutations.");

    // Real GC execute
    const execRes = await app.inject({
      method: "POST",
      url: "/api/ops/storage-gc/run",
      headers: { origin: "http://localhost:3000", cookie, "x-csrf-token": csrfToken },
      payload: { dryRun: false },
    });
    assert.equal(execRes.statusCode, 200);
    const execBody = TriggerStorageGcResponseSchema.parse(execRes.json());
    assert.equal(execBody.report.dryRun, false);
    assert.equal(execBody.report.orphanStorageObjectsDeleted, 1);
    assert.equal(execBody.report.recentOrphanObjectsSkipped, 1);

    // Verify invariants
    const [protectedRow] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, protectedAsset.id));
    assert.ok(protectedRow, "Release-referenced asset must survive GC");
    assert.equal(gcStorage.has(protectedKey), true);
    assert.equal(gcStorage.has(freshOrphanKey), true);
    assert.equal(gcStorage.has(softDelKey), false);
    assert.equal(gcStorage.has(staleCandKey), false);
    assert.equal(gcStorage.has(oldOrphanKey), false);
    console.log(
      "PASS [5/5]: POST /api/ops/storage-gc/run execute cleaned all 3 expired categories while protecting release_assets & <24h uploads.",
    );
    console.log("ALL 5 PG 16 OPS BACKUP STATUS & STORAGE GC API CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

run().catch((err) => {
  console.error("PG 16 OPS API INTEGRATION TEST FAILED:", err);
  process.exit(1);
});
