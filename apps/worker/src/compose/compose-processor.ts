import {
  type AppDatabase,
  mediaAssets,
  taskImageSlots,
  taskQuoteItems,
  tasks,
} from "@work-image/db";
import type { ImageComposeJobPayload } from "@work-image/shared";
import { and, asc, eq, isNull } from "drizzle-orm";
import type { MediaObjectStore } from "../media/object-storage.js";
import {
  type RenderableQuoteItem,
  renderBeforeAfterCollagePng,
  renderQuoteCardPng,
  renderQuoteOverlayPng,
} from "./quote-card-renderer.js";

export type ComposeJobOutcome =
  | { outcome: "succeeded"; assetId: string; boundQuoteVersion: number | null }
  | { outcome: "rejected"; errorCode: string; detail: string };

async function loadValidatedQuoteItems(
  db: AppDatabase,
  ownerUserId: string,
  taskId: string,
  expectedQuoteVersion: number,
  filterIds?: string[],
): Promise<
  | { ok: true; quoteVersion: number; items: RenderableQuoteItem[] }
  | { ok: false; errorCode: string; detail: string }
> {
  const taskRows = await db
    .select({ id: tasks.id, quoteVersion: tasks.quoteVersion })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
    .limit(1);

  const task = taskRows[0];
  if (!task) {
    return { ok: false, errorCode: "TASK_NOT_FOUND", detail: "Task not found" };
  }
  if (task.quoteVersion !== expectedQuoteVersion) {
    return {
      ok: false,
      errorCode: "QUOTE_VERSION_MISMATCH",
      detail: `Task quoteVersion (${task.quoteVersion}) changed from expected (${expectedQuoteVersion})`,
    };
  }

  const itemRows = await db
    .select()
    .from(taskQuoteItems)
    .where(and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)))
    .orderBy(asc(taskQuoteItems.sortOrder), asc(taskQuoteItems.id));

  const selected =
    filterIds && filterIds.length > 0
      ? itemRows.filter((row) => filterIds.includes(row.id))
      : itemRows;

  if (selected.length === 0) {
    return {
      ok: false,
      errorCode: "QUOTE_ITEMS_EMPTY",
      detail: "No quote items available to render",
    };
  }

  const unfilled = selected.filter((row) => row.amount === null || row.amount.trim() === "");
  if (unfilled.length > 0) {
    return {
      ok: false,
      errorCode: "QUOTE_UNFILLED_AMOUNTS",
      detail: `${unfilled.length} quote item(s) still have empty amount; fill prices before rendering`,
    };
  }

  return {
    ok: true,
    quoteVersion: task.quoteVersion,
    items: selected.map((row) => ({
      id: row.id,
      itemName: row.itemName,
      unit: row.unit,
      amount: row.amount as string,
      scopeNote: row.scopeNote,
    })),
  };
}

/**
 * Execute an `image-compose` job (`quote_card`, `quote_overlay`, `collage_cover`).
 * Quote-bound assets always start unconfirmed (`fullImageConfirmedAt = null`) with `needsRecheck = true`
 * until the operator completes one-shot full-image confirmation (PRD §5.5).
 */
export async function processImageComposeJob(
  db: AppDatabase,
  store: MediaObjectStore,
  payload: ImageComposeJobPayload,
): Promise<ComposeJobOutcome> {
  const slotRows = await db
    .select()
    .from(taskImageSlots)
    .where(
      and(
        eq(taskImageSlots.id, payload.slotId),
        eq(taskImageSlots.taskId, payload.taskId),
        eq(taskImageSlots.ownerUserId, payload.ownerUserId),
      ),
    )
    .limit(1);

  const slot = slotRows[0];
  if (!slot) {
    return { outcome: "rejected", errorCode: "SLOT_NOT_FOUND", detail: "Target image slot not found" };
  }

  if (payload.kind === "quote_card") {
    const loaded = await loadValidatedQuoteItems(
      db,
      payload.ownerUserId,
      payload.taskId,
      payload.expectedQuoteVersion,
    );
    if (!loaded.ok) {
      return { outcome: "rejected", errorCode: loaded.errorCode, detail: loaded.detail };
    }

    const rendered = await renderQuoteCardPng({
      items: loaded.items,
      config: payload.config,
      quoteVersion: loaded.quoteVersion,
    });
    const stored = await store.putValidatedImage({
      ownerUserId: payload.ownerUserId,
      taskId: payload.taskId,
      assetKind: "quote_card",
      buffer: rendered.buffer,
    });

    return commitComposedAsset(db, {
      ownerUserId: payload.ownerUserId,
      taskId: payload.taskId,
      slotId: payload.slotId,
      assetKind: "quote_card",
      stored,
      boundQuoteVersion: loaded.quoteVersion,
      requireConfirmation: true,
    });
  }

  if (payload.kind === "quote_overlay") {
    const loaded = await loadValidatedQuoteItems(
      db,
      payload.ownerUserId,
      payload.taskId,
      payload.expectedQuoteVersion,
      payload.config.quoteItemIds,
    );
    if (!loaded.ok) {
      return { outcome: "rejected", errorCode: loaded.errorCode, detail: loaded.detail };
    }

    const baseRows = await db
      .select({ storageKey: mediaAssets.storageKey })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.id, payload.config.baseAssetId),
          eq(mediaAssets.taskId, payload.taskId),
          eq(mediaAssets.ownerUserId, payload.ownerUserId),
        ),
      )
      .limit(1);
    const baseAsset = baseRows[0];
    if (!baseAsset) {
      return {
        outcome: "rejected",
        errorCode: "BASE_ASSET_NOT_FOUND",
        detail: "Base asset for quote overlay not found in task",
      };
    }

    const { buffer: baseImageBuffer } = await store.getObjectBuffer(baseAsset.storageKey);
    const rendered = await renderQuoteOverlayPng({
      baseImageBuffer,
      items: loaded.items,
      config: payload.config,
      quoteVersion: loaded.quoteVersion,
    });
    const stored = await store.putValidatedImage({
      ownerUserId: payload.ownerUserId,
      taskId: payload.taskId,
      assetKind: "quote_overlay",
      buffer: rendered.buffer,
    });

    return commitComposedAsset(db, {
      ownerUserId: payload.ownerUserId,
      taskId: payload.taskId,
      slotId: payload.slotId,
      assetKind: "quote_overlay",
      stored,
      boundQuoteVersion: loaded.quoteVersion,
      requireConfirmation: true,
    });
  }

  // collage_cover (does NOT bind quoteVersion; purely spatial before/after cover)
  const [beforeRows, afterRows] = await Promise.all([
    db
      .select({ storageKey: mediaAssets.storageKey })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.id, payload.config.beforeAssetId),
          eq(mediaAssets.taskId, payload.taskId),
          eq(mediaAssets.ownerUserId, payload.ownerUserId),
        ),
      )
      .limit(1),
    db
      .select({ storageKey: mediaAssets.storageKey })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.id, payload.config.afterAssetId),
          eq(mediaAssets.taskId, payload.taskId),
          eq(mediaAssets.ownerUserId, payload.ownerUserId),
        ),
      )
      .limit(1),
  ]);

  const beforeAsset = beforeRows[0];
  const afterAsset = afterRows[0];
  if (!beforeAsset || !afterAsset) {
    return {
      outcome: "rejected",
      errorCode: "SOURCE_ASSET_NOT_FOUND",
      detail: "Both beforeAssetId and afterAssetId must exist in the same task",
    };
  }

  const [{ buffer: beforeBuffer }, { buffer: afterBuffer }] = await Promise.all([
    store.getObjectBuffer(beforeAsset.storageKey),
    store.getObjectBuffer(afterAsset.storageKey),
  ]);

  const rendered = await renderBeforeAfterCollagePng({
    beforeBuffer,
    afterBuffer,
    config: payload.config,
  });
  const stored = await store.putValidatedImage({
    ownerUserId: payload.ownerUserId,
    taskId: payload.taskId,
    assetKind: "collage_cover",
    buffer: rendered.buffer,
  });

  return commitComposedAsset(db, {
    ownerUserId: payload.ownerUserId,
    taskId: payload.taskId,
    slotId: payload.slotId,
    assetKind: "collage_cover",
    stored,
    boundQuoteVersion: null,
    requireConfirmation: false,
  });
}

async function commitComposedAsset(
  db: AppDatabase,
  params: {
    ownerUserId: string;
    taskId: string;
    slotId: string;
    assetKind: string;
    stored: {
      storageKey: string;
      sha256: string;
      mimeType: string;
      width: number;
      height: number;
      fileSize: number;
    };
    boundQuoteVersion: number | null;
    requireConfirmation: boolean;
  },
): Promise<ComposeJobOutcome> {
  const now = new Date();
  return db.transaction(async (tx) => {
    const taskRows = await tx
      .select({ quoteVersion: tasks.quoteVersion })
      .from(tasks)
      .where(and(eq(tasks.id, params.taskId), eq(tasks.ownerUserId, params.ownerUserId)))
      .for("update")
      .limit(1);
    const lockedTask = taskRows[0];
    if (!lockedTask) {
      return { outcome: "rejected", errorCode: "TASK_NOT_FOUND", detail: "Task disappeared" };
    }
    if (params.boundQuoteVersion !== null && lockedTask.quoteVersion !== params.boundQuoteVersion) {
      return {
        outcome: "rejected",
        errorCode: "QUOTE_VERSION_MISMATCH",
        detail: `Quote version changed mid-render (${params.boundQuoteVersion} -> ${lockedTask.quoteVersion})`,
      };
    }

    const lockedSlots = await tx
      .select()
      .from(taskImageSlots)
      .where(
        and(
          eq(taskImageSlots.id, params.slotId),
          eq(taskImageSlots.taskId, params.taskId),
          eq(taskImageSlots.ownerUserId, params.ownerUserId),
        ),
      )
      .for("update")
      .limit(1);
    const lockedSlot = lockedSlots[0];
    if (!lockedSlot) {
      return { outcome: "rejected", errorCode: "SLOT_NOT_FOUND", detail: "Slot disappeared" };
    }

    const inserted = await tx
      .insert(mediaAssets)
      .values({
        taskId: params.taskId,
        ownerUserId: params.ownerUserId,
        slotId: params.slotId,
        attemptId: null,
        storageKey: params.stored.storageKey,
        sha256: params.stored.sha256,
        mimeType: params.stored.mimeType,
        width: params.stored.width,
        height: params.stored.height,
        fileSize: params.stored.fileSize,
        assetKind: params.assetKind,
        boundQuoteVersion: params.boundQuoteVersion,
        quoteEditRegions: [],
        fullImageConfirmedAt: null,
        fullImageConfirmedQuoteVersion: null,
      })
      .returning({ id: mediaAssets.id });

    const created = inserted[0];
    if (!created) {
      throw new Error("Failed to insert composed media_assets row");
    }

    await tx
      .update(taskImageSlots)
      .set({
        selectedAssetId: created.id,
        generationEpoch: lockedSlot.generationEpoch + 1,
        needsRecheck: params.requireConfirmation,
        updatedAt: now,
      })
      .where(eq(taskImageSlots.id, lockedSlot.id));

    return {
      outcome: "succeeded",
      assetId: created.id,
      boundQuoteVersion: params.boundQuoteVersion,
    };
  });
}
