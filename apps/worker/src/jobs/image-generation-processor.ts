import {
  type AppDatabase,
  imageGenerationAttempts,
  mediaAssets,
  taskImageSlots,
  tasks,
} from "@work-image/db";
import { QuoteEditRegionSchema } from "@work-image/shared";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { type ImageRelayAdapter, ImageRelayError } from "../relay/adapter.js";

export type ProcessAttemptOutcome =
  | { outcome: "skipped"; attemptId: string }
  | { outcome: "succeeded"; attemptId: string; assetId: string }
  | { outcome: "succeeded_stale"; attemptId: string; assetId: string }
  | { outcome: "uncertain_timeout"; attemptId: string; errorCode: string }
  | { outcome: "failed"; attemptId: string; errorCode: string };

/**
 * Execute a queued `image_generation_attempts` row through `ImageRelayAdapter` with strict
 * `generation_epoch` late-result quarantine (technical spec §2.5).
 */
export async function processImageGenerationAttempt(
  db: AppDatabase,
  adapter: ImageRelayAdapter,
  attemptId: string,
): Promise<ProcessAttemptOutcome> {
  // 1. Atomically claim queued -> running so duplicate deliveries never double-invoke relay
  const claimedRows = await db
    .update(imageGenerationAttempts)
    .set({ status: "running" })
    .where(
      and(
        eq(imageGenerationAttempts.id, attemptId),
        eq(imageGenerationAttempts.status, "queued"),
      ),
    )
    .returning();

  const attempt = claimedRows[0];
  if (!attempt) {
    return { outcome: "skipped", attemptId };
  }

  const slotRows = await db
    .select({ slotType: taskImageSlots.slotType })
    .from(taskImageSlots)
    .where(
      and(
        eq(taskImageSlots.id, attempt.slotId),
        eq(taskImageSlots.taskId, attempt.taskId),
        eq(taskImageSlots.ownerUserId, attempt.ownerUserId),
      ),
    )
    .limit(1);

  const slotInfo = slotRows[0];
  if (!slotInfo) {
    await db
      .update(imageGenerationAttempts)
      .set({ status: "failed", errorCode: "SLOT_NOT_FOUND", finishedAt: new Date() })
      .where(eq(imageGenerationAttempts.id, attempt.id));
    return { outcome: "failed", attemptId: attempt.id, errorCode: "SLOT_NOT_FOUND" };
  }

  const modelName = attempt.modelName?.trim() || "default";
  const execCtx = {
    ownerUserId: attempt.ownerUserId,
    taskId: attempt.taskId,
    assetKind: slotInfo.slotType,
  };

  let relayResult;
  try {
    if (attempt.endpointType === "edits") {
      if (!attempt.refAssetId) {
        throw new ImageRelayError("RELAY_CONFIG_ERROR", "edits attempt is missing refAssetId");
      }
      const refAssetRows = await db
        .select({ storageKey: mediaAssets.storageKey })
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.id, attempt.refAssetId),
            eq(mediaAssets.ownerUserId, attempt.ownerUserId),
          ),
        )
        .limit(1);
      const refAsset = refAssetRows[0];
      if (!refAsset) {
        throw new ImageRelayError("STORAGE_ERROR", "Reference media asset not found in DB");
      }
      relayResult = await adapter.editImage(
        {
          prompt: attempt.renderedPrompt,
          model: modelName,
          refStorageKey: refAsset.storageKey,
        },
        execCtx,
      );
    } else {
      relayResult = await adapter.generateImage(
        {
          prompt: attempt.renderedPrompt,
          model: modelName,
        },
        execCtx,
      );
    }
  } catch (error) {
    const errorCode =
      error instanceof ImageRelayError ? error.code : "RELAY_HTTP_ERROR";
    const finalStatus = errorCode === "RELAY_TIMEOUT_UNCERTAIN" ? "uncertain_timeout" : "failed";

    await db
      .update(imageGenerationAttempts)
      .set({
        status: finalStatus,
        errorCode,
        finishedAt: new Date(),
      })
      .where(eq(imageGenerationAttempts.id, attempt.id));

    return finalStatus === "uncertain_timeout"
      ? { outcome: "uncertain_timeout", attemptId: attempt.id, errorCode }
      : { outcome: "failed", attemptId: attempt.id, errorCode };
  }

  // 2. Commit validated asset + enforce generation_epoch late-result isolation under row lock
  const now = new Date();
  return db.transaction(async (tx) => {
    const lockedSlots = await tx
      .select()
      .from(taskImageSlots)
      .where(
        and(
          eq(taskImageSlots.id, attempt.slotId),
          eq(taskImageSlots.taskId, attempt.taskId),
          eq(taskImageSlots.ownerUserId, attempt.ownerUserId),
        ),
      )
      .for("update")
      .limit(1);

    const lockedSlot = lockedSlots[0];
    if (!lockedSlot) {
      throw new Error(`Slot ${attempt.slotId} disappeared during attempt commit`);
    }

    const isQuoteEditedSlot = lockedSlot.slotType === "quote_edited";
    let boundQuoteVersion: number | null = null;
    let quoteEditRegions: unknown[] = [];

    if (isQuoteEditedSlot) {
      const slotVars = (lockedSlot.slotVars ?? {}) as Record<string, unknown>;
      const parsedRegions = z.array(QuoteEditRegionSchema).safeParse(slotVars.quoteEditRegions);
      if (parsedRegions.success) {
        quoteEditRegions = parsedRegions.data;
      }
      const rawBoundVer = slotVars.boundQuoteVersionAtSubmit;
      if (typeof rawBoundVer === "number" && Number.isInteger(rawBoundVer) && rawBoundVer > 0) {
        boundQuoteVersion = rawBoundVer;
      } else {
        const taskRows = await tx
          .select({ quoteVersion: tasks.quoteVersion })
          .from(tasks)
          .where(and(eq(tasks.id, attempt.taskId), eq(tasks.ownerUserId, attempt.ownerUserId)))
          .limit(1);
        boundQuoteVersion = taskRows[0]?.quoteVersion ?? 1;
      }
    }

    const insertedAssets = await tx
      .insert(mediaAssets)
      .values({
        taskId: attempt.taskId,
        ownerUserId: attempt.ownerUserId,
        slotId: attempt.slotId,
        attemptId: attempt.id,
        storageKey: relayResult.asset.storageKey,
        sha256: relayResult.asset.sha256,
        mimeType: relayResult.asset.mimeType,
        width: relayResult.asset.width,
        height: relayResult.asset.height,
        fileSize: relayResult.asset.fileSize,
        assetKind: lockedSlot.slotType,
        boundQuoteVersion,
        quoteEditRegions,
        fullImageConfirmedAt: null,
        fullImageConfirmedQuoteVersion: null,
      })
      .returning({ id: mediaAssets.id });

    const createdAsset = insertedAssets[0];
    if (!createdAsset) {
      throw new Error("Failed to insert media_assets row for image attempt");
    }

    const isStaleEpoch = attempt.slotEpochAtStart !== lockedSlot.generationEpoch;
    const finalStatus = isStaleEpoch ? "succeeded_stale" : "succeeded";

    await tx
      .update(imageGenerationAttempts)
      .set({
        status: finalStatus,
        relayJobId: relayResult.relayJobId,
        finishedAt: now,
      })
      .where(eq(imageGenerationAttempts.id, attempt.id));

    // Fresh result: auto-select ONLY if slot does not yet have a selected asset.
    // For quote_edited slots, needsRecheck MUST stay true until explicit full-image confirmation (PRD §5.5).
    // Stale result (epoch mismatch): NEVER touch slot.selectedAssetId!
    if (!isStaleEpoch && lockedSlot.selectedAssetId === null) {
      await tx
        .update(taskImageSlots)
        .set({
          selectedAssetId: createdAsset.id,
          needsRecheck: isQuoteEditedSlot ? true : false,
          updatedAt: now,
        })
        .where(eq(taskImageSlots.id, lockedSlot.id));
    }

    return {
      outcome: finalStatus,
      attemptId: attempt.id,
      assetId: createdAsset.id,
    };
  });
}
