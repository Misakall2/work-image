import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  accounts,
  createDb,
  createDbPool,
  imageGenerationAttempts,
  mediaAssets,
  resetDatabaseSchema,
  runMigrations,
  taskImageSlots,
  tasks,
  users,
} from "@work-image/db";
import { eq } from "drizzle-orm";
import PgBoss from "pg-boss";
import { InMemoryMediaObjectStore } from "../media/object-storage.js";
import {
  type ImageRelayAdapter,
  MockImageRelayAdapter,
  type RelayExecutionContext,
  type RelayImageResult,
} from "../relay/adapter.js";
import { processImageGenerationAttempt } from "./image-generation-processor.js";
import { enqueueImageGenerationJob, registerImageGenerationWorker } from "./queue.js";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function waitFor<T>(
  predicate: () => Promise<T | null>,
  timeoutMs = 10_000,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for worker queue integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  const storage = new InMemoryMediaObjectStore();
  const mockAdapter = new MockImageRelayAdapter(storage, "ok");

  const boss = new PgBoss({
    connectionString: databaseUrl,
    max: 4,
  });

  await boss.start();
  await registerImageGenerationWorker(boss, db, mockAdapter, {
    pollingIntervalSeconds: 0.5,
  });

  try {
    // Seed user -> account -> task -> before slot & after slot
    const [user] = await db
      .insert(users)
      .values({ username: "worker_op", passwordHash: "hash_placeholder" })
      .returning();
    const [account] = await db
      .insert(accounts)
      .values({
        ownerUserId: user!.id,
        platform: "xhs",
        platformAccountCode: "worker_001",
        nickname: "贵阳老王瓦工",
      })
      .returning();
    const [task] = await db
      .insert(tasks)
      .values({
        ownerUserId: user!.id,
        platform: "xhs",
        accountId: account!.id,
      })
      .returning();
    const [beforeSlot] = await db
      .insert(taskImageSlots)
      .values({
        taskId: task!.id,
        ownerUserId: user!.id,
        slotType: "before",
        sortOrder: 0,
        renderedPrompt: "改造前卫生间",
        generationEpoch: 1,
      })
      .returning();
    const [afterSlot] = await db
      .insert(taskImageSlots)
      .values({
        taskId: task!.id,
        ownerUserId: user!.id,
        slotType: "after",
        sortOrder: 1,
        parentSlotId: beforeSlot!.id,
        renderedPrompt: "改造后卫生间灰色砖",
        generationEpoch: 1,
      })
      .returning();

    // 1. Enqueue `generations` attempt via real pg-boss -> worker executes -> succeeded + selectedAssetId set
    const [att1] = await db
      .insert(imageGenerationAttempts)
      .values({
        taskId: task!.id,
        ownerUserId: user!.id,
        slotId: beforeSlot!.id,
        attemptNo: 1,
        idempotencyKey: sha256("idem-1"),
        endpointType: "generations",
        modelName: "mock-image-v1",
        promptHash: sha256("改造前卫生间"),
        renderedPrompt: "改造前卫生间",
        slotEpochAtStart: 1,
        status: "queued",
      })
      .returning();

    await enqueueImageGenerationJob(boss, {
      attemptId: att1!.id,
      ownerUserId: user!.id,
      taskId: task!.id,
      slotId: beforeSlot!.id,
    });

    const finishedAtt1 = await waitFor(async () => {
      const [row] = await db
        .select()
        .from(imageGenerationAttempts)
        .where(eq(imageGenerationAttempts.id, att1!.id));
      return row && row.status === "succeeded" ? row : null;
    });
    assert.equal(finishedAtt1.status, "succeeded");

    const [beforeAfterAtt1] = await db
      .select()
      .from(taskImageSlots)
      .where(eq(taskImageSlots.id, beforeSlot!.id));
    assert.ok(beforeAfterAtt1?.selectedAssetId);
    const beforeAssetId = beforeAfterAtt1.selectedAssetId;
    console.log("PASS [1/5]: Real pg-boss queue consumed generations attempt, persisted media_asset, and auto-selected first asset.");

    // 2. Enqueue `edits` attempt on child `after` slot referencing beforeAssetId via private storage
    const [att2] = await db
      .insert(imageGenerationAttempts)
      .values({
        taskId: task!.id,
        ownerUserId: user!.id,
        slotId: afterSlot!.id,
        attemptNo: 1,
        idempotencyKey: sha256("idem-2"),
        endpointType: "edits",
        modelName: "mock-image-v1",
        promptHash: sha256("改造后卫生间灰色砖"),
        renderedPrompt: "改造后卫生间灰色砖",
        refAssetId: beforeAssetId,
        slotEpochAtStart: 1,
        status: "queued",
      })
      .returning();

    await enqueueImageGenerationJob(boss, {
      attemptId: att2!.id,
      ownerUserId: user!.id,
      taskId: task!.id,
      slotId: afterSlot!.id,
    });

    const finishedAtt2 = await waitFor(async () => {
      const [row] = await db
        .select()
        .from(imageGenerationAttempts)
        .where(eq(imageGenerationAttempts.id, att2!.id));
      return row && row.status === "succeeded" ? row : null;
    });
    assert.equal(finishedAtt2.status, "succeeded");
    console.log("PASS [2/5]: Real pg-boss queue consumed edits attempt reading reference binary from private storage.");

    // 3. Timeout mode -> uncertain_timeout (no blind retry)
    mockAdapter.setMode("timeout");
    const [att3] = await db
      .insert(imageGenerationAttempts)
      .values({
        taskId: task!.id,
        ownerUserId: user!.id,
        slotId: beforeSlot!.id,
        attemptNo: 2,
        idempotencyKey: sha256("idem-3"),
        endpointType: "generations",
        modelName: "mock-image-v1",
        promptHash: sha256("超时测试"),
        renderedPrompt: "超时测试",
        slotEpochAtStart: 1,
        status: "queued",
      })
      .returning();

    await enqueueImageGenerationJob(boss, {
      attemptId: att3!.id,
      ownerUserId: user!.id,
      taskId: task!.id,
      slotId: beforeSlot!.id,
    });

    const finishedAtt3 = await waitFor(async () => {
      const [row] = await db
        .select()
        .from(imageGenerationAttempts)
        .where(eq(imageGenerationAttempts.id, att3!.id));
      return row && row.status === "uncertain_timeout" ? row : null;
    });
    assert.equal(finishedAtt3.errorCode, "RELAY_TIMEOUT_UNCERTAIN");
    console.log("PASS [3/5]: Timeout error transitioned attempt to uncertain_timeout with retryLimit=0.");

    // 4. Invalid image mode -> failed, zero dirty media_assets written
    mockAdapter.setMode("invalid_image");
    const assetsBeforeBad = await db.select().from(mediaAssets);
    const [att4] = await db
      .insert(imageGenerationAttempts)
      .values({
        taskId: task!.id,
        ownerUserId: user!.id,
        slotId: beforeSlot!.id,
        attemptNo: 3,
        idempotencyKey: sha256("idem-4"),
        endpointType: "generations",
        modelName: "mock-image-v1",
        promptHash: sha256("畸形图测试"),
        renderedPrompt: "畸形图测试",
        slotEpochAtStart: 1,
        status: "queued",
      })
      .returning();

    const badOutcome = await processImageGenerationAttempt(db, mockAdapter, att4!.id);
    assert.equal(badOutcome.outcome, "failed");
    assert.equal(badOutcome.errorCode, "INVALID_RELAY_IMAGE");
    const assetsAfterBad = await db.select().from(mediaAssets);
    assert.equal(assetsAfterBad.length, assetsBeforeBad.length);
    console.log("PASS [4/5]: Invalid relay image failed cleanly without polluting media_assets.");

    // 5. Late-result quarantine: Attempt 5 starts at epoch=1, mid-flight slot bumps to epoch=2 -> succeeded_stale & selectedAssetId untouched!
    mockAdapter.setMode("ok");
    const midFlightAdapter: ImageRelayAdapter = {
      capabilities: mockAdapter.capabilities,
      listModels: () => mockAdapter.listModels(),
      editImage: (inp, ctx) => mockAdapter.editImage(inp, ctx),
      async generateImage(inp, ctx: RelayExecutionContext): Promise<RelayImageResult> {
        // Simulate operator switching prompt/image mid-flight (bumping generation_epoch 1 -> 2)
        await db
          .update(taskImageSlots)
          .set({ generationEpoch: 2 })
          .where(eq(taskImageSlots.id, beforeSlot!.id));
        return mockAdapter.generateImage(inp, ctx);
      },
    };

    const [att5] = await db
      .insert(imageGenerationAttempts)
      .values({
        taskId: task!.id,
        ownerUserId: user!.id,
        slotId: beforeSlot!.id,
        attemptNo: 4,
        idempotencyKey: sha256("idem-5"),
        endpointType: "generations",
        modelName: "mock-image-v1",
        promptHash: sha256("迟到回包测试"),
        renderedPrompt: "迟到回包测试",
        slotEpochAtStart: 1,
        status: "queued",
      })
      .returning();

    const lateOutcome = await processImageGenerationAttempt(db, midFlightAdapter, att5!.id);
    assert.equal(lateOutcome.outcome, "succeeded_stale");

    const [slotAfterLate] = await db
      .select()
      .from(taskImageSlots)
      .where(eq(taskImageSlots.id, beforeSlot!.id));
    // Must still point to original beforeAssetId, NEVER overwritten by late asset!
    assert.equal(slotAfterLate?.selectedAssetId, beforeAssetId);
    assert.notEqual(lateOutcome.assetId, beforeAssetId);

    // Confirm late asset IS retained in media_assets as an old candidate
    const [lateAsset] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, lateOutcome.assetId));
    assert.ok(lateAsset);
    console.log(
      "PASS [5/5]: Mid-flight epoch bump quarantined late result as succeeded_stale without overwriting selected_asset_id.",
    );
    console.log("ALL 5 PG 16 + PG-BOSS IMAGE QUEUE & LATE-RESULT ISOLATION CHECKS PASSED.");
  } finally {
    await boss.stop({ graceful: true, timeout: 5000 });
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 worker queue integration test failed:", error);
  process.exitCode = 1;
});
