import { createHash } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  mediaAssets,
  releaseAssets,
  releaseDailyPriceConfirmations,
  taskReleases,
  tasks,
} from "@work-image/db";
import {
  type AllowedImageMime,
  type ClaimableReleaseAssetDescriptor,
  type ConfirmDailyPriceRequest,
  type DailyPriceConfirmation,
  type Platform,
  type QuoteSnapshot,
  QuoteSnapshotSchema,
  type ReadyReleaseItem,
  type ReadyReleaseListQuery,
  type TaskWorkStatus,
  formatBeijingDate,
} from "@work-image/shared";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import type { AuthenticatedSession } from "../auth/service.js";
import {
  AppContractError,
  createPriceConfirmRequiredError,
  createReleaseClaimError,
} from "../errors.js";
import { type ApiMediaStore, InMemoryApiMediaStore } from "../images/media-store.js";
import { type ZipStoreEntry, buildStoreZip } from "./zip-store.js";

function extensionForMime(mimeType: AllowedImageMime): string {
  switch (mimeType) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
  }
}

function buildSuggestedFilename(params: {
  sortOrder: number;
  isCover: boolean;
  assetKind: string;
  mimeType: AllowedImageMime;
}): string {
  const prefix = String(params.sortOrder + 1).padStart(2, "0");
  const label = params.isCover
    ? "cover"
    : params.assetKind.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "image";
  return `${prefix}-${label}.${extensionForMime(params.mimeType)}`;
}

function mapConfirmationRow(
  row: typeof releaseDailyPriceConfirmations.$inferSelect,
): DailyPriceConfirmation {
  return {
    id: row.id,
    releaseId: row.releaseId,
    confirmDateBj: row.confirmDateBj,
    confirmedByDeviceId: row.confirmedByDeviceId,
    confirmedAt: row.confirmedAt.toISOString(),
  };
}

/**
 * Normalize persisted `task_releases.quote_snapshot` JSONB into the frozen
 * `QuoteSnapshotSchema` expected by `428 PRICE_CONFIRM_REQUIRED`.
 */
function buildFrozenQuoteSnapshot(
  rawSnapshot: Record<string, unknown>,
  quoteVersion: number,
): QuoteSnapshot {
  const rawItems = Array.isArray(rawSnapshot.items) ? rawSnapshot.items : [];
  const normalizedItems = rawItems
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const obj = entry as Record<string, unknown>;
      const itemName = typeof obj.itemName === "string" ? obj.itemName.trim() : "";
      const unit = typeof obj.unit === "string" ? obj.unit.trim() : "";
      const amountVal =
        typeof obj.amountText === "string"
          ? obj.amountText.trim()
          : typeof obj.amount === "string" || typeof obj.amount === "number"
            ? String(obj.amount).trim()
            : "";
      if (!itemName || !unit || !amountVal) return null;
      const scopeNote =
        typeof obj.scopeNote === "string" && obj.scopeNote.trim().length > 0
          ? obj.scopeNote.trim()
          : undefined;
      return {
        itemName,
        amountText: amountVal,
        unit,
        ...(scopeNote ? { scopeNote } : {}),
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  const items =
    normalizedItems.length > 0
      ? normalizedItems
      : [
          {
            itemName: "本篇报价明细",
            amountText: "见定稿快照",
            unit: "项",
          },
        ];

  return QuoteSnapshotSchema.parse({
    quoteVersion,
    currency: "CNY",
    items,
  });
}

export interface ClaimableReleaseContext {
  release: typeof taskReleases.$inferSelect;
  task: typeof tasks.$inferSelect;
  account: typeof accounts.$inferSelect;
  todayDateBj: string;
  dailyPriceConfirmation: DailyPriceConfirmation | null;
}

/**
 * Unified ClaimGuard enforcing ALL technical spec §2.2 / §2.3 / §2.9 claim invariants:
 * 1. Owner isolation (404 for foreign owner)
 * 2. Mobile phone-group strict server-side isolation (403 FORBIDDEN on cross-group access)
 * 3. Revision circuit breaker (409 RELEASE_SUSPENDED / 409 RELEASE_SUPERSEDED / 409 CONFLICT if published)
 * 4. Beijing natural-day cross-day price confirmation (428 PRICE_CONFIRM_REQUIRED shared across devices once confirmed)
 */
export class ClaimGuardService {
  private readonly mediaStore: ApiMediaStore;

  constructor(
    private readonly db: AppDatabase,
    mediaStore?: ApiMediaStore,
    private readonly nowFn: () => Date = () => new Date(),
  ) {
    this.mediaStore = mediaStore ?? new InMemoryApiMediaStore();
  }

  private async loadAndAuthorizeRelease(session: AuthenticatedSession, releaseId: string) {
    const joined = await this.db
      .select({
        release: taskReleases,
        task: tasks,
        account: accounts,
      })
      .from(taskReleases)
      .innerJoin(
        tasks,
        and(
          eq(tasks.id, taskReleases.taskId),
          eq(tasks.ownerUserId, taskReleases.ownerUserId),
          isNull(tasks.deletedAt),
        ),
      )
      .innerJoin(
        accounts,
        and(
          eq(accounts.id, taskReleases.accountId),
          eq(accounts.ownerUserId, taskReleases.ownerUserId),
        ),
      )
      .where(and(eq(taskReleases.id, releaseId), eq(taskReleases.ownerUserId, session.userId)))
      .limit(1);

    const found = joined[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Release not found");
    }

    // Mobile strict server-side phone-group isolation (Tech Spec §2.2)
    if (session.deviceType === "mobile") {
      if (!session.phoneGroupId || found.account.phoneGroupId !== session.phoneGroupId) {
        throw new AppContractError(
          403,
          "FORBIDDEN",
          "This release belongs to an account outside your mobile device's assigned phone group",
        );
      }
    }

    // Revision & version circuit breaker (Tech Spec §2.3 & §2.9)
    if (found.release.releaseStatus === "suspended") {
      throw createReleaseClaimError({
        code: "RELEASE_SUSPENDED",
        message:
          "该定稿版本已因电脑端发起修订而挂起，已阻断新领取；如已实际发布旧版，请从领取历史归档",
        taskId: found.task.id,
        requestedReleaseId: found.release.id,
        activeReleaseId: found.task.activeReleaseId,
        taskWorkStatus: found.task.workStatus as TaskWorkStatus,
        canArchiveOldRelease: found.release.wasEverClaimable,
      });
    }

    if (found.release.releaseStatus === "superseded") {
      // Frozen contract requires activeReleaseId != null for RELEASE_SUPERSEDED.
      // If the newer release is currently under revision (activeReleaseId is null), emit RELEASE_SUSPENDED.
      if (found.task.activeReleaseId === null) {
        throw createReleaseClaimError({
          code: "RELEASE_SUSPENDED",
          message: "该旧版定稿已被替代且当前任务正在修订中，已暂停领取",
          taskId: found.task.id,
          requestedReleaseId: found.release.id,
          activeReleaseId: null,
          taskWorkStatus: found.task.workStatus as TaskWorkStatus,
          canArchiveOldRelease: found.release.wasEverClaimable,
        });
      }
      throw createReleaseClaimError({
        code: "RELEASE_SUPERSEDED",
        message: "该定稿版本已被新版替代，请切换领取当前最新定稿版本",
        taskId: found.task.id,
        requestedReleaseId: found.release.id,
        activeReleaseId: found.task.activeReleaseId,
        taskWorkStatus: found.task.workStatus as TaskWorkStatus,
        canArchiveOldRelease: found.release.wasEverClaimable,
      });
    }

    if (found.release.releaseStatus === "published") {
      throw new AppContractError(
        409,
        "CONFLICT",
        "This release has already been marked as published",
      );
    }

    return found;
  }

  /**
   * Execute full ClaimGuard validation (device/group + active release + cross-day price confirmation).
   */
  async assertClaimableRelease(
    session: AuthenticatedSession,
    releaseId: string,
  ): Promise<ClaimableReleaseContext> {
    const { release, task, account } = await this.loadAndAuthorizeRelease(session, releaseId);
    const todayDateBj = formatBeijingDate(this.nowFn());

    const confirmRows = await this.db
      .select()
      .from(releaseDailyPriceConfirmations)
      .where(
        and(
          eq(releaseDailyPriceConfirmations.releaseId, release.id),
          eq(releaseDailyPriceConfirmations.ownerUserId, session.userId),
          eq(releaseDailyPriceConfirmations.confirmDateBj, todayDateBj),
        ),
      )
      .limit(1);

    const dailyPriceConfirmation = confirmRows[0] ? mapConfirmationRow(confirmRows[0]) : null;

    // Cross-day price confirmation guard: strictly Beijing natural date comparison!
    if (release.hasPrice && todayDateBj > release.approvedDateBj && !dailyPriceConfirmation) {
      const quoteSnapshot = buildFrozenQuoteSnapshot(
        release.quoteSnapshot ?? {},
        release.quoteVersion,
      );
      throw createPriceConfirmRequiredError({
        code: "PRICE_CONFIRM_REQUIRED",
        message: `该含价定稿于 ${release.approvedDateBj} 通过审核，今日（${todayDateBj}）领取前请确认原报价仍适用`,
        releaseId: release.id,
        approvedDateBj: release.approvedDateBj,
        todayDateBj,
        quoteVersion: release.quoteVersion,
        quoteSnapshot,
      });
    }

    return {
      release,
      task,
      account,
      todayDateBj,
      dailyPriceConfirmation,
    };
  }

  /**
   * Idempotently confirm that a release's frozen quotes are still valid for today (Asia/Shanghai).
   * Once confirmed on any device (PC or mobile), all other devices of the same operator reuse it all day.
   */
  async confirmDailyPrice(
    session: AuthenticatedSession,
    releaseId: string,
    input: ConfirmDailyPriceRequest,
  ): Promise<{
    quoteVersion: number;
    reused: boolean;
    confirmation: DailyPriceConfirmation;
  }> {
    const { release } = await this.loadAndAuthorizeRelease(session, releaseId);

    if (input.expectedQuoteVersion !== release.quoteVersion) {
      throw new AppContractError(
        409,
        "CONFLICT",
        `Quote version mismatch: expected V${input.expectedQuoteVersion}, release is V${release.quoteVersion}`,
      );
    }

    const now = this.nowFn();
    const todayDateBj = formatBeijingDate(now);

    const inserted = await this.db
      .insert(releaseDailyPriceConfirmations)
      .values({
        ownerUserId: session.userId,
        releaseId: release.id,
        confirmDateBj: todayDateBj,
        confirmedByDeviceId: session.deviceId,
        confirmedAt: now,
      })
      .onConflictDoNothing({
        target: [
          releaseDailyPriceConfirmations.releaseId,
          releaseDailyPriceConfirmations.confirmDateBj,
        ],
      })
      .returning();

    if (inserted[0]) {
      return {
        quoteVersion: release.quoteVersion,
        reused: false,
        confirmation: mapConfirmationRow(inserted[0]),
      };
    }

    const existingRows = await this.db
      .select()
      .from(releaseDailyPriceConfirmations)
      .where(
        and(
          eq(releaseDailyPriceConfirmations.releaseId, release.id),
          eq(releaseDailyPriceConfirmations.ownerUserId, session.userId),
          eq(releaseDailyPriceConfirmations.confirmDateBj, todayDateBj),
        ),
      )
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new Error("Failed to fetch existing daily price confirmation after conflict");
    }

    return {
      quoteVersion: release.quoteVersion,
      reused: true,
      confirmation: mapConfirmationRow(existing),
    };
  }

  async getClaimableCopy(session: AuthenticatedSession, releaseId: string) {
    const ctx = await this.assertClaimableRelease(session, releaseId);

    const assetRows = await this.db
      .select({
        releaseAsset: releaseAssets,
        media: mediaAssets,
      })
      .from(releaseAssets)
      .innerJoin(
        mediaAssets,
        and(
          eq(mediaAssets.id, releaseAssets.assetId),
          eq(mediaAssets.taskId, releaseAssets.taskId),
          eq(mediaAssets.ownerUserId, releaseAssets.ownerUserId),
        ),
      )
      .where(
        and(
          eq(releaseAssets.releaseId, ctx.release.id),
          eq(releaseAssets.ownerUserId, session.userId),
        ),
      )
      .orderBy(asc(releaseAssets.sortOrder));

    const hashtags = ctx.release.hashtagsSnapshot ?? [];
    const hashtagLine = hashtags
      .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
      .join(" ");
    const bodyWithHashtags = hashtagLine
      ? `${ctx.release.bodySnapshot}\n\n${hashtagLine}`
      : ctx.release.bodySnapshot;

    const assets: ClaimableReleaseAssetDescriptor[] = assetRows.map((row) => {
      const mimeType = row.media.mimeType as AllowedImageMime;
      return {
        assetId: row.releaseAsset.assetId,
        sortOrder: row.releaseAsset.sortOrder,
        isCover: row.releaseAsset.isCover,
        mimeType,
        width: row.media.width,
        height: row.media.height,
        fileSize: row.media.fileSize,
        downloadPath: `/api/releases/${ctx.release.id}/assets/${row.releaseAsset.assetId}/content`,
        suggestedFilename: buildSuggestedFilename({
          sortOrder: row.releaseAsset.sortOrder,
          isCover: row.releaseAsset.isCover,
          assetKind: row.media.assetKind,
          mimeType,
        }),
      };
    });

    return {
      releaseId: ctx.release.id,
      taskId: ctx.release.taskId,
      releaseNo: ctx.release.releaseNo,
      approvedAt: ctx.release.approvedAt.toISOString(),
      approvedDateBj: ctx.release.approvedDateBj,
      todayDateBj: ctx.todayDateBj,
      platform: ctx.release.platform as Platform,
      accountNickname: ctx.account.nickname,
      accountPlatformCode: ctx.account.platformAccountCode,
      title: ctx.release.titleSnapshot,
      body: ctx.release.bodySnapshot,
      hashtags,
      bodyWithHashtags,
      contentHash: ctx.release.contentHash.trim(),
      hasPrice: ctx.release.hasPrice,
      quoteVersion: ctx.release.quoteVersion,
      bundleDownloadPath: `/api/releases/${ctx.release.id}/bundle.zip`,
      assets,
    };
  }

  /**
   * List active ready-to-publish releases.
   * Per Technical Spec §2.2: mobile devices are STRICTLY constrained to server-injected
   * `session.phoneGroupId` (ignoring any client query phoneGroupId); PC devices see all owned groups.
   */
  async listReadyReleases(
    session: AuthenticatedSession,
    query: ReadyReleaseListQuery,
  ): Promise<{
    todayDateBj: string;
    enforcedPhoneGroupId: string | null;
    items: ReadyReleaseItem[];
  }> {
    const todayDateBj = formatBeijingDate(this.nowFn());
    const enforcedPhoneGroupId = session.deviceType === "mobile" ? session.phoneGroupId : null;

    if (session.deviceType === "mobile" && !enforcedPhoneGroupId) {
      return {
        todayDateBj,
        enforcedPhoneGroupId: null,
        items: [],
      };
    }

    const conditions = [
      eq(taskReleases.ownerUserId, session.userId),
      eq(taskReleases.releaseStatus, "active"),
      isNull(tasks.deletedAt),
    ];

    if (session.deviceType === "mobile" && enforcedPhoneGroupId) {
      conditions.push(eq(accounts.phoneGroupId, enforcedPhoneGroupId));
    } else if (query.phoneGroupId) {
      conditions.push(eq(accounts.phoneGroupId, query.phoneGroupId));
    }
    if (query.accountId) {
      conditions.push(eq(accounts.id, query.accountId));
    }

    const rows = await this.db
      .select({
        release: taskReleases,
        account: accounts,
      })
      .from(taskReleases)
      .innerJoin(
        tasks,
        and(
          eq(tasks.id, taskReleases.taskId),
          eq(tasks.ownerUserId, taskReleases.ownerUserId),
        ),
      )
      .innerJoin(
        accounts,
        and(
          eq(accounts.id, taskReleases.accountId),
          eq(accounts.ownerUserId, taskReleases.ownerUserId),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(taskReleases.approvedAt));

    if (rows.length === 0) {
      return { todayDateBj, enforcedPhoneGroupId, items: [] };
    }

    const releaseIds = rows.map((r) => r.release.id);

    const [confirmRows, relAssetRows] = await Promise.all([
      this.db
        .select({ releaseId: releaseDailyPriceConfirmations.releaseId })
        .from(releaseDailyPriceConfirmations)
        .where(
          and(
            eq(releaseDailyPriceConfirmations.ownerUserId, session.userId),
            eq(releaseDailyPriceConfirmations.confirmDateBj, todayDateBj),
            inArray(releaseDailyPriceConfirmations.releaseId, releaseIds),
          ),
        ),
      this.db
        .select({
          releaseId: releaseAssets.releaseId,
          assetId: releaseAssets.assetId,
          isCover: releaseAssets.isCover,
          sortOrder: releaseAssets.sortOrder,
        })
        .from(releaseAssets)
        .where(
          and(
            eq(releaseAssets.ownerUserId, session.userId),
            inArray(releaseAssets.releaseId, releaseIds),
          ),
        )
        .orderBy(asc(releaseAssets.sortOrder)),
    ]);

    const confirmedSet = new Set(confirmRows.map((c) => c.releaseId));
    const assetsMetaByRelease = new Map<string, { coverAssetId: string | null; count: number }>();
    for (const row of relAssetRows) {
      const current = assetsMetaByRelease.get(row.releaseId) ?? { coverAssetId: null, count: 0 };
      current.count += 1;
      if (row.isCover || current.coverAssetId === null) {
        current.coverAssetId = row.assetId;
      }
      assetsMetaByRelease.set(row.releaseId, current);
    }

    const items: ReadyReleaseItem[] = rows.map(({ release, account }) => {
      const meta = assetsMetaByRelease.get(release.id) ?? { coverAssetId: null, count: 0 };
      const needsDailyPriceConfirm =
        release.hasPrice &&
        todayDateBj > release.approvedDateBj &&
        !confirmedSet.has(release.id);

      return {
        releaseId: release.id,
        taskId: release.taskId,
        accountId: account.id,
        phoneGroupId: account.phoneGroupId,
        platform: release.platform as Platform,
        accountNickname: account.nickname,
        accountPlatformCode: account.platformAccountCode,
        releaseNo: release.releaseNo,
        titleSnapshot: release.titleSnapshot,
        approvedAt: release.approvedAt.toISOString(),
        approvedDateBj: release.approvedDateBj,
        hasPrice: release.hasPrice,
        quoteVersion: release.quoteVersion,
        needsDailyPriceConfirm,
        coverAssetId: meta.coverAssetId,
        assetCount: meta.count,
        bundleDownloadPath: `/api/releases/${release.id}/bundle.zip`,
      };
    });

    return { todayDateBj, enforcedPhoneGroupId, items };
  }

  /**
   * Build ClaimGuard-protected lossless release bundle ZIP containing ONLY:
   * - `文案.txt` (pure publish copy: title, body, hashtags — zero internal review notes!)
   * - Ordered original image binaries (`01-cover.png`, `02-...`) matching `/copy` order 1:1.
   */
  async buildReleaseBundleZip(
    session: AuthenticatedSession,
    releaseId: string,
  ): Promise<{ buffer: Buffer; filename: string; sha256: string }> {
    const ctx = await this.assertClaimableRelease(session, releaseId);

    const assetRows = await this.db
      .select({
        releaseAsset: releaseAssets,
        media: mediaAssets,
      })
      .from(releaseAssets)
      .innerJoin(
        mediaAssets,
        and(
          eq(mediaAssets.id, releaseAssets.assetId),
          eq(mediaAssets.taskId, releaseAssets.taskId),
          eq(mediaAssets.ownerUserId, releaseAssets.ownerUserId),
        ),
      )
      .where(
        and(
          eq(releaseAssets.releaseId, ctx.release.id),
          eq(releaseAssets.ownerUserId, session.userId),
        ),
      )
      .orderBy(asc(releaseAssets.sortOrder));

    const hashtags = ctx.release.hashtagsSnapshot ?? [];
    const hashtagLine = hashtags
      .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
      .join(" ");

    const copyTextLines = [
      ctx.release.titleSnapshot,
      "",
      ctx.release.bodySnapshot,
    ];
    if (hashtagLine) {
      copyTextLines.push("", hashtagLine);
    }
    const copyText = `${copyTextLines.join("\n")}\n`;

    const entries: ZipStoreEntry[] = [
      {
        name: "文案.txt",
        data: Buffer.from(copyText, "utf8"),
      },
    ];

    for (const row of assetRows) {
      const { buffer } = await this.mediaStore.getObjectBuffer(row.media.storageKey);
      const mimeType = row.media.mimeType as AllowedImageMime;
      entries.push({
        name: buildSuggestedFilename({
          sortOrder: row.releaseAsset.sortOrder,
          isCover: row.releaseAsset.isCover,
          assetKind: row.media.assetKind,
          mimeType,
        }),
        data: buffer,
      });
    }

    const zipBuffer = buildStoreZip(entries);
    const sha256 = createHash("sha256").update(zipBuffer).digest("hex");
    const safeCode =
      ctx.account.platformAccountCode.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32) || "account";
    const filename = `${safeCode}-V${ctx.release.releaseNo}-release.zip`;

    return { buffer: zipBuffer, filename, sha256 };
  }

  async getClaimableAssetContent(
    session: AuthenticatedSession,
    releaseId: string,
    assetId: string,
  ): Promise<{
    buffer: Buffer;
    mimeType: AllowedImageMime;
    sha256: string;
    suggestedFilename: string;
  }> {
    // ClaimGuard MUST run before serving any original image bytes!
    const ctx = await this.assertClaimableRelease(session, releaseId);

    const rows = await this.db
      .select({
        releaseAsset: releaseAssets,
        media: mediaAssets,
      })
      .from(releaseAssets)
      .innerJoin(
        mediaAssets,
        and(
          eq(mediaAssets.id, releaseAssets.assetId),
          eq(mediaAssets.taskId, releaseAssets.taskId),
          eq(mediaAssets.ownerUserId, releaseAssets.ownerUserId),
        ),
      )
      .where(
        and(
          eq(releaseAssets.releaseId, ctx.release.id),
          eq(releaseAssets.assetId, assetId),
          eq(releaseAssets.ownerUserId, session.userId),
        ),
      )
      .limit(1);

    const found = rows[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Release asset not found");
    }

    const { buffer } = await this.mediaStore.getObjectBuffer(found.media.storageKey);
    const mimeType = found.media.mimeType as AllowedImageMime;
    return {
      buffer,
      mimeType,
      sha256: found.media.sha256.trim(),
      suggestedFilename: buildSuggestedFilename({
        sortOrder: found.releaseAsset.sortOrder,
        isCover: found.releaseAsset.isCover,
        assetKind: found.media.assetKind,
        mimeType,
      }),
    };
  }
}
