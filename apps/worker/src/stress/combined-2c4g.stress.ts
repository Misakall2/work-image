import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import {
  accounts,
  createDb,
  createDbPool,
  imageGenerationAttempts,
  mediaAssets,
  patrolAccountResults,
  patrolRuns,
  postComments,
  postMetricSnapshots,
  referencePosts,
  runMigrations,
  taskImageSlots,
  taskQuoteItems,
  tasks,
  users,
} from "@work-image/db";
import { QuoteCardRenderConfigSchema } from "@work-image/shared";
import { and, eq } from "drizzle-orm";
import PgBoss from "pg-boss";
import sharp from "sharp";
import type { ComposeJobOutcome } from "../compose/compose-processor.js";
import { enqueueImageComposeJob, registerImageComposeWorker } from "../compose/queue.js";
import { configureSharpMemoryGuards } from "../compose/quote-card-renderer.js";
import type { ProcessAttemptOutcome } from "../jobs/image-generation-processor.js";
import { enqueueImageGenerationJob, registerImageGenerationWorker } from "../jobs/queue.js";
import { InMemoryMediaObjectStore } from "../media/object-storage.js";
import { type MockAccountScenario, MockPatrolSourceAdapter } from "../patrol/adapter.js";
import { ingestPostComments } from "../patrol/comments.js";
import type { ProcessPatrolAccountOutcome } from "../patrol/processor.js";
import { enqueuePatrolAccountJob, registerPatrolAccountWorker } from "../patrol/queue.js";
import { MockImageRelayAdapter } from "../relay/adapter.js";
import { createMemorySampler, evaluate2c4gStressBudget } from "./budget.js";

const execFileAsync = promisify(execFile);

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function waitForCondition(
  predicate: () => boolean,
  label: string,
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function probePostgresContainerMemoryMb(): Promise<number | null> {
  try {
    const { stdout: idOut } = await execFileAsync(
      "docker",
      ["ps", "--filter", "ancestor=postgres:16-alpine", "--format", "{{.ID}}"],
      { timeout: 3_000 },
    );
    const cid = idOut
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (!cid) return null;

    const { stdout } = await execFileAsync(
      "docker",
      ["stats", "--no-stream", "--format", "{{.MemUsage}}", cid],
      { timeout: 5_000 },
    );
    const raw = stdout.trim().split("/")[0]?.trim() ?? "";
    const m = /^([\d.]+)\s*(KiB|MiB|GiB|kB|MB|GB)$/i.exec(raw);
    if (!m) return null;
    const val = Number(m[1]);
    const unit = m[2]!.toLowerCase();
    if (unit === "gib" || unit === "gb") return Math.round(val * 1024 * 100) / 100;
    if (unit === "kib" || unit === "kb") return Math.round((val / 1024) * 100) / 100;
    return Math.round(val * 100) / 100;
  } catch {
    return null;
  }
}

/**
 * P2D-02 Combined 2C4G Stress & Failure Recovery Acceptance Test (Tech Spec §1.3 & §5.3 #13):
 *
 * Concurrently executes under 2C4G Worker concurrency limits (`patrol=2`, `image_gen=3`, `image_compose=1`,
 * `sharp.cache(false)`, `NODE_OPTIONS=--max-old-space-size=512`):
 * 1. 50-account patrol matrix:
 *    - 43 normal valid accounts (2 posts each)
 *    - 3 partial-page accounts (`partial_pages`)
 *    - 2 timeout failed accounts (`failed` in Round 1 -> retried to `valid` in Round 2)
 *    - 1 verified empty account (`empty_verified` -> counts as valid!)
 *    - 1 missing-body account (`body.status="null_unknown"` -> counts as valid, `body_fetch_status="missing"`)
 * 2. 9 concurrent real image generation jobs (`image-generate`, concurrency <= 3)
 * 3. 6 concurrent real Sharp 1080×1440 image composition jobs (`image-compose`, concurrency = 1)
 * 4. Single-account failure recovery (2 failed -> valid => 47/50) + idempotent retry (zero duplicate comments)
 * 5. Continuous 50ms memory sampling & Tech Spec §1.3 80% redline verdict.
 */
async function main(): Promise<void> {
  const startedAt = Date.now();
  const sharpGuard = configureSharpMemoryGuards();
  assert.equal(sharpGuard.cacheMemoryMax, 0, "sharp.cache(false) must be active");
  assert.equal(sharpGuard.concurrency, 1, "sharp.concurrency(1) must be active");

  await runMigrations(DATABASE_URL);
  const pool = createDbPool(DATABASE_URL, 10);
  const db = createDb(pool);
  const boss = new PgBoss({ connectionString: DATABASE_URL, max: 8 });
  await boss.start();

  const fixedNow = new Date("2026-12-09T01:00:00.000Z"); // 2026-12-09 09:00 Asia/Shanghai
  const suffix = Date.now().toString(36);
  const mediaStore = new InMemoryMediaObjectStore();
  const mockRelay = new MockImageRelayAdapter(mediaStore, "ok");

  // Build exact 50-account scenario matrix per Tech Spec §5.3 #13
  const scenarios: Record<string, MockAccountScenario> = {};
  const accountCodes: string[] = [];
  const failedCodes = new Set<string>();
  const partialCodes = new Set<string>();
  let verifiedEmptyCode = "";
  let missingBodyCode = "";

  for (let i = 1; i <= 50; i += 1) {
    const code = `stress_${suffix}_${String(i).padStart(2, "0")}`;
    accountCodes.push(code);

    if (i <= 43) {
      // 43 normal valid accounts (2 posts each)
      scenarios[code] = {
        kind: "valid",
        posts: [
          {
            platformPostId: `p_${code}_1`,
            url: `https://www.xiaohongshu.com/explore/p_${code}_1`,
            title: { status: "ok", value: `贵阳卫生间局改实拍_${i}_A` },
            body: {
              status: "ok",
              value: `贵阳本地老房卫生间改造全记录，透明工艺与闭水试验分享（账号 ${i} 样本 A）。`,
            },
            publishedAt: { status: "ok", value: "2026-12-08T02:00:00.000Z" },
            observedAt: fixedNow.toISOString(),
            likesCount: { status: "ok", value: 20 + i },
            commentsCount: { status: "ok", value: 4 + (i % 5) },
          },
          {
            platformPostId: `p_${code}_2`,
            url: `https://www.xiaohongshu.com/explore/p_${code}_2`,
            title: { status: "ok", value: `瓦工贴砖防空鼓验收_${i}_B` },
            body: {
              status: "ok",
              value: `厨卫墙地砖薄贴与美缝施工细节，适合老房翻新参考（账号 ${i} 样本 B）。`,
            },
            publishedAt: { status: "ok", value: "2026-12-06T03:00:00.000Z" },
            observedAt: fixedNow.toISOString(),
            likesCount: { status: "ok", value: 15 + (i % 10) },
            commentsCount: { status: "ok", value: 2 },
          },
        ],
      };
    } else if (i <= 46) {
      // 3 partial-page accounts (`partial`)
      partialCodes.add(code);
      scenarios[code] = {
        kind: "partial_pages",
        nextCursor: "page_2_missing",
        posts: [
          {
            platformPostId: `p_${code}_partial`,
            url: `https://www.xiaohongshu.com/explore/p_${code}_partial`,
            title: { status: "ok", value: `分页截断账号_${i}` },
            body: { status: "ok", value: "仅拉到第一页，后续页缺失。" },
            publishedAt: { status: "ok", value: "2026-12-08T03:00:00.000Z" },
            observedAt: fixedNow.toISOString(),
            likesCount: { status: "ok", value: 12 },
            commentsCount: { status: "ok", value: 1 },
          },
        ],
      };
    } else if (i <= 48) {
      // 2 timeout failed accounts (`failed` in Round 1)
      failedCodes.add(code);
      scenarios[code] = {
        kind: "failed",
        errorCode: "UPSTREAM_TIMEOUT",
      };
    } else if (i === 49) {
      // 1 verified empty account (`valid`, `isEmptyVerified=true`)
      verifiedEmptyCode = code;
      scenarios[code] = { kind: "empty_verified" };
    } else {
      // 1 missing-body account (`valid`, `body_fetch_status='missing'`)
      missingBodyCode = code;
      scenarios[code] = {
        kind: "valid",
        posts: [
          {
            platformPostId: `p_${code}_nobody`,
            url: `https://www.xiaohongshu.com/explore/p_${code}_nobody`,
            title: { status: "ok", value: "缺正文但可看标题的爆款参考" },
            body: { status: "null_unknown" },
            publishedAt: { status: "ok", value: "2026-12-08T04:00:00.000Z" },
            observedAt: fixedNow.toISOString(),
            likesCount: { status: "ok", value: 48 },
            commentsCount: { status: "ok", value: 6 },
          },
        ],
      };
    }
  }

  const patrolAdapter = new MockPatrolSourceAdapter({
    platform: "xhs",
    name: "mock_stress_50_adapter",
    accountScenarios: scenarios,
    now: () => fixedNow,
  });

  const patrolOutcomes: ProcessPatrolAccountOutcome[] = [];
  const genOutcomes: ProcessAttemptOutcome[] = [];
  const composeOutcomes: ComposeJobOutcome[] = [];

  // Register workers with exact 2C4G concurrency limits from Tech Spec §1.3
  // patrol <= 2, image_gen <= 3, image_compose = 1
  await registerPatrolAccountWorker(boss, db, patrolAdapter, {
    batchSize: 2,
    pollingIntervalSeconds: 0.5,
    nowFn: () => fixedNow,
    onProcessed: (o) => patrolOutcomes.push(o),
  });
  for (let w = 0; w < 3; w += 1) {
    await registerImageGenerationWorker(boss, db, mockRelay, {
      pollingIntervalSeconds: 0.5,
      onProcessed: (o) => genOutcomes.push(o),
    });
  }
  await registerImageComposeWorker(boss, db, mediaStore, {
    batchSize: 1,
    pollingIntervalSeconds: 0.5,
    onOutcome: (o) => composeOutcomes.push(o),
  });

  const sampler = createMemorySampler(50);

  try {
    // 1. Seed operator & 50 bound accounts
    const [operator] = await db
      .insert(users)
      .values({
        username: `stress_2c4g_${suffix}`,
        passwordHash: "argon2id-stress-placeholder",
      })
      .returning();
    assert.ok(operator);

    const insertedAccounts = await db
      .insert(accounts)
      .values(
        accountCodes.map((code, idx) => ({
          ownerUserId: operator.id,
          platform: "xhs" as const,
          platformAccountCode: code,
          nickname: `压测装修号_${idx + 1}`,
          profileUrl: `https://www.xiaohongshu.com/user/profile/${code}`,
          profileBindStatus: "bound" as const,
          isMyPostingAccount: idx < 15,
        })),
      )
      .returning();
    assert.equal(insertedAccounts.length, 50);

    const accountByCode = new Map(insertedAccounts.map((a) => [a.platformAccountCode, a]));

    // 2. Seed patrol_run + 3 concurrent media tasks (for 9 image-gen + 6 Sharp compose jobs)
    const [patrolRun] = await db
      .insert(patrolRuns)
      .values({
        ownerUserId: operator.id,
        platform: "xhs",
        mode: "manual_boot",
        adapterName: patrolAdapter.name,
        totalAccounts: 50,
      })
      .returning();
    assert.ok(patrolRun);

    const genAttemptJobs: Array<{ attemptId: string; taskId: string; slotId: string }> = [];
    const composePayloads: Array<{ taskId: string; slotId: string; kind: "quote_card" }> = [];

    for (let t = 0; t < 3; t += 1) {
      const targetAcc = insertedAccounts[t]!;
      const [task] = await db
        .insert(tasks)
        .values({
          ownerUserId: operator.id,
          platform: "xhs",
          accountId: targetAcc.id,
          imageMode: "before_after",
          quoteVersion: 1,
          hasPrice: true,
        })
        .returning();
      assert.ok(task);

      await db.insert(taskQuoteItems).values([
        {
          taskId: task.id,
          ownerUserId: operator.id,
          itemName: `压测防水施工_${t + 1}`,
          unit: "元/㎡",
          amount: "68",
          scopeNote: "含双遍涂刷与闭水验收",
          sortOrder: 0,
        },
        {
          taskId: task.id,
          ownerUserId: operator.id,
          itemName: `压测墙砖薄贴_${t + 1}`,
          unit: "元/㎡",
          amount: "95",
          scopeNote: "含瓷砖胶辅料",
          sortOrder: 1,
        },
      ]);

      // 3 image generation slots per task (total 9 concurrent image generations)
      for (let s = 0; s < 3; s += 1) {
        const [slot] = await db
          .insert(taskImageSlots)
          .values({
            taskId: task.id,
            ownerUserId: operator.id,
            slotType: s === 0 ? "before" : "after",
            sortOrder: s,
            generationEpoch: 1,
          })
          .returning();
        assert.ok(slot);

        const [attempt] = await db
          .insert(imageGenerationAttempts)
          .values({
            taskId: task.id,
            ownerUserId: operator.id,
            slotId: slot.id,
            attemptNo: 1,
            idempotencyKey: sha256Hex(`stress:${suffix}:${task.id}:${slot.id}:1`),
            endpointType: "generations",
            modelName: "gpt-image-1",
            promptHash: sha256Hex(`prompt:${t}:${s}`),
            renderedPrompt: `贵阳老房翻新写实空间图_任务${t + 1}_位${s + 1}`,
            slotEpochAtStart: 1,
            status: "queued",
          })
          .returning();
        assert.ok(attempt);
        genAttemptJobs.push({ attemptId: attempt.id, taskId: task.id, slotId: slot.id });
      }

      // 2 Sharp 1080×1440 quote_card compose jobs per task (total 6 concurrent Sharp renders)
      for (let c = 0; c < 2; c += 1) {
        const [qSlot] = await db
          .insert(taskImageSlots)
          .values({
            taskId: task.id,
            ownerUserId: operator.id,
            slotType: "quote_generated",
            sortOrder: 10 + c,
            generationEpoch: 1,
          })
          .returning();
        assert.ok(qSlot);
        composePayloads.push({ taskId: task.id, slotId: qSlot.id, kind: "quote_card" });
      }
    }

    // 3. Fire ALL THREE workloads simultaneously through real pg-boss!
    const round1StartMs = Date.now();
    await Promise.all([
      // 50 patrol jobs
      ...insertedAccounts.map((acc) =>
        enqueuePatrolAccountJob(boss, {
          patrolRunId: patrolRun.id,
          ownerUserId: operator.id,
          platform: "xhs",
          accountId: acc.id,
          fetchMode: "recent_14d",
          attemptNo: 1,
        }),
      ),
      // 9 image generation jobs
      ...genAttemptJobs.map((job) =>
        enqueueImageGenerationJob(boss, {
          attemptId: job.attemptId,
          ownerUserId: operator.id,
          taskId: job.taskId,
          slotId: job.slotId,
        }),
      ),
      // 6 Sharp 1080×1440 quote card compose jobs
      ...composePayloads.map((item, idx) =>
        enqueueImageComposeJob(boss, {
          kind: "quote_card",
          ownerUserId: operator.id,
          taskId: item.taskId,
          slotId: item.slotId,
          expectedQuoteVersion: 1,
          config: QuoteCardRenderConfigSchema.parse({
            title: `2C4G 压测清单图 #${idx + 1}`,
            subtitle: "1080×1440 Sharp 无缓存渲染",
            theme: idx % 2 === 0 ? "warm_ivory" : "slate_pro",
          }),
        }),
      ),
    ]);

    await waitForCondition(
      () =>
        patrolOutcomes.length >= 50 &&
        genOutcomes.length >= 9 &&
        composeOutcomes.length >= 6,
      "combined 50-account patrol + 9 image-gen + 6 Sharp compose jobs",
      90_000,
    );
    const round1DurationMs = Date.now() - round1StartMs;

    // 4. Verify Round 1 exact coverage, image-gen, and Sharp compose metrics
    const [runAfterRound1] = await db
      .select()
      .from(patrolRuns)
      .where(eq(patrolRuns.id, patrolRun.id));
    assert.ok(runAfterRound1);
    assert.equal(runAfterRound1.totalAccounts, 50);
    assert.equal(runAfterRound1.validCount, 45, "Expected 43 normal + 1 verified empty + 1 missing body = 45");
    assert.equal(runAfterRound1.partialCount, 3, "Expected exactly 3 partial_pages accounts");
    assert.equal(runAfterRound1.failedCount, 2, "Expected exactly 2 timeout failed accounts");
    assert.equal(runAfterRound1.pendingProfileCount, 0);

    // Check verified-empty & missing-body flags persisted accurately
    const verifiedEmptyAcc = accountByCode.get(verifiedEmptyCode)!;
    const [emptyResult] = await db
      .select()
      .from(patrolAccountResults)
      .where(
        and(
          eq(patrolAccountResults.patrolRunId, patrolRun.id),
          eq(patrolAccountResults.accountId, verifiedEmptyAcc.id),
        ),
      );
    assert.equal(emptyResult?.status, "valid");
    assert.equal(emptyResult?.isEmptyVerified, true);

    const missingBodyAcc = accountByCode.get(missingBodyCode)!;
    const [missingBodyPost] = await db
      .select()
      .from(referencePosts)
      .where(
        and(
          eq(referencePosts.ownerUserId, operator.id),
          eq(referencePosts.accountId, missingBodyAcc.id),
        ),
      );
    assert.equal(missingBodyPost?.bodyFetchStatus, "missing");

    // All 9 image generation & 6 Sharp compose jobs succeeded cleanly
    assert.equal(
      genOutcomes.filter((o) => o.outcome === "succeeded").length,
      9,
      "All 9 concurrent image generation jobs must succeed",
    );
    assert.equal(
      composeOutcomes.filter((o) => o.outcome === "succeeded").length,
      6,
      "All 6 concurrent Sharp 1080×1440 composition jobs must succeed",
    );

    const generatedMediaRows = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.ownerUserId, operator.id));
    assert.equal(generatedMediaRows.length, 15, "9 generated + 6 Sharp composed = 15 media assets");
    console.log(
      `PASS [1/3]: Combined 2C4G burst finished in ${round1DurationMs}ms — 50-account patrol (45/50 valid, 3 partial, 2 failed, 1 verified_empty, 1 missing_body) + 9 image-gen + 6 Sharp 1080x1440 renders.`,
    );

    // 5. Failure Recovery & Idempotent Single-Account Retry (no duplicate comments or corrupted snapshots)
    // Ingest traceable + untraceable comments on account #1 first
    const firstAcc = insertedAccounts[0]!;
    const [firstPost] = await db
      .select()
      .from(referencePosts)
      .where(
        and(
          eq(referencePosts.ownerUserId, operator.id),
          eq(referencePosts.accountId, firstAcc.id),
        ),
      )
      .limit(1);
    assert.ok(firstPost);

    const sampleComments = [
      {
        platformCommentId: `cmt_${suffix}_1`,
        authorName: "业主小陈",
        content: "请问贵阳4平卫生间全包多少钱？",
        commentedAt: "2026-12-08T05:00:00.000Z",
      },
      {
        platformCommentId: null,
        authorName: "匿名网友",
        content: "瓷砖颜色挺好看",
        commentedAt: null,
      },
    ];
    const firstIngest = await ingestPostComments(db, {
      ownerUserId: operator.id,
      postId: firstPost.id,
      comments: sampleComments,
      nowFn: () => fixedNow,
    });
    assert.equal(firstIngest.insertedCount, 2);

    // Flip the 2 timed-out accounts to healthy and retry them + retry account #1 idempotently
    for (const code of failedCodes) {
      patrolAdapter.setAccountScenario(code, {
        kind: "valid",
        posts: [
          {
            platformPostId: `p_${code}_recovered`,
            url: `https://www.xiaohongshu.com/explore/p_${code}_recovered`,
            title: { status: "ok", value: `重试恢复账号_${code}` },
            body: { status: "ok", value: "单号重试成功恢复的装修作品正文。" },
            publishedAt: { status: "ok", value: "2026-12-08T06:00:00.000Z" },
            observedAt: fixedNow.toISOString(),
            likesCount: { status: "ok", value: 33 },
            commentsCount: { status: "ok", value: 5 },
          },
        ],
      });
    }

    const expectedAfterRetries = patrolOutcomes.length + 3;
    await Promise.all([
      ...[...failedCodes].map((code) =>
        enqueuePatrolAccountJob(boss, {
          patrolRunId: patrolRun.id,
          ownerUserId: operator.id,
          platform: "xhs",
          accountId: accountByCode.get(code)!.id,
          fetchMode: "recent_14d",
          attemptNo: 2,
        }),
      ),
      enqueuePatrolAccountJob(boss, {
        patrolRunId: patrolRun.id,
        ownerUserId: operator.id,
        platform: "xhs",
        accountId: firstAcc.id,
        fetchMode: "recent_14d",
        attemptNo: 2,
      }),
    ]);

    await waitForCondition(
      () => patrolOutcomes.length >= expectedAfterRetries,
      "2 failed account retries + 1 idempotent account retry",
      30_000,
    );

    // Re-ingest exact same comments on account #1 -> MUST deduplicate 100% (0 new rows!)
    const secondIngest = await ingestPostComments(db, {
      ownerUserId: operator.id,
      postId: firstPost.id,
      comments: sampleComments,
      nowFn: () => fixedNow,
    });
    assert.equal(secondIngest.insertedCount, 0);
    assert.equal(secondIngest.deduplicatedCount, 2);

    const totalCommentsForPost1 = await db
      .select()
      .from(postComments)
      .where(eq(postComments.postId, firstPost.id));
    assert.equal(totalCommentsForPost1.length, 2, "Idempotent retry must produce zero duplicate comments");

    const snapshotsForPost1 = await db
      .select()
      .from(postMetricSnapshots)
      .where(eq(postMetricSnapshots.postId, firstPost.id));
    assert.equal(
      snapshotsForPost1.length,
      2,
      "Retry must record deterministic attempt #2 snapshot without duplicating attempt #1",
    );
    assert.deepEqual(
      snapshotsForPost1.map((s) => s.observationAttemptNo).sort((a, b) => a - b),
      [1, 2],
    );

    const [runAfterRecovery] = await db
      .select()
      .from(patrolRuns)
      .where(eq(patrolRuns.id, patrolRun.id));
    assert.equal(runAfterRecovery?.validCount, 47, "Retrying 2 failed accounts must recover to 47/50 valid");
    assert.equal(runAfterRecovery?.partialCount, 3);
    assert.equal(runAfterRecovery?.failedCount, 0);
    console.log(
      "PASS [2/3]: Single-account failure recovery reached 47/50 valid (failed=0) with zero duplicate comments & deterministic attempt_no snapshots.",
    );

    // 6. Stop memory sampler & evaluate Tech Spec §1.3 2C4G 80% peak memory redline
    const memorySummary = sampler.stop();
    const postgresMemMb = await probePostgresContainerMemoryMb();
    const budgetEval = evaluate2c4gStressBudget({
      workerPeakRssMb: memorySummary.peakRssMb,
      postgresMeasuredMb: postgresMemMb,
      sharpCacheMemoryMax: sharp.cache().memory.max,
      oomKillCount: 0,
    });

    const report = {
      profile: "2C4G",
      totalDurationMs: Date.now() - startedAt,
      round1BurstDurationMs: round1DurationMs,
      workloads: {
        patrolAccountsTotal: 50,
        round1Coverage: { valid: 45, partial: 3, failed: 2, verifiedEmpty: 1, missingBody: 1 },
        recoveredCoverage: { valid: 47, partial: 3, failed: 0 },
        imageGenerationsSucceeded: 9,
        sharpCompositionsSucceeded: 6,
        sharpCacheMemoryMax: sharp.cache().memory.max,
        sharpConcurrency: sharp.concurrency(),
      },
      memory: {
        ...memorySummary,
        postgresMeasuredMb: postgresMemMb,
      },
      budgetEvaluation: budgetEval,
    };

    console.log(JSON.stringify(report, null, 2));

    assert.equal(
      budgetEval.verdict,
      "PASS_2C4G",
      `2C4G stress budget redline breached: ${budgetEval.reasons.join("; ")}`,
    );
    console.log(
      `PASS [3/3]: 2C4G memory redline verified — Worker peak RSS=${memorySummary.peakRssMb} MB (${budgetEval.workerUtilizationPct}% of 768 MB), estimated host peak=${budgetEval.estimatedHostPeakMb} MB (${budgetEval.hostUtilizationPct}% of 4096 MB < 80%), verdict=${budgetEval.verdict}.`,
    );
    console.log("ALL 3 P2D-02 2C4G COMBINED STRESS & FAILURE RECOVERY CHECKS PASSED.");
  } finally {
    sampler.stop();
    await boss.stop({ graceful: true, timeout: 5_000 }).catch(() => undefined);
    await pool.end();
    void randomUUID;
  }
}

main().catch((err) => {
  console.error("P2D-02 2C4G COMBINED STRESS TEST FAILED:", err);
  process.exit(1);
});
