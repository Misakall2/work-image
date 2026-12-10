import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  accounts,
  createDb,
  createDbPool,
  publishMatchCandidates,
  publishRecords,
  referencePosts,
  resetDatabaseSchema,
  runMigrations,
  taskCopyVersions,
  taskReleases,
  tasks,
  users,
} from "@work-image/db";
import { MATCH_PUBLISH_QUEUE_NAME, type MatchPublishJobPayload } from "@work-image/shared";
import { eq } from "drizzle-orm";
import PgBoss from "pg-boss";
import {
  type RunPublishMatchOutcome,
  registerMatchPublishWorker,
  runPublishMatchForAccount,
} from "./match-publish.js";

function sha256(val: string): string {
  return createHash("sha256").update(val, "utf8").digest("hex");
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fn();
    if (res !== null) return res;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for pg-boss match-publish job`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for worker match-publish integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  const boss = new PgBoss({ connectionString: databaseUrl });

  try {
    await boss.start();

    const [owner] = await db
      .insert(users)
      .values({ username: "worker_match_op", passwordHash: "not-used-in-worker-test" })
      .returning();
    assert.ok(owner);

    const [accA, accB] = await db
      .insert(accounts)
      .values([
        {
          ownerUserId: owner.id,
          platform: "xhs",
          platformAccountCode: "006101",
          nickname: "贵阳瓦工A",
          profileUrl: "https://www.xiaohongshu.com/user/profile/006101",
          profileBindStatus: "bound",
        },
        {
          ownerUserId: owner.id,
          platform: "xhs",
          platformAccountCode: "006102",
          nickname: "贵阳瓦工B",
          profileUrl: "https://www.xiaohongshu.com/user/profile/006102",
          profileBindStatus: "bound",
        },
      ])
      .returning();
    assert.ok(accA && accB);

    // Task on Account A with V1 (superseded, approved 10:00, 880元) & V2 (active, approved 14:00, 980元)
    const [taskA] = await db
      .insert(tasks)
      .values({
        ownerUserId: owner.id,
        platform: "xhs",
        accountId: accA.id,
        workStatus: "ready_to_publish",
        imageMode: "before_after",
        quoteVersion: 2,
        hasPrice: true,
      })
      .returning();
    assert.ok(taskA);

    const [cv1, cv2] = await db
      .insert(taskCopyVersions)
      .values([
        {
          ownerUserId: owner.id,
          taskId: taskA.id,
          versionNo: 1,
          versionKind: "released",
          isCurrent: false,
          title: "贵阳90平毛坯全包880一平真实明细",
          body: "贵阳观山湖90平毛坯房全包880元一平施工明细，水电走顶卫生间陶粒回填全部按合同验收。",
          hashtags: ["贵阳装修"],
          contentHash: sha256("v1-copy"),
        },
        {
          ownerUserId: owner.id,
          taskId: taskA.id,
          versionNo: 2,
          versionKind: "released",
          isCurrent: true,
          title: "贵阳90平毛坯全包980一平升级明细",
          body: "贵阳观山湖90平毛坯房全包980元一平升级版施工明细，升级一线品牌管材和瓷砖胶。",
          hashtags: ["贵阳装修"],
          contentHash: sha256("v2-copy"),
        },
      ])
      .returning();
    assert.ok(cv1 && cv2);

    const [relV1, relV2] = await db
      .insert(taskReleases)
      .values([
        {
          ownerUserId: owner.id,
          platform: "xhs",
          accountId: accA.id,
          taskId: taskA.id,
          releaseNo: 1,
          copyVersionId: cv1.id,
          contentHash: cv1.contentHash,
          titleSnapshot: cv1.title,
          bodySnapshot: cv1.body,
          hashtagsSnapshot: cv1.hashtags,
          quoteSnapshot: { total: 880 },
          quoteVersion: 1,
          hasPrice: true,
          releaseStatus: "superseded",
          wasEverClaimable: true,
          approvedAt: new Date("2026-12-07T02:00:00.000Z"), // 10:00 BJ
          approvedDateBj: "2026-12-07",
        },
        {
          ownerUserId: owner.id,
          platform: "xhs",
          accountId: accA.id,
          taskId: taskA.id,
          releaseNo: 2,
          copyVersionId: cv2.id,
          contentHash: cv2.contentHash,
          titleSnapshot: cv2.title,
          bodySnapshot: cv2.body,
          hashtagsSnapshot: cv2.hashtags,
          quoteSnapshot: { total: 980 },
          quoteVersion: 2,
          hasPrice: true,
          releaseStatus: "active",
          wasEverClaimable: true,
          approvedAt: new Date("2026-12-07T06:00:00.000Z"), // 14:00 BJ
          approvedDateBj: "2026-12-07",
        },
      ])
      .returning();
    assert.ok(relV1 && relV2);

    await db.update(tasks).set({ activeReleaseId: relV2.id }).where(eq(tasks.id, taskA.id));

    // Task on Account B with identical copy (same topic assigned to Account B, NOT published on B!)
    const [taskB] = await db
      .insert(tasks)
      .values({
        ownerUserId: owner.id,
        platform: "xhs",
        accountId: accB.id,
        workStatus: "ready_to_publish",
        imageMode: "before_after",
        quoteVersion: 1,
        hasPrice: true,
      })
      .returning();
    assert.ok(taskB);
    const [cvB] = await db
      .insert(taskCopyVersions)
      .values({
        ownerUserId: owner.id,
        taskId: taskB.id,
        versionNo: 1,
        versionKind: "released",
        isCurrent: true,
        title: cv1.title,
        body: cv1.body,
        hashtags: cv1.hashtags,
        contentHash: sha256("vb-copy"),
      })
      .returning();
    const [relB] = await db
      .insert(taskReleases)
      .values({
        ownerUserId: owner.id,
        platform: "xhs",
        accountId: accB.id,
        taskId: taskB.id,
        releaseNo: 1,
        copyVersionId: cvB!.id,
        contentHash: cvB!.contentHash,
        titleSnapshot: cvB!.title,
        bodySnapshot: cvB!.body,
        hashtagsSnapshot: cvB!.hashtags,
        quoteVersion: 1,
        hasPrice: true,
        releaseStatus: "active",
        wasEverClaimable: true,
        approvedAt: new Date("2026-12-07T02:00:00.000Z"),
        approvedDateBj: "2026-12-07",
      })
      .returning();
    await db.update(tasks).set({ activeReleaseId: relB!.id }).where(eq(tasks.id, taskB.id));

    // Patrolled post on Account A published at 11:30 BJ (after V1, BEFORE V2!)
    const [postA] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: owner.id,
        platform: "xhs",
        accountId: accA.id,
        platformPostId: "xhs_v1_missed_001",
        sourceType: "patrol",
        url: "https://www.xiaohongshu.com/explore/xhs_v1_missed_001",
        title: cv1.title,
        body: cv1.body,
        bodyFetchStatus: "ok",
        publishedAt: new Date("2026-12-07T03:30:00.000Z"), // 11:30 BJ
        publishedDateBj: "2026-12-07",
      })
      .returning();
    assert.ok(postA);

    // 1. Run via real pg-boss match-publish queue for Account A and Account B
    const outcomes: RunPublishMatchOutcome[] = [];
    await registerMatchPublishWorker({
      boss,
      db,
      batchSize: 2,
      pollingIntervalSeconds: 0.5,
      onProcessed: (outcome) => outcomes.push(outcome),
    });

    await boss.send(MATCH_PUBLISH_QUEUE_NAME, {
      ownerUserId: owner.id,
      platform: "xhs",
      accountId: accA.id,
      minScore: 0.4,
    } satisfies MatchPublishJobPayload);
    await boss.send(MATCH_PUBLISH_QUEUE_NAME, {
      ownerUserId: owner.id,
      platform: "xhs",
      accountId: accB.id,
      minScore: 0.4,
    } satisfies MatchPublishJobPayload);

    await waitFor(async () => (outcomes.length >= 2 ? outcomes : null));

    const cands = await db.select().from(publishMatchCandidates);
    assert.equal(cands.length, 1);
    assert.equal(cands[0]?.accountId, accA.id);
    assert.equal(cands[0]?.matchedReleaseId, relV1.id); // Matched V1, NOT V2!
    assert.equal(cands[0]?.matchedPostId, postA.id);
    assert.equal(cands[0]?.status, "pending");
    console.log(
      "PASS [1/4]: Real pg-boss match-publish matched post (11:30 BJ) strictly to historical V1 (10:00) and excluded V2 (14:00).",
    );

    // 2. Account B (same topic, no post on B) has 0 candidates
    const candsB = cands.filter((c) => c.accountId === accB.id);
    assert.equal(candsB.length, 0);
    console.log("PASS [2/4]: Account B with same topic had zero cross-account false match candidates.");

    // 3. Zero auto-published records created!
    const pubRecords = await db.select().from(publishRecords);
    assert.equal(pubRecords.length, 0);
    console.log("PASS [3/4]: Worker match-publish created zero auto-published publish_records.");

    // 4. Dismissed decision is strictly preserved on re-scan
    await db
      .update(publishMatchCandidates)
      .set({ status: "dismissed" })
      .where(eq(publishMatchCandidates.id, cands[0]!.id));

    const rescan = await runPublishMatchForAccount(db, {
      ownerUserId: owner.id,
      platform: "xhs",
      accountId: accA.id,
    });
    assert.equal(rescan.upsertedPendingCount, 0);
    const [afterRescan] = await db
      .select()
      .from(publishMatchCandidates)
      .where(eq(publishMatchCandidates.id, cands[0]!.id));
    assert.equal(afterRescan?.status, "dismissed");
    console.log("PASS [4/4]: Re-scan strictly preserved operator's dismissed decision.");
    console.log("ALL 4 PG 16 + PG-BOSS MATCH-PUBLISH WORKER CHECKS PASSED.");
  } finally {
    await boss.stop({ graceful: false });
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 worker match-publish integration test failed:", error);
  process.exitCode = 1;
});
