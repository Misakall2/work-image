import {
  type AppDatabase,
  accounts,
  mediaAssets,
  taskCopyDrafts,
  taskImageSlots,
  taskQuoteItems,
  tasks,
} from "@work-image/db";
import {
  type CreateQuoteItemRequest,
  type ImportQuotePresetsRequest,
  QuotePresetSchema,
  type StaleQuoteSlotSummary,
  type TaskQuoteItem,
  type TaskQuoteState,
  type UpdateQuoteItemRequest,
  type VerifyCopyQuotesRequest,
} from "@work-image/shared";
import { and, asc, eq, inArray, isNotNull, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";

type QuoteItemRow = typeof taskQuoteItems.$inferSelect;
type DbOrTx = Pick<AppDatabase, "select" | "insert" | "update" | "delete">;

function mapQuoteItemRow(row: QuoteItemRow): TaskQuoteItem {
  return {
    id: row.id,
    taskId: row.taskId,
    itemName: row.itemName,
    unit: row.unit,
    amount: row.amount,
    scopeNote: row.scopeNote,
    sortOrder: row.sortOrder,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class QuotesService {
  constructor(private readonly db: AppDatabase) {}

  private async buildQuoteState(
    tx: DbOrTx,
    ownerUserId: string,
    taskId: string,
  ): Promise<TaskQuoteState> {
    const joined = await tx
      .select({
        task: tasks,
        account: {
          defaultQuotePresets: accounts.defaultQuotePresets,
        },
        draft: {
          quoteVerifiedVersion: taskCopyDrafts.quoteVerifiedVersion,
        },
      })
      .from(tasks)
      .innerJoin(
        accounts,
        and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
      )
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    const found = joined[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    const [itemRows, staleSlotRows] = await Promise.all([
      tx
        .select()
        .from(taskQuoteItems)
        .where(
          and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)),
        )
        .orderBy(asc(taskQuoteItems.sortOrder), asc(taskQuoteItems.id)),
      tx
        .select({
          slotId: taskImageSlots.id,
          slotType: taskImageSlots.slotType,
          assetId: mediaAssets.id,
          boundQuoteVersion: mediaAssets.boundQuoteVersion,
          needsRecheck: taskImageSlots.needsRecheck,
        })
        .from(taskImageSlots)
        .innerJoin(
          mediaAssets,
          and(
            eq(mediaAssets.id, taskImageSlots.selectedAssetId),
            eq(mediaAssets.taskId, taskImageSlots.taskId),
            eq(mediaAssets.ownerUserId, taskImageSlots.ownerUserId),
          ),
        )
        .where(
          and(
            eq(taskImageSlots.taskId, taskId),
            eq(taskImageSlots.ownerUserId, ownerUserId),
            isNotNull(mediaAssets.boundQuoteVersion),
            lt(mediaAssets.boundQuoteVersion, found.task.quoteVersion),
          ),
        ),
    ]);

    const items = itemRows.map(mapQuoteItemRow);
    const unfilledAmountCount = items.filter((item) => item.amount === null).length;
    const quoteVerifiedVersion = found.draft.quoteVerifiedVersion;
    const isCopyQuoteStale =
      items.length > 0 &&
      (quoteVerifiedVersion === null || quoteVerifiedVersion < found.task.quoteVersion);

    const parsedPresets = z.array(QuotePresetSchema).safeParse(found.account.defaultQuotePresets);
    const staleQuoteSlots: StaleQuoteSlotSummary[] = staleSlotRows
      .filter((r): r is typeof r & { boundQuoteVersion: number } => r.boundQuoteVersion !== null)
      .map((r) => ({
        slotId: r.slotId,
        slotType: r.slotType,
        assetId: r.assetId,
        boundQuoteVersion: r.boundQuoteVersion,
        needsRecheck: r.needsRecheck,
      }));

    return {
      taskId: found.task.id,
      quoteVersion: found.task.quoteVersion,
      hasPrice: found.task.hasPrice,
      unfilledAmountCount,
      quoteVerifiedVersion,
      isCopyQuoteStale,
      staleQuoteSlots,
      accountPresets: parsedPresets.success ? parsedPresets.data : [],
      items,
    };
  }

  private async bumpQuoteVersionAndInvalidate(
    tx: DbOrTx,
    ownerUserId: string,
    taskId: string,
    currentQuoteVersion: number,
    now: Date,
  ): Promise<number> {
    const remaining = await tx
      .select({ amount: taskQuoteItems.amount })
      .from(taskQuoteItems)
      .where(and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)));

    const nextQuoteVersion = currentQuoteVersion + 1;
    const hasPrice = remaining.some((row) => row.amount !== null);

    await tx
      .update(tasks)
      .set({
        quoteVersion: nextQuoteVersion,
        hasPrice,
        updatedAt: now,
      })
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId)));

    // Only invalidate quote-bound image slots (bound_quote_version IS NOT NULL);
    // spatial base images without bound_quote_version stay valid per technical spec §2.4.
    const staleSlots = await tx
      .select({ slotId: taskImageSlots.id })
      .from(taskImageSlots)
      .innerJoin(
        mediaAssets,
        and(
          eq(mediaAssets.id, taskImageSlots.selectedAssetId),
          eq(mediaAssets.taskId, taskImageSlots.taskId),
          eq(mediaAssets.ownerUserId, taskImageSlots.ownerUserId),
        ),
      )
      .where(
        and(
          eq(taskImageSlots.taskId, taskId),
          eq(taskImageSlots.ownerUserId, ownerUserId),
          isNotNull(mediaAssets.boundQuoteVersion),
          lt(mediaAssets.boundQuoteVersion, nextQuoteVersion),
        ),
      );

    if (staleSlots.length > 0) {
      await tx
        .update(taskImageSlots)
        .set({ needsRecheck: true, updatedAt: now })
        .where(
          and(
            eq(taskImageSlots.ownerUserId, ownerUserId),
            inArray(
              taskImageSlots.id,
              staleSlots.map((s) => s.slotId),
            ),
          ),
        );
    }

    return nextQuoteVersion;
  }

  async getState(ownerUserId: string, taskId: string): Promise<TaskQuoteState> {
    return this.buildQuoteState(this.db, ownerUserId, taskId);
  }

  async importPresets(
    ownerUserId: string,
    taskId: string,
    input: ImportQuotePresetsRequest,
  ): Promise<TaskQuoteState> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      const taskRow = taskRows[0];
      if (!taskRow) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      const accRows = await tx
        .select({ defaultQuotePresets: accounts.defaultQuotePresets })
        .from(accounts)
        .where(and(eq(accounts.id, taskRow.accountId), eq(accounts.ownerUserId, ownerUserId)))
        .limit(1);

      const parsedPresets = z
        .array(QuotePresetSchema)
        .safeParse(accRows[0]?.defaultQuotePresets ?? []);
      const allPresets = parsedPresets.success ? parsedPresets.data : [];
      if (allPresets.length === 0) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Target account has no default quote presets configured",
        );
      }

      const selectedPresets =
        input.presetIndices && input.presetIndices.length > 0
          ? Array.from(new Set(input.presetIndices))
              .map((idx) => allPresets[idx])
              .filter((p): p is NonNullable<typeof p> => Boolean(p))
          : allPresets;

      if (selectedPresets.length === 0) {
        throw new AppContractError(400, "VALIDATION_ERROR", "No valid preset indices selected");
      }

      const existingItems = await tx
        .select({ sortOrder: taskQuoteItems.sortOrder })
        .from(taskQuoteItems)
        .where(and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)));

      const baseSort = existingItems.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1;

      // Per PRD §7.1 & Tech Spec §3.2C: imported preset rows ALWAYS start with amount = NULL
      await tx.insert(taskQuoteItems).values(
        selectedPresets.map((preset, offset) => ({
          taskId,
          ownerUserId,
          itemName: preset.itemName,
          unit: preset.unit,
          amount: null,
          scopeNote: preset.scopeNote ?? null,
          sortOrder: baseSort + offset,
          updatedAt: now,
        })),
      );

      await this.bumpQuoteVersionAndInvalidate(tx, ownerUserId, taskId, taskRow.quoteVersion, now);
      return this.buildQuoteState(tx, ownerUserId, taskId);
    });
  }

  async addItem(
    ownerUserId: string,
    taskId: string,
    input: CreateQuoteItemRequest,
  ): Promise<TaskQuoteState> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      const taskRow = taskRows[0];
      if (!taskRow) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      let sortOrder = input.sortOrder;
      if (sortOrder === undefined) {
        const existingItems = await tx
          .select({ sortOrder: taskQuoteItems.sortOrder })
          .from(taskQuoteItems)
          .where(
            and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)),
          );
        sortOrder = existingItems.reduce((max, row) => Math.max(max, row.sortOrder), -1) + 1;
      }

      await tx.insert(taskQuoteItems).values({
        taskId,
        ownerUserId,
        itemName: input.itemName,
        unit: input.unit,
        amount: input.amount,
        scopeNote: input.scopeNote ?? null,
        sortOrder,
        updatedAt: now,
      });

      await this.bumpQuoteVersionAndInvalidate(tx, ownerUserId, taskId, taskRow.quoteVersion, now);
      return this.buildQuoteState(tx, ownerUserId, taskId);
    });
  }

  async updateItem(
    ownerUserId: string,
    taskId: string,
    itemId: string,
    patch: UpdateQuoteItemRequest,
  ): Promise<TaskQuoteState> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      const taskRow = taskRows[0];
      if (!taskRow) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      const updateValues: Partial<typeof taskQuoteItems.$inferInsert> = {
        updatedAt: now,
      };
      if (patch.itemName !== undefined) updateValues.itemName = patch.itemName;
      if (patch.unit !== undefined) updateValues.unit = patch.unit;
      if (patch.amount !== undefined) updateValues.amount = patch.amount;
      if (patch.scopeNote !== undefined) updateValues.scopeNote = patch.scopeNote;
      if (patch.sortOrder !== undefined) updateValues.sortOrder = patch.sortOrder;

      const updated = await tx
        .update(taskQuoteItems)
        .set(updateValues)
        .where(
          and(
            eq(taskQuoteItems.id, itemId),
            eq(taskQuoteItems.taskId, taskId),
            eq(taskQuoteItems.ownerUserId, ownerUserId),
          ),
        )
        .returning({ id: taskQuoteItems.id });

      if (!updated[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Quote item not found");
      }

      await this.bumpQuoteVersionAndInvalidate(tx, ownerUserId, taskId, taskRow.quoteVersion, now);
      return this.buildQuoteState(tx, ownerUserId, taskId);
    });
  }

  async deleteItem(
    ownerUserId: string,
    taskId: string,
    itemId: string,
  ): Promise<TaskQuoteState> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      const taskRow = taskRows[0];
      if (!taskRow) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      const deleted = await tx
        .delete(taskQuoteItems)
        .where(
          and(
            eq(taskQuoteItems.id, itemId),
            eq(taskQuoteItems.taskId, taskId),
            eq(taskQuoteItems.ownerUserId, ownerUserId),
          ),
        )
        .returning({ id: taskQuoteItems.id });

      if (!deleted[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Quote item not found");
      }

      await this.bumpQuoteVersionAndInvalidate(tx, ownerUserId, taskId, taskRow.quoteVersion, now);
      return this.buildQuoteState(tx, ownerUserId, taskId);
    });
  }

  async verifyCopyQuotes(
    ownerUserId: string,
    taskId: string,
    input: VerifyCopyQuotesRequest,
  ): Promise<TaskQuoteState> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      const taskRow = taskRows[0];
      if (!taskRow) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      if (input.expectedQuoteVersion !== taskRow.quoteVersion) {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Quote version changed (expected v${input.expectedQuoteVersion}, current v${taskRow.quoteVersion}); refresh quotes before confirming`,
        );
      }

      const items = await tx
        .select({ amount: taskQuoteItems.amount })
        .from(taskQuoteItems)
        .where(and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)));

      const unfilledCount = items.filter((item) => item.amount === null).length;
      if (unfilledCount > 0) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `Cannot verify copy quotes while ${unfilledCount} quote item(s) still have empty amounts`,
        );
      }

      await tx
        .update(taskCopyDrafts)
        .set({
          quoteVerifiedVersion: taskRow.quoteVersion,
          updatedAt: now,
        })
        .where(and(eq(taskCopyDrafts.taskId, taskId), eq(taskCopyDrafts.ownerUserId, ownerUserId)));

      return this.buildQuoteState(tx, ownerUserId, taskId);
    });
  }
}
