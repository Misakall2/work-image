import assert from "node:assert/strict";
import {
  accounts,
  createDb,
  createDbPool,
  patrolAccountResults,
  patrolRuns,
  postMetricSnapshots,
  postUserReadStates,
  referencePostRevisions,
  referencePosts,
  resetDatabaseSchema,
  runMigrations,
  users,
} from "@work-image/db";
import { and, eq } from "drizzle-orm";
import PgBoss from "pg-boss";
import { type MockAccountScenario, MockPatrolSourceAdapter } from "./adapter.js";
import {
  enqueuePatrolAccountJob,
  ensurePatrolAccountQueue,
  registerPatrolAccountWorker,
} from "./queue.js";

function waitForCount(getCount: () => number, expected: number, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      if (getCount() >= expected) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for ${expected} patrol jobs (got ${getCount()})`));
      }
    }, 50);
  });
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for worker patrol integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 8);
  const db = createDb(pool);
  const boss = new PgBoss({ connectionString: databaseUrl });
  await boss.start();

  const fixedNow = new Date("2026-12-08T01:00:00.000Z"); // 2026-12-08 09:00 Beijing time

  try {
    const [operator] = await db
      .insert(users)
      .values({ username: "patrol_worker_ops", passwordHash: "hash_placeholder" })
      .returning();
    assert.ok(operator);

    // Build 50 company accounts with realistic mixed scenarios:
    //  1..39: normal valid posts (measured likes/comments, full body)
    // 40..42: verified empty list (isEmptyVerified=true -> VALID!)
    // 43..44: valid posts with MISSING body (body.status="null_unknown" -> still VALID, body_fetch_status="missing")
    //     45: partial_pages -> PARTIAL
    //     46: missing publishedAt -> PARTIAL
    //     47: both likes & comments null_unknown -> PARTIAL
    // 48..49: upstream failure -> FAILED (48 will be retried to VALID later!)
    //     50: no profileUrl -> PENDING_PROFILE
    const scenarios: Record<string, MockAccountScenario> = {};
    const accountRowsToInsert = [];

    for (let i = 1; i <= 50; i += 1) {
      const code = String(i).padStart(6, "0");
      const hasProfile = i !== 50;
      accountRowsToInsert.push({
        ownerUserId: operator.id,
        platform: "xhs" as const,
        platformAccountCode: code,
        nickname: `公司装修号_${i}`,
        profileUrl: hasProfile ? `https://www.xiaohongshu.com/user/profile/${code}` : null,
        profileBindStatus: hasProfile ? "bound" : "pending_profile",
        isMyPostingAccount: i <= 15,
      });

      if (i >= 40 && i <= 42) {
        scenarios[code] = { kind: "empty_verified" };
      } else if (i === 43 || i === 44) {
        scenarios[code] = {
          kind: "valid",
          posts: [
            {
              platformPostId: `post_${code}_nobody`,
              url: `https://www.xiaohongshu.com/explore/post_${code}_nobody`,
              title: { status: "ok", value: `缺正文候选_${code}` },
              body: { status: "null_unknown" },
              publishedAt: { status: "ok", value: "2026-12-07T15:50:00.000Z" }, // 2026-12-07 23:50 BJ -> Day 2 on 2026-12-08!
              observedAt: fixedNow.toISOString(),
              likesCount: { status: "ok", value: 0 }, // measured 0 MUST be stored as 0, not null
              commentsCount: { status: "null_unknown" }, // unknown MUST be stored as null, not 0
            },
          ],
        };
      } else if (i === 45) {
        scenarios[code] = {
          kind: "partial_pages",
          nextCursor: "page_2",
          posts: [
            {
              platformPostId: `post_${code}_p1`,
              url: `https://www.xiaohongshu.com/explore/post_${code}_p1`,
              title: { status: "ok", value: "第一页作品" },
              body: { status: "ok", value: "第一页正文" },
              publishedAt: { status: "ok", value: "2026-12-07T02:00:00.000Z" },
              observedAt: fixedNow.toISOString(),
              likesCount: { status: "ok", value: 10 },
              commentsCount: { status: "ok", value: 1 },
            },
          ],
        };
      } else if (i === 46) {
        scenarios[code] = {
          kind: "valid",
          posts: [
            {
              platformPostId: `post_${code}_nodate`,
              url: `https://www.xiaohongshu.com/explore/post_${code}_nodate`,
              title: { status: "ok", value: "缺发布时间作品" },
              body: { status: "ok", value: "正文存在但缺发布时间" },
              publishedAt: { status: "null_unknown" },
              observedAt: fixedNow.toISOString(),
              likesCount: { status: "ok", value: 15 },
              commentsCount: { status: "ok", value: 2 },
            },
          ],
        };
      } else if (i === 47) {
        scenarios[code] = {
          kind: "valid",
          posts: [
            {
              platformPostId: `post_${code}_nometrics`,
              url: `https://www.xiaohongshu.com/explore/post_${code}_nometrics`,
              title: { status: "ok", value: "互动双缺作品" },
              body: { status: "ok", value: "正文存在但赞评双缺" },
              publishedAt: { status: "ok", value: "2026-12-07T02:00:00.000Z" },
              observedAt: fixedNow.toISOString(),
              likesCount: { status: "null_unknown" },
              commentsCount: { status: "null_unknown" },
            },
          ],
        };
      } else if (i === 48 || i === 49) {
        scenarios[code] = { kind: "failed", errorCode: "UPSTREAM_TIMEOUT" };
      }
    }

    const insertedAccounts = await db.insert(accounts).values(accountRowsToInsert).returning();
    assert.equal(insertedAccounts.length, 50);

    // Pre-seed a manual_filled reference post on Account #1 to verify patrol NEVER overwrites manual body!
    const acc1 = insertedAccounts.find((a) => a.platformAccountCode === "000001")!;
    const [manualPost] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: acc1.id,
        platformPostId: "mock_000001_1",
        sourceType: "patrol",
        title: "人工修订标题",
        body: "运营者已人工补录核实的完整参考正文，严禁被巡查覆盖！",
        bodyFetchStatus: "manual_filled",
        publishedDateBj: "2026-12-07",
      })
      .returning();
    assert.ok(manualPost);

    const adapter = new MockPatrolSourceAdapter({
      platform: "xhs",
      accountScenarios: scenarios,
      now: () => fixedNow,
    });

    let processedCount = 0;
    await ensurePatrolAccountQueue(boss);
    await registerPatrolAccountWorker(boss, db, adapter, {
      batchSize: 10,
      pollingIntervalSeconds: 0.5,
      nowFn: () => fixedNow,
      onProcessed: () => {
        processedCount += 1;
      },
    });

    // Create patrol run for all 50 accounts and enqueue all 50 via real pg-boss!
    const [run] = await db
      .insert(patrolRuns)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        mode: "scheduled_0900",
        adapterName: adapter.name,
        totalAccounts: 50,
        startedAt: fixedNow,
      })
      .returning();
    assert.ok(run);

    for (const acc of insertedAccounts) {
      await enqueuePatrolAccountJob(boss, {
        patrolRunId: run.id,
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: acc.id,
        fetchMode: "recent_14d",
        attemptNo: 1,
      });
    }

    await waitForCount(() => processedCount, 50);

    // Check 1: Exact 50-account coverage classification (44 valid, 3 partial, 2 failed, 1 pending_profile)
    const [runAfter] = await db.select().from(patrolRuns).where(eq(patrolRuns.id, run.id)).limit(1);
    assert.ok(runAfter);
    assert.equal(runAfter.totalAccounts, 50);
    assert.equal(runAfter.validCount, 44);
    assert.equal(runAfter.partialCount, 3);
    assert.equal(runAfter.failedCount, 2);
    assert.equal(runAfter.pendingProfileCount, 1);
    assert.ok(runAfter.firstCandidateAt);
    assert.ok(runAfter.finishedAt);
    console.log(
      "PASS [1/5]: Real pg-boss processed 50 accounts with exact 44 valid (incl. 3 empty_verified + 2 missing_body), 3 partial, 2 failed, 1 pending_profile.",
    );

    // Check 2: Verified empty list & partial missing_fields recorded cleanly
    const acc40 = insertedAccounts.find((a) => a.platformAccountCode === "000040")!;
    const [res40] = await db
      .select()
      .from(patrolAccountResults)
      .where(and(eq(patrolAccountResults.patrolRunId, run.id), eq(patrolAccountResults.accountId, acc40.id)));
    assert.equal(res40?.status, "valid");
    assert.equal(res40?.isEmptyVerified, true);

    const acc45 = insertedAccounts.find((a) => a.platformAccountCode === "000045")!;
    const acc46 = insertedAccounts.find((a) => a.platformAccountCode === "000046")!;
    const acc47 = insertedAccounts.find((a) => a.platformAccountCode === "000047")!;
    const [res45] = await db
      .select()
      .from(patrolAccountResults)
      .where(and(eq(patrolAccountResults.patrolRunId, run.id), eq(patrolAccountResults.accountId, acc45.id)));
    const [res46] = await db
      .select()
      .from(patrolAccountResults)
      .where(and(eq(patrolAccountResults.patrolRunId, run.id), eq(patrolAccountResults.accountId, acc46.id)));
    const [res47] = await db
      .select()
      .from(patrolAccountResults)
      .where(and(eq(patrolAccountResults.patrolRunId, run.id), eq(patrolAccountResults.accountId, acc47.id)));
    assert.ok(res45?.missingFields.includes("partial_pages"));
    assert.ok(res46?.missingFields.includes("published_at"));
    assert.ok(res47?.missingFields.includes("metrics_both_missing"));
    console.log(
      "PASS [2/5]: Verified empty list marked valid & partial accounts recorded exact missing_fields.",
    );

    // Check 3: Decoupled missing body, measured 0 vs null_unknown, dayAge=2 across Beijing midnight, zero auto read states
    const acc43 = insertedAccounts.find((a) => a.platformAccountCode === "000043")!;
    const [post43] = await db
      .select()
      .from(referencePosts)
      .where(and(eq(referencePosts.accountId, acc43.id), eq(referencePosts.platformPostId, "post_000043_nobody")));
    assert.ok(post43);
    assert.equal(post43.bodyFetchStatus, "missing");
    assert.equal(post43.publishedDateBj, "2026-12-07");
    assert.ok(post43.firstSnapshotId);

    const [snap43] = await db
      .select()
      .from(postMetricSnapshots)
      .where(eq(postMetricSnapshots.id, post43.firstSnapshotId!));
    assert.equal(snap43?.likesCount, 0); // measured 0 preserved!
    assert.equal(snap43?.commentsCount, null); // null_unknown preserved as NULL!
    assert.equal(snap43?.dayAge, 2); // 2026-12-07 23:50 BJ -> 2026-12-08 09:00 BJ = Day 2!
    assert.equal(snap43?.isInitialIngest, true);

    const readStates = await db
      .select()
      .from(postUserReadStates)
      .where(eq(postUserReadStates.ownerUserId, operator.id));
    assert.equal(readStates.length, 0);
    console.log(
      "PASS [3/5]: Missing body decoupled (body_fetch_status=missing), measured 0 vs NULL & dayAge=2 verified with zero auto read states.",
    );

    // Check 4: Manual-filled body protection (NEVER overwritten by patrol refresh!)
    const [post1After] = await db
      .select()
      .from(referencePosts)
      .where(eq(referencePosts.id, manualPost.id));
    assert.equal(post1After?.bodyFetchStatus, "manual_filled");
    assert.equal(post1After?.body, "运营者已人工补录核实的完整参考正文，严禁被巡查覆盖！");
    const post1Revs = await db
      .select()
      .from(referencePostRevisions)
      .where(eq(referencePostRevisions.postId, manualPost.id));
    assert.equal(post1Revs.length, 0);
    console.log("PASS [4/5]: Patrol refresh strictly preserved operator's manual_filled body.");

    // Check 5: Single-account retry on failed account #48 upgrades run coverage 44/50 -> 45/50 with attemptNo=2
    const acc48 = insertedAccounts.find((a) => a.platformAccountCode === "000048")!;
    adapter.setAccountScenario("000048", {
      kind: "valid",
      posts: [
        {
          platformPostId: "post_000048_recovered",
          url: "https://www.xiaohongshu.com/explore/post_000048_recovered",
          title: { status: "ok", value: "单号重试恢复作品" },
          body: { status: "ok", value: "单号重试后成功拉取的完整正文" },
          publishedAt: { status: "ok", value: "2026-12-07T04:00:00.000Z" },
          observedAt: fixedNow.toISOString(),
          likesCount: { status: "ok", value: 25 },
          commentsCount: { status: "ok", value: 4 },
        },
      ],
    });

    await enqueuePatrolAccountJob(boss, {
      patrolRunId: run.id,
      ownerUserId: operator.id,
      platform: "xhs",
      accountId: acc48.id,
      fetchMode: "recent_14d",
      attemptNo: 2,
    });
    await waitForCount(() => processedCount, 51);

    const [runAfterRetry] = await db
      .select()
      .from(patrolRuns)
      .where(eq(patrolRuns.id, run.id));
    assert.equal(runAfterRetry?.validCount, 45);
    assert.equal(runAfterRetry?.failedCount, 1);
    console.log(
      "PASS [5/5]: Single-account retry upgraded account #48 failed->valid (44/50 -> 45/50) cleanly via pg-boss.",
    );
    console.log("ALL 5 PG 16 + PG-BOSS PATROL MOCK & COVERAGE CHECKS PASSED.");
  } finally {
    await boss.stop({ graceful: true });
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("Worker patrol integration test failed:", error);
  process.exitCode = 1;
});
