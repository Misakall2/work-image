import { createHash } from "node:crypto";
import {
  type AppDatabase,
  imageGenerationAttempts,
  mediaAssets,
  taskImageSlots,
  taskQuoteItems,
  tasks,
} from "@work-image/db";
import {
  ADR_0001_QUOTE_EDIT_NOTICE,
  type AllowedImageMime,
  type ConfirmFullImageRequest,
  type CreateImageSlotRequest,
  type ImageAttemptEndpointType,
  type ImageAttemptStatus,
  type ImageComposeJobPayload,
  type ImageGenerationAttemptResponse,
  type ImageGenerationAttemptSummary,
  type ImageGenerationJobPayload,
  type ImageSlotType,
  type MediaAssetSummary,
  type QuoteEditRegion,
  QuoteEditRegionSchema,
  type RenderCollageCoverRequest,
  type RenderQuoteCardRequest,
  type RenderQuoteOverlayRequest,
  type SelectSlotAssetRequest,
  type SubmitImageAttemptRequest,
  type SubmitQuoteEditRequest,
  type TaskImageSlot,
  type UpdateImageSlotRequest,
  type UploadTaskMediaRequest,
} from "@work-image/shared";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";
import { type ApiMediaStore, InMemoryApiMediaStore } from "./media-store.js";

type SlotRow = typeof taskImageSlots.$inferSelect;
type AttemptRow = typeof imageGenerationAttempts.$inferSelect;
type AssetRow = typeof mediaAssets.$inferSelect;

export type EnqueueImageJobFn = (payload: ImageGenerationJobPayload) => Promise<void>;
export type EnqueueComposeJobFn = (payload: ImageComposeJobPayload) => Promise<void>;

export function computePromptHash(renderedPrompt: string): string {
  return createHash("sha256").update(renderedPrompt, "utf8").digest("hex");
}

/**
 * Exact global unique idempotency key per technical spec §2.5:
 * `sha256(task_id | slot_id | prompt_hash | COALESCE(ref_asset_id, 'none') | slot_epoch_at_start | attempt_no)`
 */
export function computeAttemptIdempotencyKey(params: {
  taskId: string;
  slotId: string;
  promptHash: string;
  refAssetId: string | null;
  slotEpochAtStart: number;
  attemptNo: number;
}): string {
  const raw = [
    params.taskId,
    params.slotId,
    params.promptHash,
    params.refAssetId ?? "none",
    String(params.slotEpochAtStart),
    String(params.attemptNo),
  ].join("|");
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as { code?: string; cause?: { code?: string } };
  return err.code ?? err.cause?.code;
}

function mapAssetRow(row: AssetRow): MediaAssetSummary {
  const parsedRegions = z.array(QuoteEditRegionSchema).safeParse(row.quoteEditRegions);
  return {
    id: row.id,
    taskId: row.taskId,
    slotId: row.slotId,
    attemptId: row.attemptId,
    storageKey: row.storageKey,
    sha256: row.sha256.trim(),
    mimeType: row.mimeType as AllowedImageMime,
    width: row.width,
    height: row.height,
    fileSize: row.fileSize,
    assetKind: row.assetKind,
    boundQuoteVersion: row.boundQuoteVersion,
    quoteEditRegions: parsedRegions.success ? parsedRegions.data : [],
    fullImageConfirmedAt: row.fullImageConfirmedAt ? row.fullImageConfirmedAt.toISOString() : null,
    fullImageConfirmedQuoteVersion: row.fullImageConfirmedQuoteVersion,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAttemptRow(row: AttemptRow): ImageGenerationAttemptSummary {
  return {
    id: row.id,
    taskId: row.taskId,
    slotId: row.slotId,
    attemptNo: row.attemptNo,
    idempotencyKey: row.idempotencyKey.trim(),
    endpointType: row.endpointType as ImageAttemptEndpointType,
    modelName: row.modelName,
    promptHash: row.promptHash.trim(),
    renderedPrompt: row.renderedPrompt,
    refAssetId: row.refAssetId,
    slotEpochAtStart: row.slotEpochAtStart,
    relayJobId: row.relayJobId,
    status: row.status as ImageAttemptStatus,
    errorCode: row.errorCode,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

function mapSlotRow(
  row: SlotRow,
  attempts: ImageGenerationAttemptSummary[],
  assets: MediaAssetSummary[],
): TaskImageSlot {
  return {
    id: row.id,
    taskId: row.taskId,
    slotType: row.slotType as ImageSlotType,
    sortOrder: row.sortOrder,
    isCover: row.isCover,
    paragraphRef: row.paragraphRef,
    visualDesc: row.visualDesc,
    cameraShot: row.cameraShot,
    promptTemplateVersionId: row.promptTemplateVersionId,
    slotVars: row.slotVars ?? {},
    renderedPrompt: row.renderedPrompt,
    selectedAssetId: row.selectedAssetId,
    parentSlotId: row.parentSlotId,
    sharedFromAssetId: row.sharedFromAssetId,
    generationEpoch: row.generationEpoch,
    needsRecheck: row.needsRecheck,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    attempts,
    assets,
  };
}

export class ImageSlotsService {
  private readonly mediaStore: ApiMediaStore;

  constructor(
    private readonly db: AppDatabase,
    private readonly enqueueJob?: EnqueueImageJobFn,
    private readonly enqueueComposeJob?: EnqueueComposeJobFn,
    mediaStore?: ApiMediaStore,
  ) {
    this.mediaStore = mediaStore ?? new InMemoryApiMediaStore();
  }

  private async ensureTaskOwned(ownerUserId: string, taskId: string): Promise<void> {
    const rows = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);
    if (!rows[0]) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }
  }

  async listSlots(ownerUserId: string, taskId: string): Promise<TaskImageSlot[]> {
    await this.ensureTaskOwned(ownerUserId, taskId);

    const slotRows = await this.db
      .select()
      .from(taskImageSlots)
      .where(and(eq(taskImageSlots.taskId, taskId), eq(taskImageSlots.ownerUserId, ownerUserId)))
      .orderBy(asc(taskImageSlots.sortOrder), asc(taskImageSlots.createdAt));

    if (slotRows.length === 0) return [];
    const slotIds = slotRows.map((s) => s.id);

    const [attemptRows, assetRows] = await Promise.all([
      this.db
        .select()
        .from(imageGenerationAttempts)
        .where(
          and(
            eq(imageGenerationAttempts.taskId, taskId),
            eq(imageGenerationAttempts.ownerUserId, ownerUserId),
            inArray(imageGenerationAttempts.slotId, slotIds),
          ),
        )
        .orderBy(desc(imageGenerationAttempts.attemptNo)),
      this.db
        .select()
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.taskId, taskId),
            eq(mediaAssets.ownerUserId, ownerUserId),
            inArray(mediaAssets.slotId, slotIds),
          ),
        )
        .orderBy(desc(mediaAssets.createdAt)),
    ]);

    const attemptsBySlot = new Map<string, ImageGenerationAttemptSummary[]>();
    for (const row of attemptRows) {
      const list = attemptsBySlot.get(row.slotId) ?? [];
      list.push(mapAttemptRow(row));
      attemptsBySlot.set(row.slotId, list);
    }

    const assetsBySlot = new Map<string, MediaAssetSummary[]>();
    for (const row of assetRows) {
      if (!row.slotId) continue;
      const list = assetsBySlot.get(row.slotId) ?? [];
      list.push(mapAssetRow(row));
      assetsBySlot.set(row.slotId, list);
    }

    return slotRows.map((slot) =>
      mapSlotRow(slot, attemptsBySlot.get(slot.id) ?? [], assetsBySlot.get(slot.id) ?? []),
    );
  }

  async getSlotDetail(ownerUserId: string, taskId: string, slotId: string): Promise<TaskImageSlot> {
    const slots = await this.listSlots(ownerUserId, taskId);
    const found = slots.find((s) => s.id === slotId);
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
    }
    return found;
  }

  async createSlot(
    ownerUserId: string,
    taskId: string,
    input: CreateImageSlotRequest,
  ): Promise<TaskImageSlot> {
    const slotId = await this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .limit(1);
      if (!taskRows[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      if (input.parentSlotId) {
        const parentRows = await tx
          .select({ id: taskImageSlots.id })
          .from(taskImageSlots)
          .where(
            and(
              eq(taskImageSlots.id, input.parentSlotId),
              eq(taskImageSlots.taskId, taskId),
              eq(taskImageSlots.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);
        if (!parentRows[0]) {
          throw new AppContractError(404, "NOT_FOUND", "Parent image slot not found in this task");
        }
      }

      let sortOrder = input.sortOrder;
      if (sortOrder === undefined) {
        const existing = await tx
          .select({ sortOrder: taskImageSlots.sortOrder })
          .from(taskImageSlots)
          .where(and(eq(taskImageSlots.taskId, taskId), eq(taskImageSlots.ownerUserId, ownerUserId)));
        sortOrder = existing.reduce((max, r) => Math.max(max, r.sortOrder), -1) + 1;
      }

      const inserted = await tx
        .insert(taskImageSlots)
        .values({
          taskId,
          ownerUserId,
          slotType: input.slotType,
          sortOrder,
          isCover: input.isCover,
          paragraphRef: input.paragraphRef ?? null,
          visualDesc: input.visualDesc ?? null,
          cameraShot: input.cameraShot ?? null,
          promptTemplateVersionId: input.promptTemplateVersionId ?? null,
          slotVars: input.slotVars,
          renderedPrompt: input.renderedPrompt ?? null,
          parentSlotId: input.parentSlotId ?? null,
          generationEpoch: 1,
          needsRecheck: false,
        })
        .returning({ id: taskImageSlots.id });

      const created = inserted[0];
      if (!created) throw new Error("Failed to insert task image slot");
      return created.id;
    });

    return this.getSlotDetail(ownerUserId, taskId, slotId);
  }

  async updateSlot(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    patch: UpdateImageSlotRequest,
  ): Promise<TaskImageSlot> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const slotRows = await tx
        .select()
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);

      const slot = slotRows[0];
      if (!slot) {
        throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
      }

      const promptOrInputsChanged =
        (patch.renderedPrompt !== undefined && patch.renderedPrompt !== slot.renderedPrompt) ||
        (patch.visualDesc !== undefined && patch.visualDesc !== slot.visualDesc) ||
        (patch.cameraShot !== undefined && patch.cameraShot !== slot.cameraShot) ||
        patch.slotVars !== undefined ||
        (patch.promptTemplateVersionId !== undefined &&
          patch.promptTemplateVersionId !== slot.promptTemplateVersionId);

      const updateValues: Partial<typeof taskImageSlots.$inferInsert> = {
        updatedAt: now,
      };
      if (patch.sortOrder !== undefined) updateValues.sortOrder = patch.sortOrder;
      if (patch.isCover !== undefined) updateValues.isCover = patch.isCover;
      if (patch.paragraphRef !== undefined) updateValues.paragraphRef = patch.paragraphRef;
      if (patch.visualDesc !== undefined) updateValues.visualDesc = patch.visualDesc;
      if (patch.cameraShot !== undefined) updateValues.cameraShot = patch.cameraShot;
      if (patch.promptTemplateVersionId !== undefined) {
        updateValues.promptTemplateVersionId = patch.promptTemplateVersionId;
      }
      if (patch.slotVars !== undefined) updateValues.slotVars = patch.slotVars;
      if (patch.renderedPrompt !== undefined) updateValues.renderedPrompt = patch.renderedPrompt;

      // Per technical spec §2.5: changing prompt/material bumps generation_epoch so late old responses become succeeded_stale
      if (promptOrInputsChanged) {
        updateValues.generationEpoch = slot.generationEpoch + 1;
      }

      await tx
        .update(taskImageSlots)
        .set(updateValues)
        .where(and(eq(taskImageSlots.id, slotId), eq(taskImageSlots.ownerUserId, ownerUserId)));
    });

    return this.getSlotDetail(ownerUserId, taskId, slotId);
  }

  async selectAsset(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    input: SelectSlotAssetRequest,
  ): Promise<TaskImageSlot> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const slotRows = await tx
        .select()
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);

      const slot = slotRows[0];
      if (!slot) {
        throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
      }

      const assetRows = await tx
        .select({ id: mediaAssets.id })
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.id, input.assetId),
            eq(mediaAssets.taskId, taskId),
            eq(mediaAssets.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);

      if (!assetRows[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Media asset not found in this task");
      }

      const switchedAsset = slot.selectedAssetId !== null && slot.selectedAssetId !== input.assetId;
      await tx
        .update(taskImageSlots)
        .set({
          selectedAssetId: input.assetId,
          needsRecheck: false,
          generationEpoch: switchedAsset ? slot.generationEpoch + 1 : slot.generationEpoch,
          updatedAt: now,
        })
        .where(and(eq(taskImageSlots.id, slotId), eq(taskImageSlots.ownerUserId, ownerUserId)));

      // Per PRD §4 & Tech Spec §3.2C: switching a parent (before) photo bumps child slots' generation_epoch and flags needs_recheck=true
      if (switchedAsset) {
        await tx
          .update(taskImageSlots)
          .set({
            generationEpoch: sql`${taskImageSlots.generationEpoch} + 1`,
            needsRecheck: true,
            updatedAt: now,
          })
          .where(
            and(
              eq(taskImageSlots.parentSlotId, slotId),
              eq(taskImageSlots.taskId, taskId),
              eq(taskImageSlots.ownerUserId, ownerUserId),
            ),
          );
      }
    });

    return this.getSlotDetail(ownerUserId, taskId, slotId);
  }

  /**
   * Idempotent attempt submission per technical spec §2.5 & §2.9:
   * - Reuses active (queued/running) attempt on double-click / multi-tab / refresh (HTTP 200, reused=true)
   * - Guards uncertain_timeout behind explicit `forceNewAttempt: true` (HTTP 200, requiresManualRetryConfirm=true)
   * - Creates new attempt with next attempt_no on fresh / failed / explicitly confirmed retry (HTTP 202, reused=false)
   */
  async submitAttempt(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    input: SubmitImageAttemptRequest,
    requestId: string,
  ): Promise<{ statusCode: 200 | 202; body: ImageGenerationAttemptResponse }> {
    const txOutcome = await this.db.transaction(async (tx) => {
      const slotRows = await tx
        .select()
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);

      const slot = slotRows[0];
      if (!slot) {
        throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
      }

      const renderedPrompt = (input.renderedPrompt ?? slot.renderedPrompt ?? "").trim();
      if (!renderedPrompt) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Slot renderedPrompt is empty; provide renderedPrompt before submitting generation",
        );
      }

      const refAssetId = input.refAssetId ?? null;
      if (refAssetId) {
        const refRows = await tx
          .select({ id: mediaAssets.id })
          .from(mediaAssets)
          .where(and(eq(mediaAssets.id, refAssetId), eq(mediaAssets.ownerUserId, ownerUserId)))
          .limit(1);
        if (!refRows[0]) {
          throw new AppContractError(404, "NOT_FOUND", "Reference media asset not found");
        }
      }

      const promptHash = computePromptHash(renderedPrompt);
      const slotEpochAtStart = slot.generationEpoch;

      // Look up existing attempts with exact same (slot, promptHash, refAssetId, epoch) signature
      const refFilter = refAssetId
        ? eq(imageGenerationAttempts.refAssetId, refAssetId)
        : isNull(imageGenerationAttempts.refAssetId);

      const matchingAttempts = await tx
        .select()
        .from(imageGenerationAttempts)
        .where(
          and(
            eq(imageGenerationAttempts.taskId, taskId),
            eq(imageGenerationAttempts.slotId, slotId),
            eq(imageGenerationAttempts.ownerUserId, ownerUserId),
            eq(imageGenerationAttempts.promptHash, promptHash),
            eq(imageGenerationAttempts.slotEpochAtStart, slotEpochAtStart),
            refFilter,
          ),
        )
        .orderBy(desc(imageGenerationAttempts.attemptNo));

      // 1. Active in-flight attempt -> idempotent reuse (200 OK, reused: true)
      const activeAttempt = matchingAttempts.find(
        (a) => a.status === "queued" || a.status === "running",
      );
      if (activeAttempt) {
        return {
          statusCode: 200 as const,
          reused: true,
          attempt: activeAttempt,
          needsEnqueue: false,
        };
      }

      // 2. Latest matching attempt is uncertain_timeout without explicit forceNewAttempt -> block blind retry!
      const latestMatching = matchingAttempts[0];
      if (latestMatching?.status === "uncertain_timeout" && !input.forceNewAttempt) {
        return {
          statusCode: 200 as const,
          reused: true,
          attempt: latestMatching,
          needsEnqueue: false,
        };
      }

      // 3. Allocate attempt_no = MAX(attempt_no) + 1 across the slot and insert queued row
      const maxRows = await tx
        .select({
          maxNo: sql<number>`COALESCE(MAX(${imageGenerationAttempts.attemptNo}), 0)`,
        })
        .from(imageGenerationAttempts)
        .where(
          and(
            eq(imageGenerationAttempts.taskId, taskId),
            eq(imageGenerationAttempts.slotId, slotId),
            eq(imageGenerationAttempts.ownerUserId, ownerUserId),
          ),
        );
      const nextAttemptNo = Number(maxRows[0]?.maxNo ?? 0) + 1;
      const idempotencyKey = computeAttemptIdempotencyKey({
        taskId,
        slotId,
        promptHash,
        refAssetId,
        slotEpochAtStart,
        attemptNo: nextAttemptNo,
      });

      try {
        const inserted = await tx
          .insert(imageGenerationAttempts)
          .values({
            taskId,
            ownerUserId,
            slotId,
            attemptNo: nextAttemptNo,
            idempotencyKey,
            endpointType: input.endpointType,
            modelName: input.modelName,
            promptHash,
            renderedPrompt,
            refAssetId,
            slotEpochAtStart,
            status: "queued",
          })
          .returning();

        const created = inserted[0];
        if (!created) throw new Error("Failed to insert image generation attempt");

        return {
          statusCode: 202 as const,
          reused: false,
          attempt: created,
          needsEnqueue: true,
        };
      } catch (error) {
        // Fallback race protection if uq_active_image_attempt fires under high concurrency
        if (getPgErrorCode(error) === "23505") {
          const racedRows = await tx
            .select()
            .from(imageGenerationAttempts)
            .where(
              and(
                eq(imageGenerationAttempts.taskId, taskId),
                eq(imageGenerationAttempts.slotId, slotId),
                eq(imageGenerationAttempts.ownerUserId, ownerUserId),
                eq(imageGenerationAttempts.promptHash, promptHash),
                eq(imageGenerationAttempts.slotEpochAtStart, slotEpochAtStart),
                refFilter,
                inArray(imageGenerationAttempts.status, ["queued", "running"]),
              ),
            )
            .limit(1);
          if (racedRows[0]) {
            return {
              statusCode: 200 as const,
              reused: true,
              attempt: racedRows[0],
              needsEnqueue: false,
            };
          }
        }
        throw error;
      }
    });

    if (txOutcome.needsEnqueue && this.enqueueJob) {
      await this.enqueueJob({
        attemptId: txOutcome.attempt.id,
        ownerUserId,
        taskId,
        slotId,
      });
    }

    const status = txOutcome.attempt.status as ImageAttemptStatus;
    return {
      statusCode: txOutcome.statusCode,
      body: {
        requestId,
        attemptId: txOutcome.attempt.id,
        taskId: txOutcome.attempt.taskId,
        slotId: txOutcome.attempt.slotId,
        attemptNo: txOutcome.attempt.attemptNo,
        idempotencyKey: txOutcome.attempt.idempotencyKey.trim(),
        reused: txOutcome.reused,
        status,
        slotEpochAtStart: txOutcome.attempt.slotEpochAtStart,
        supportsJobQuery: false,
        requiresManualRetryConfirm: status === "uncertain_timeout",
      },
    };
  }

  async uploadMedia(
    ownerUserId: string,
    taskId: string,
    input: UploadTaskMediaRequest,
  ): Promise<MediaAssetSummary> {
    await this.ensureTaskOwned(ownerUserId, taskId);

    if (input.slotId) {
      const slotRows = await this.db
        .select({ id: taskImageSlots.id })
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, input.slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      if (!slotRows[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Target image slot not found");
      }
    }

    const cleanBase64 = input.base64Data.replace(/^data:[^;]+;base64,/, "").trim();
    const buffer = Buffer.from(cleanBase64, "base64");
    const stored = await this.mediaStore.putValidatedImage({
      ownerUserId,
      taskId,
      assetKind: input.assetKind,
      buffer,
    });

    const inserted = await this.db
      .insert(mediaAssets)
      .values({
        taskId,
        ownerUserId,
        slotId: input.slotId ?? null,
        attemptId: null,
        storageKey: stored.storageKey,
        sha256: stored.sha256,
        mimeType: stored.mimeType,
        width: stored.width,
        height: stored.height,
        fileSize: stored.fileSize,
        assetKind: input.assetKind,
        boundQuoteVersion: null,
        quoteEditRegions: [],
        fullImageConfirmedAt: null,
        fullImageConfirmedQuoteVersion: null,
      })
      .returning();

    const created = inserted[0];
    if (!created) {
      throw new Error("Failed to insert uploaded media_assets row");
    }
    return mapAssetRow(created);
  }

  async getMediaContent(
    ownerUserId: string,
    taskId: string,
    assetId: string,
  ): Promise<{ buffer: Buffer; mimeType: AllowedImageMime; sha256: string }> {
    const rows = await this.db
      .select()
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.id, assetId),
          eq(mediaAssets.taskId, taskId),
          eq(mediaAssets.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);

    const asset = rows[0];
    if (!asset) {
      throw new AppContractError(404, "NOT_FOUND", "Media asset not found");
    }

    const { buffer } = await this.mediaStore.getObjectBuffer(asset.storageKey);
    return {
      buffer,
      mimeType: asset.mimeType as AllowedImageMime,
      sha256: asset.sha256.trim(),
    };
  }

  private async verifyQuotesReadyForCompose(
    ownerUserId: string,
    taskId: string,
    expectedQuoteVersion?: number,
  ): Promise<number> {
    const taskRows = await this.db
      .select({ id: tasks.id, quoteVersion: tasks.quoteVersion })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);
    const task = taskRows[0];
    if (!task) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }
    if (expectedQuoteVersion !== undefined && task.quoteVersion !== expectedQuoteVersion) {
      throw new AppContractError(
        409,
        "CONFLICT",
        `Quote version mismatch: expected ${expectedQuoteVersion}, current is ${task.quoteVersion}`,
      );
    }

    const items = await this.db
      .select({ amount: taskQuoteItems.amount })
      .from(taskQuoteItems)
      .where(and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)));

    if (items.length === 0) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        "Add at least one quote item before rendering quote visuals",
      );
    }
    const unfilledCount = items.filter((item) => item.amount === null || item.amount.trim() === "").length;
    if (unfilledCount > 0) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `${unfilledCount} quote item(s) still have empty amount; fill all prices before rendering`,
      );
    }
    return task.quoteVersion;
  }

  async renderQuoteCard(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    input: RenderQuoteCardRequest,
  ): Promise<{ slot: TaskImageSlot; quoteVersion: number; queued: boolean }> {
    const quoteVersion = await this.verifyQuotesReadyForCompose(
      ownerUserId,
      taskId,
      input.expectedQuoteVersion,
    );

    const now = new Date();
    await this.db.transaction(async (tx) => {
      const slotRows = await tx
        .select()
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);
      const slot = slotRows[0];
      if (!slot) {
        throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
      }
      if (slot.slotType !== "quote_generated") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `Slot type ${slot.slotType} cannot render quote_card (expected quote_generated)`,
        );
      }

      await tx
        .update(taskImageSlots)
        .set({
          slotVars: {
            ...(slot.slotVars ?? {}),
            quoteCardConfig: input.config,
            requestedQuoteVersion: quoteVersion,
          },
          generationEpoch: slot.generationEpoch + 1,
          updatedAt: now,
        })
        .where(eq(taskImageSlots.id, slot.id));
    });

    if (this.enqueueComposeJob) {
      await this.enqueueComposeJob({
        kind: "quote_card",
        ownerUserId,
        taskId,
        slotId,
        expectedQuoteVersion: quoteVersion,
        config: input.config,
      });
    }

    const slot = await this.getSlotDetail(ownerUserId, taskId, slotId);
    return { slot, quoteVersion, queued: true };
  }

  async renderQuoteOverlay(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    input: RenderQuoteOverlayRequest,
  ): Promise<{ slot: TaskImageSlot; quoteVersion: number; queued: boolean }> {
    const quoteVersion = await this.verifyQuotesReadyForCompose(
      ownerUserId,
      taskId,
      input.expectedQuoteVersion,
    );

    const baseRows = await this.db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.id, input.config.baseAssetId),
          eq(mediaAssets.taskId, taskId),
          eq(mediaAssets.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (!baseRows[0]) {
      throw new AppContractError(404, "NOT_FOUND", "Base media asset not found in this task");
    }

    const now = new Date();
    await this.db.transaction(async (tx) => {
      const slotRows = await tx
        .select()
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);
      const slot = slotRows[0];
      if (!slot) {
        throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
      }

      await tx
        .update(taskImageSlots)
        .set({
          slotVars: {
            ...(slot.slotVars ?? {}),
            quoteOverlayConfig: input.config,
            requestedQuoteVersion: quoteVersion,
          },
          generationEpoch: slot.generationEpoch + 1,
          updatedAt: now,
        })
        .where(eq(taskImageSlots.id, slot.id));
    });

    if (this.enqueueComposeJob) {
      await this.enqueueComposeJob({
        kind: "quote_overlay",
        ownerUserId,
        taskId,
        slotId,
        expectedQuoteVersion: quoteVersion,
        config: input.config,
      });
    }

    const slot = await this.getSlotDetail(ownerUserId, taskId, slotId);
    return { slot, quoteVersion, queued: true };
  }

  async renderCollageCover(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    input: RenderCollageCoverRequest,
  ): Promise<{ slot: TaskImageSlot; queued: boolean }> {
    await this.ensureTaskOwned(ownerUserId, taskId);

    const assetRows = await this.db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.taskId, taskId),
          eq(mediaAssets.ownerUserId, ownerUserId),
          inArray(mediaAssets.id, [input.config.beforeAssetId, input.config.afterAssetId]),
        ),
      );
    const foundIds = new Set(assetRows.map((r) => r.id));
    if (!foundIds.has(input.config.beforeAssetId) || !foundIds.has(input.config.afterAssetId)) {
      throw new AppContractError(
        404,
        "NOT_FOUND",
        "Both beforeAssetId and afterAssetId must exist in this task",
      );
    }

    const now = new Date();
    await this.db.transaction(async (tx) => {
      const slotRows = await tx
        .select()
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);
      const slot = slotRows[0];
      if (!slot) {
        throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
      }
      if (slot.slotType !== "collage_cover") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `Slot type ${slot.slotType} cannot render collage_cover`,
        );
      }

      await tx
        .update(taskImageSlots)
        .set({
          slotVars: {
            ...(slot.slotVars ?? {}),
            collageCoverConfig: input.config,
          },
          generationEpoch: slot.generationEpoch + 1,
          updatedAt: now,
        })
        .where(eq(taskImageSlots.id, slot.id));
    });

    if (this.enqueueComposeJob) {
      await this.enqueueComposeJob({
        kind: "collage_cover",
        ownerUserId,
        taskId,
        slotId,
        config: input.config,
      });
    }

    const slot = await this.getSlotDetail(ownerUserId, taskId, slotId);
    return { slot, queued: true };
  }

  async submitQuoteEdit(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    input: SubmitQuoteEditRequest,
    requestId: string,
  ): Promise<{
    statusCode: 200 | 202;
    body: ImageGenerationAttemptResponse & {
      boundQuoteVersion: number;
      quoteEditRegions: QuoteEditRegion[];
      experimentalRelayEditNotice: string;
    };
  }> {
    const quoteVersion = await this.verifyQuotesReadyForCompose(
      ownerUserId,
      taskId,
      input.expectedQuoteVersion,
    );

    const sourceRows = await this.db
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.id, input.sourceAssetId),
          eq(mediaAssets.taskId, taskId),
          eq(mediaAssets.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    if (!sourceRows[0]) {
      throw new AppContractError(404, "NOT_FOUND", "Source quote image asset not found in this task");
    }

    const slotRows = await this.db
      .select()
      .from(taskImageSlots)
      .where(
        and(
          eq(taskImageSlots.id, slotId),
          eq(taskImageSlots.taskId, taskId),
          eq(taskImageSlots.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);
    const slot = slotRows[0];
    if (!slot) {
      throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
    }
    if (slot.slotType !== "quote_edited") {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `Slot type ${slot.slotType} cannot submit quote-edits (expected quote_edited)`,
      );
    }

    const linesDesc = input.regions
      .map((r, idx) => {
        const origPart = r.originalText ? `原文本「${r.originalText}」改为` : "改为";
        return `${idx + 1}. 区域(${r.label}, x=${r.x.toFixed(2)}, y=${r.y.toFixed(2)}, w=${r.width.toFixed(2)}, h=${r.height.toFixed(2)}): ${origPart}「${r.targetText}」`;
      })
      .join("\n");

    const renderedPrompt = [
      "请严格仅修改以下标定报价行文字与数字，保持其他所有行数字、单位、字体样式、表格线、背景和整体排版完全不变，不要添加任何框线或高亮标记：",
      linesDesc,
      input.extraInstruction ? `补充要求：${input.extraInstruction}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    await this.db
      .update(taskImageSlots)
      .set({
        slotVars: {
          ...(slot.slotVars ?? {}),
          sourceAssetId: input.sourceAssetId,
          quoteEditRegions: input.regions,
          boundQuoteVersionAtSubmit: quoteVersion,
        },
        renderedPrompt,
        updatedAt: new Date(),
      })
      .where(eq(taskImageSlots.id, slot.id));

    const attemptOutcome = await this.submitAttempt(
      ownerUserId,
      taskId,
      slotId,
      {
        endpointType: "edits",
        modelName: input.modelName,
        renderedPrompt,
        refAssetId: input.sourceAssetId,
        forceNewAttempt: input.forceNewAttempt,
      },
      requestId,
    );

    return {
      statusCode: attemptOutcome.statusCode,
      body: {
        ...attemptOutcome.body,
        boundQuoteVersion: quoteVersion,
        quoteEditRegions: input.regions,
        experimentalRelayEditNotice: ADR_0001_QUOTE_EDIT_NOTICE,
      },
    };
  }

  /**
   * PRD §5.5 one-shot full-image confirmation for quote-bound assets.
   * Rejects stale quote versions with 409 CONFLICT so outdated price visuals cannot be confirmed.
   */
  async confirmFullImage(
    ownerUserId: string,
    taskId: string,
    slotId: string,
    input: ConfirmFullImageRequest,
  ): Promise<{ slot: TaskImageSlot; asset: MediaAssetSummary }> {
    const now = new Date();
    const updatedAsset = await this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select({ id: tasks.id, quoteVersion: tasks.quoteVersion })
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);
      const task = taskRows[0];
      if (!task) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      if (input.expectedQuoteVersion !== task.quoteVersion) {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Quote version mismatch: expected ${input.expectedQuoteVersion}, current is ${task.quoteVersion}`,
        );
      }

      const slotRows = await tx
        .select()
        .from(taskImageSlots)
        .where(
          and(
            eq(taskImageSlots.id, slotId),
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);
      const slot = slotRows[0];
      if (!slot) {
        throw new AppContractError(404, "NOT_FOUND", "Image slot not found");
      }

      const assetRows = await tx
        .select()
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.id, input.assetId),
            eq(mediaAssets.taskId, taskId),
            eq(mediaAssets.slotId, slotId),
            eq(mediaAssets.ownerUserId, ownerUserId),
          ),
        )
        .for("update")
        .limit(1);
      const asset = assetRows[0];
      if (!asset) {
        throw new AppContractError(404, "NOT_FOUND", "Media asset not found in this slot");
      }

      if (asset.boundQuoteVersion === null) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Asset is not bound to a quote version and does not require quote confirmation",
        );
      }

      if (asset.boundQuoteVersion !== task.quoteVersion) {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Asset boundQuoteVersion (${asset.boundQuoteVersion}) is stale compared to current task quoteVersion (${task.quoteVersion}); re-render or re-edit before confirming`,
        );
      }

      const confirmedRows = await tx
        .update(mediaAssets)
        .set({
          fullImageConfirmedAt: now,
          fullImageConfirmedQuoteVersion: task.quoteVersion,
        })
        .where(eq(mediaAssets.id, asset.id))
        .returning();

      if (slot.selectedAssetId === asset.id) {
        await tx
          .update(taskImageSlots)
          .set({
            needsRecheck: false,
            updatedAt: now,
          })
          .where(eq(taskImageSlots.id, slot.id));
      }

      const confirmed = confirmedRows[0];
      if (!confirmed) throw new Error("Failed to update confirmed asset");
      return mapAssetRow(confirmed);
    });

    const slot = await this.getSlotDetail(ownerUserId, taskId, slotId);
    return { slot, asset: updatedAsset };
  }
}
