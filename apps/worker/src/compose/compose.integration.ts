import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  accounts,
  createDb,
  createDbPool,
  imageGenerationAttempts,
  mediaAssets,
  runMigrations,
  taskImageSlots,
  taskQuoteItems,
  tasks,
  users,
} from "@work-image/db";
import { QuoteCardRenderConfigSchema } from "@work-image/shared";
import { eq } from "drizzle-orm";
import PgBoss from "pg-boss";
import sharp from "sharp";
import { type ComposeJobOutcome } from "./compose-processor.js";
import { enqueueImageComposeJob, registerImageComposeWorker } from "./queue.js";
import { type ProcessAttemptOutcome } from "../jobs/image-generation-processor.js";
import { enqueueImageGenerationJob, registerImageGenerationWorker } from "../jobs/queue.js";
import { InMemoryMediaObjectStore } from "../media/object-storage.js";
import { MockImageRelayAdapter } from "../relay/adapter.js";

const DATABASE_URL =
  process.env.DATABASE_URL ??
  "postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function waitForOutcome<T>(
  list: T[],
  predicate: (item: T) => boolean,
  timeoutMs = 10_000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const hit = list.find(predicate);
      if (hit) {
        clearInterval(timer);
        resolve(hit);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for worker job outcome after ${timeoutMs}ms`));
      }
    }, 50);
  });
}

async function run(): Promise<void> {
  await runMigrations(DATABASE_URL);
  const pool = createDbPool(DATABASE_URL, 4);
  const db = createDb(pool);
  const boss = new PgBoss({ connectionString: DATABASE_URL, max: 5 });
  await boss.start();

  const store = new InMemoryMediaObjectStore();
  const mockRelay = new MockImageRelayAdapter(store);

  const composeOutcomes: ComposeJobOutcome[] = [];
  const genOutcomes: ProcessAttemptOutcome[] = [];

  await registerImageComposeWorker(boss, db, store, {
    pollingIntervalSeconds: 0.5,
    onOutcome: (o) => composeOutcomes.push(o),
  });
  await registerImageGenerationWorker(boss, db, mockRelay, {
    pollingIntervalSeconds: 0.5,
    onProcessed: (o) => genOutcomes.push(o),
  });

  const userId = randomUUID();
  const accountId = randomUUID();
  const taskId = randomUUID();

  try {
    await db.insert(users).values({
      id: userId,
      username: `compose-worker-${userId.slice(0, 8)}`,
      passwordHash: "not-used-in-worker-test",
    });

    await db.insert(accounts).values({
      id: accountId,
      ownerUserId: userId,
      platform: "xhs",
      platformAccountCode: `xhs-compose-${userId.slice(0, 6)}`,
      nickname: "贵阳报价渲染测试号",
    });

    await db.insert(tasks).values({
      id: taskId,
      ownerUserId: userId,
      platform: "xhs",
      accountId,
      imageMode: "before_after",
      quoteVersion: 1,
      hasPrice: false,
    });

    // Insert 2 quote items, one intentionally NULL amount
    const [item1] = await db
      .insert(taskQuoteItems)
      .values({
        taskId,
        ownerUserId: userId,
        itemName: "卫生间防水涂刷",
        unit: "元/㎡",
        amount: "58",
        scopeNote: "含墙面1.8m闭水试验",
        sortOrder: 0,
      })
      .returning();
    const [item2] = await db
      .insert(taskQuoteItems)
      .values({
        taskId,
        ownerUserId: userId,
        itemName: "地砖铺贴人工",
        unit: "元/㎡",
        amount: null,
        scopeNote: "800x800瓷砖",
        sortOrder: 1,
      })
      .returning();
    assert.ok(item1 && item2);

    const [quoteCardSlot] = await db
      .insert(taskImageSlots)
      .values({
        taskId,
        ownerUserId: userId,
        slotType: "quote_generated",
        sortOrder: 3,
      })
      .returning();
    assert.ok(quoteCardSlot);

    // 1. Unfilled amount MUST reject quote_card render without creating media_assets
    await enqueueImageComposeJob(boss, {
      kind: "quote_card",
      ownerUserId: userId,
      taskId,
      slotId: quoteCardSlot.id,
      expectedQuoteVersion: 1,
      config: QuoteCardRenderConfigSchema.parse({ title: "贵阳局改报价清单" }),
    });
    const rejectedUnfilled = await waitForOutcome(
      composeOutcomes,
      (o) => o.outcome === "rejected" && o.errorCode === "QUOTE_UNFILLED_AMOUNTS",
    );
    assert.equal(rejectedUnfilled.outcome, "rejected");
    const assetsAfterReject = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.slotId, quoteCardSlot.id));
    assert.equal(assetsAfterReject.length, 0);
    console.log("PASS [1/6]: Unfilled quote amount cleanly rejected quote_card render without dirty assets.");

    // 2. Fill amount, bump quote_version -> 2, enqueue real pg-boss quote_card render
    await db
      .update(taskQuoteItems)
      .set({ amount: "72" })
      .where(eq(taskQuoteItems.id, item2.id));
    await db
      .update(tasks)
      .set({ quoteVersion: 2, hasPrice: true })
      .where(eq(tasks.id, taskId));

    await enqueueImageComposeJob(boss, {
      kind: "quote_card",
      ownerUserId: userId,
      taskId,
      slotId: quoteCardSlot.id,
      expectedQuoteVersion: 2,
      config: QuoteCardRenderConfigSchema.parse({
        title: "贵阳老房卫生间局改清单",
        subtitle: "4㎡ 透明分项参考",
        theme: "warm_ivory",
      }),
    });

    const cardSuccess = await waitForOutcome(
      composeOutcomes,
      (o) => o.outcome === "succeeded" && o.boundQuoteVersion === 2,
    );
    assert.equal(cardSuccess.outcome, "succeeded");

    const [cardAssetV2] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, cardSuccess.assetId));
    assert.ok(cardAssetV2);
    assert.equal(cardAssetV2.assetKind, "quote_card");
    assert.equal(cardAssetV2.boundQuoteVersion, 2);
    assert.equal(cardAssetV2.width, 1080);
    assert.equal(cardAssetV2.height, 1440);
    assert.equal(cardAssetV2.fullImageConfirmedAt, null);
    assert.equal(store.has(cardAssetV2.storageKey), true);

    const [slotAfterV2] = await db
      .select()
      .from(taskImageSlots)
      .where(eq(taskImageSlots.id, quoteCardSlot.id));
    assert.equal(slotAfterV2?.selectedAssetId, cardAssetV2.id);
    assert.equal(slotAfterV2?.needsRecheck, true);
    console.log("PASS [2/6]: Real pg-boss rendered 1080x1440 quote_card PNG bound to quoteVersion=2 (unconfirmed).");

    // 3. Simulate price change (quote_version 2 -> 3) -> stale expectedQuoteVersion=2 rejected; re-render V3 succeeds
    await db
      .update(taskQuoteItems)
      .set({ amount: "78" })
      .where(eq(taskQuoteItems.id, item2.id));
    await db.update(tasks).set({ quoteVersion: 3 }).where(eq(tasks.id, taskId));

    await enqueueImageComposeJob(boss, {
      kind: "quote_card",
      ownerUserId: userId,
      taskId,
      slotId: quoteCardSlot.id,
      expectedQuoteVersion: 2,
      config: QuoteCardRenderConfigSchema.parse({ title: "过期版本渲染" }),
    });
    const staleReject = await waitForOutcome(
      composeOutcomes,
      (o) => o.outcome === "rejected" && o.errorCode === "QUOTE_VERSION_MISMATCH",
    );
    assert.equal(staleReject.outcome, "rejected");

    await enqueueImageComposeJob(boss, {
      kind: "quote_card",
      ownerUserId: userId,
      taskId,
      slotId: quoteCardSlot.id,
      expectedQuoteVersion: 3,
      config: QuoteCardRenderConfigSchema.parse({ title: "贵阳老房卫生间局改清单（新版）", theme: "blueprint" }),
    });
    const cardSuccessV3 = await waitForOutcome(
      composeOutcomes,
      (o) => o.outcome === "succeeded" && o.boundQuoteVersion === 3,
    );
    assert.equal(cardSuccessV3.outcome, "succeeded");
    assert.notEqual(cardSuccessV3.assetId, cardAssetV2.id);
    console.log("PASS [3/6]: Quote version drift rejected stale V2 render and produced fresh V3 quote_card.");

    // 4. Render quote_overlay (quote-bound) & collage_cover (spatial, boundQuoteVersion=null)
    const beforePng = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 100, g: 95, b: 90 } },
    })
      .png()
      .toBuffer();
    const afterPng = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 240, g: 238, b: 230 } },
    })
      .png()
      .toBuffer();

    const storedBefore = await store.putValidatedImage({
      ownerUserId: userId,
      taskId,
      assetKind: "before",
      buffer: beforePng,
    });
    const storedAfter = await store.putValidatedImage({
      ownerUserId: userId,
      taskId,
      assetKind: "after",
      buffer: afterPng,
    });

    const [beforeAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId,
        ownerUserId: userId,
        storageKey: storedBefore.storageKey,
        sha256: storedBefore.sha256,
        mimeType: storedBefore.mimeType,
        width: storedBefore.width,
        height: storedBefore.height,
        fileSize: storedBefore.fileSize,
        assetKind: "before",
      })
      .returning();
    const [afterAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId,
        ownerUserId: userId,
        storageKey: storedAfter.storageKey,
        sha256: storedAfter.sha256,
        mimeType: storedAfter.mimeType,
        width: storedAfter.width,
        height: storedAfter.height,
        fileSize: storedAfter.fileSize,
        assetKind: "after",
      })
      .returning();
    assert.ok(beforeAsset && afterAsset);

    const [overlaySlot] = await db
      .insert(taskImageSlots)
      .values({ taskId, ownerUserId: userId, slotType: "after", sortOrder: 2 })
      .returning();
    const [collageSlot] = await db
      .insert(taskImageSlots)
      .values({ taskId, ownerUserId: userId, slotType: "collage_cover", sortOrder: 0, isCover: true })
      .returning();
    assert.ok(overlaySlot && collageSlot);

    await enqueueImageComposeJob(boss, {
      kind: "quote_overlay",
      ownerUserId: userId,
      taskId,
      slotId: overlaySlot.id,
      expectedQuoteVersion: 3,
      config: {
        baseAssetId: afterAsset.id,
        position: "bottom_card",
        title: "本篇参考报价",
      },
    });
    const overlayOutcome = await waitForOutcome(
      composeOutcomes,
      (o) => o.outcome === "succeeded" && o.assetId !== cardSuccess.assetId && o.assetId !== cardSuccessV3.assetId && o.boundQuoteVersion === 3,
    );
    assert.equal(overlayOutcome.outcome, "succeeded");

    await enqueueImageComposeJob(boss, {
      kind: "collage_cover",
      ownerUserId: userId,
      taskId,
      slotId: collageSlot.id,
      config: {
        beforeAssetId: beforeAsset.id,
        afterAssetId: afterAsset.id,
        layout: "split_horizontal",
        beforeLabel: "改造前",
        afterLabel: "改造后",
        headline: "贵阳卫生间翻新前后对比",
      },
    });
    const collageOutcome = await waitForOutcome(
      composeOutcomes,
      (o) => o.outcome === "succeeded" && o.boundQuoteVersion === null,
    );
    assert.equal(collageOutcome.outcome, "succeeded");
    const [collageSlotRow] = await db
      .select()
      .from(taskImageSlots)
      .where(eq(taskImageSlots.id, collageSlot.id));
    assert.equal(collageSlotRow?.needsRecheck, false);
    console.log("PASS [4/6]: Real pg-boss rendered quote_overlay (boundQuoteVersion=3) & collage_cover (spatial, null quoteVersion).");

    // 5. Existing quote image targeted-row edit (quote_edited) via image-generation edits
    const uploadedQuotePng = await sharp({
      create: { width: 900, height: 1200, channels: 3, background: { r: 250, g: 248, b: 240 } },
    })
      .png()
      .toBuffer();
    const storedSourceQuote = await store.putValidatedImage({
      ownerUserId: userId,
      taskId,
      assetKind: "uploaded_quote_source",
      buffer: uploadedQuotePng,
    });
    const [sourceQuoteAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId,
        ownerUserId: userId,
        storageKey: storedSourceQuote.storageKey,
        sha256: storedSourceQuote.sha256,
        mimeType: storedSourceQuote.mimeType,
        width: storedSourceQuote.width,
        height: storedSourceQuote.height,
        fileSize: storedSourceQuote.fileSize,
        assetKind: "uploaded_quote_source",
      })
      .returning();
    assert.ok(sourceQuoteAsset);

    const regions = [
      {
        id: "line-2",
        label: "地砖铺贴人工",
        x: 0.08,
        y: 0.34,
        width: 0.84,
        height: 0.09,
        originalText: "72 元/㎡",
        targetText: "78 元/㎡",
        quoteItemId: item2.id,
      },
    ];
    const [quoteEditSlot] = await db
      .insert(taskImageSlots)
      .values({
        taskId,
        ownerUserId: userId,
        slotType: "quote_edited",
        sortOrder: 4,
        slotVars: {
          quoteEditRegions: regions,
          boundQuoteVersionAtSubmit: 3,
          sourceAssetId: sourceQuoteAsset.id,
        },
        generationEpoch: 1,
      })
      .returning();
    assert.ok(quoteEditSlot);

    const editPrompt = "仅修改地砖铺贴人工为 78 元/㎡，保持其他行文字、数字和排版完全不变";
    const [editAttempt] = await db
      .insert(imageGenerationAttempts)
      .values({
        taskId,
        ownerUserId: userId,
        slotId: quoteEditSlot.id,
        attemptNo: 1,
        idempotencyKey: sha256Hex(`quote-edit-1-${quoteEditSlot.id}`),
        endpointType: "edits",
        modelName: "mock-model",
        promptHash: sha256Hex(editPrompt),
        renderedPrompt: editPrompt,
        refAssetId: sourceQuoteAsset.id,
        slotEpochAtStart: 1,
        status: "queued",
      })
      .returning();
    assert.ok(editAttempt);

    await enqueueImageGenerationJob(boss, {
      attemptId: editAttempt.id,
      ownerUserId: userId,
      taskId,
      slotId: quoteEditSlot.id,
    });

    const editOutcome = await waitForOutcome(
      genOutcomes,
      (o) => o.attemptId === editAttempt.id,
    );
    assert.equal(editOutcome.outcome, "succeeded");

    const [editedAsset] = await db
      .select()
      .from(mediaAssets)
      .where(eq(mediaAssets.id, editOutcome.assetId));
    assert.ok(editedAsset);
    assert.equal(editedAsset.assetKind, "quote_edited");
    assert.equal(editedAsset.boundQuoteVersion, 3);
    assert.equal(editedAsset.fullImageConfirmedAt, null);
    assert.deepEqual(editedAsset.quoteEditRegions, regions);

    const [editSlotAfter] = await db
      .select()
      .from(taskImageSlots)
      .where(eq(taskImageSlots.id, quoteEditSlot.id));
    assert.equal(editSlotAfter?.selectedAssetId, editedAsset.id);
    assert.equal(editSlotAfter?.needsRecheck, true);
    console.log("PASS [5/6]: quote_edited attempt preserved preview-only quoteEditRegions JSON, bound quoteVersion=3, and kept needsRecheck=true.");

    // 6. Mid-flight epoch bump during quote_edited quarantines late edit output as succeeded_stale
    const [staleEditAttempt] = await db
      .insert(imageGenerationAttempts)
      .values({
        taskId,
        ownerUserId: userId,
        slotId: quoteEditSlot.id,
        attemptNo: 2,
        idempotencyKey: sha256Hex(`quote-edit-stale-${quoteEditSlot.id}`),
        endpointType: "edits",
        modelName: "mock-model",
        promptHash: sha256Hex("stale-edit"),
        renderedPrompt: "stale edit prompt",
        refAssetId: sourceQuoteAsset.id,
        slotEpochAtStart: 1,
        status: "queued",
      })
      .returning();
    assert.ok(staleEditAttempt);

    // Bump epoch to 2 before worker processes attempt #2
    await db
      .update(taskImageSlots)
      .set({ generationEpoch: 2 })
      .where(eq(taskImageSlots.id, quoteEditSlot.id));

    await enqueueImageGenerationJob(boss, {
      attemptId: staleEditAttempt.id,
      ownerUserId: userId,
      taskId,
      slotId: quoteEditSlot.id,
    });
    const staleOutcome = await waitForOutcome(
      genOutcomes,
      (o) => o.attemptId === staleEditAttempt.id,
    );
    assert.equal(staleOutcome.outcome, "succeeded_stale");

    const [editSlotFinal] = await db
      .select()
      .from(taskImageSlots)
      .where(eq(taskImageSlots.id, quoteEditSlot.id));
    assert.equal(editSlotFinal?.selectedAssetId, editedAsset.id);
    console.log("PASS [6/6]: Mid-flight epoch bump quarantined late quote_edited result as succeeded_stale.");
    console.log("ALL 6 PG 16 + PG-BOSS QUOTE RENDERING & IMAGE EDIT COMPOSITION CHECKS PASSED.");
  } finally {
    await boss.stop({ graceful: true, timeout: 5_000 });
    await pool.end();
  }
}

run().catch((error) => {
  console.error("FAIL:", error);
  process.exit(1);
});
