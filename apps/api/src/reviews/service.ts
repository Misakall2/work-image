import {
  type AppDatabase,
  accounts,
  checkRuns,
  mediaAssets,
  releaseAssets,
  taskCopyDrafts,
  taskCopyVersions,
  taskImageSlots,
  taskQuoteItems,
  taskReleases,
  tasks,
} from "@work-image/db";
import {
  type AllowedImageMime,
  type ApproveReviewRequest,
  type CheckRun,
  type CheckRunStatus,
  CheckRunSummaryMetaSchema,
  type CheckRunType,
  DupMatchSchema,
  type ImageSlotType,
  type MediaAssetSummary,
  PlaceholderHitSchema,
  type Platform,
  QuoteEditRegionSchema,
  type RejectReviewRequest,
  type ReleaseAssetSummary,
  type ReleaseStatus,
  type ReviewBlocker,
  type ReviewSelectedSlot,
  type ReviewSlotAssetSelection,
  type ReviewWarning,
  ReviewerOverrideEntrySchema,
  RiskHitSchema,
  type StartRevisionRequest,
  type SubmitReviewRequest,
  type TaskImageMode,
  type TaskQuoteItem,
  type TaskReleaseSummary,
  type TaskReviewSummary,
  type TaskWorkStatus,
  formatBeijingDate,
} from "@work-image/shared";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";

type DbOrTx = Pick<AppDatabase, "select" | "insert" | "update" | "delete">;

const BODY_CHAR_LIMIT = 900;

function countVisibleChars(text: string): number {
  return Array.from(text.replace(/\s+/g, "")).length;
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function mapCheckRun(
  row: typeof checkRuns.$inferSelect,
  currentContentHash: string,
): CheckRun {
  const parsedPlaceholders = z.array(PlaceholderHitSchema).safeParse(row.placeholderHits);
  const parsedRisks = z.array(RiskHitSchema).safeParse(row.riskHits);
  const parsedDups = z.array(DupMatchSchema).safeParse(row.dupMatches);
  const parsedSummary = CheckRunSummaryMetaSchema.safeParse(row.sanitizedResult);
  const parsedOverrides = z
    .record(z.string(), ReviewerOverrideEntrySchema)
    .safeParse(row.reviewerOverrides);
  const storedHash = row.contentHash.trim();

  return {
    id: row.id,
    taskId: row.taskId,
    copyVersionId: row.copyVersionId,
    contentHash: storedHash,
    isStale: storedHash !== currentContentHash,
    checkType: row.checkType as CheckRunType,
    ruleVersionId: row.ruleVersionId,
    toolConnectionId: row.toolConnectionId,
    status: row.status as CheckRunStatus,
    charCount: row.charCount,
    placeholderHits: parsedPlaceholders.success ? parsedPlaceholders.data : [],
    riskHits: parsedRisks.success ? parsedRisks.data : [],
    dupNumerator: row.dupNumerator,
    dupDenominator: row.dupDenominator,
    dupRatio: row.dupRatio !== null ? Number(row.dupRatio) : null,
    dupMatches: parsedDups.success ? parsedDups.data : [],
    sanitizedResult: parsedSummary.success ? parsedSummary.data : {},
    reviewerOverrides: parsedOverrides.success ? parsedOverrides.data : {},
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAsset(row: typeof mediaAssets.$inferSelect): MediaAssetSummary {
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

export function evaluateReleaseEligibility(params: {
  title: string;
  body: string;
  contentHash: string;
  imageMode: TaskImageMode;
  quoteVersion: number;
  quoteVerifiedVersion: number | null;
  quoteItems: TaskQuoteItem[];
  latestBuiltin: CheckRun | null;
  latestLingke: CheckRun | null;
  selectedSlots: ReviewSelectedSlot[];
}): { blockers: ReviewBlocker[]; warnings: ReviewWarning[] } {
  const blockers: ReviewBlocker[] = [];
  const warnings: ReviewWarning[] = [];

  // 1. Copy presence & visible char limit (PRD §5.2 & §6)
  if (params.title.trim().length === 0) {
    blockers.push({
      code: "MISSING_TITLE",
      section: "copy",
      message: "标题不能为空，请补全标题后再定稿",
    });
  }
  if (params.body.trim().length === 0) {
    blockers.push({
      code: "MISSING_BODY",
      section: "copy",
      message: "正文不能为空，请补全正文后再定稿",
    });
  } else {
    const visibleChars = countVisibleChars(params.body);
    if (visibleChars > BODY_CHAR_LIMIT) {
      blockers.push({
        code: "BODY_TOO_LONG",
        section: "copy",
        message: `正文共 ${visibleChars} 字，超出 ${BODY_CHAR_LIMIT} 字上限（超出 ${visibleChars - BODY_CHAR_LIMIT} 字）`,
      });
    }
  }

  // 2. Builtin check freshness & blocking hits (Tech Spec §2.4 & PRD §6)
  const builtin = params.latestBuiltin;
  if (!builtin) {
    blockers.push({
      code: "BUILTIN_CHECK_MISSING",
      section: "checks",
      message: "尚未运行内置文案检查，请先执行「检查成稿」",
    });
  } else if (builtin.contentHash !== params.contentHash) {
    blockers.push({
      code: "BUILTIN_CHECK_STALE",
      section: "checks",
      message: "正文改动后内置检查已按 content_hash 过期，请重新运行内置检查",
      targetId: builtin.id,
    });
  } else {
    if (builtin.placeholderHits.length > 0) {
      blockers.push({
        code: "UNRESOLVED_PLACEHOLDERS",
        section: "checks",
        message: `仍有 ${builtin.placeholderHits.length} 处未清理的待填占位符（如【待填】）`,
        targetId: builtin.id,
      });
    }
    const mustFixHits = builtin.riskHits.filter((h) => h.severity === "must_fix");
    if (mustFixHits.length > 0) {
      blockers.push({
        code: "UNRESOLVED_MUST_FIX_RISKS",
        section: "checks",
        message: `命中 ${mustFixHits.length} 条「必须修改」风险词，修改后重新检查方可定稿`,
        targetId: builtin.id,
      });
    }
    if (builtin.status === "failed" || (builtin.status === "blocked" && blockers.length === 0)) {
      blockers.push({
        code: "BUILTIN_CHECK_FAILED",
        section: "checks",
        message: "当前内置文案检查未通过，请根据检查报告修正后重查",
        targetId: builtin.id,
      });
    }

    const contextWarnHits = builtin.riskHits.filter((h) => h.severity === "context_warn");
    if (contextWarnHits.length > 0) {
      const overridden = Boolean(builtin.reviewerOverrides.context_warn);
      warnings.push({
        code: "CONTEXT_RISK_WORDS",
        message: `存在 ${contextWarnHits.length} 条语境提醒风险词，可人工复核上下文后保留`,
        overridden,
      });
    }

    if (builtin.sanitizedResult.dupExceeded || (builtin.dupRatio !== null && builtin.dupRatio >= 0.05)) {
      const overridden = Boolean(builtin.reviewerOverrides.dup_ratio);
      warnings.push({
        code: "DUP_THRESHOLD_EXCEEDED",
        message: `内部逐字重复率达到提醒线（${builtin.dupNumerator ?? 0}/${builtin.dupDenominator ?? 0}），请人工核对来源后确认保留`,
        overridden,
      });
    }

    const missingMustKeeps = (builtin.sanitizedResult.mustKeepChecks ?? []).filter((m) => !m.found);
    if (missingMustKeeps.length > 0) {
      const overridden = Boolean(builtin.reviewerOverrides.must_keep);
      warnings.push({
        code: "MUST_KEEP_NOT_DETECTED",
        message: `有 ${missingMustKeeps.length} 项必留信息未在正文精确检出，请人工核对`,
        overridden,
      });
    }
  }

  // 3. Lingke check freshness (PRD §6 & ADR-0001: lingke_api or lingke_manual bound to content_hash)
  const lingke = params.latestLingke;
  if (!lingke) {
    blockers.push({
      code: "LINGKE_CHECK_MISSING",
      section: "checks",
      message: "缺少当前版本的零客查词记录（支持手工查词确认）",
    });
  } else if (lingke.contentHash !== params.contentHash) {
    blockers.push({
      code: "LINGKE_CHECK_STALE",
      section: "checks",
      message: "正文修改后旧版零客查词已过期，请针对当前正文重新查词确认",
      targetId: lingke.id,
    });
  } else if (lingke.status !== "passed" && lingke.status !== "warn") {
    blockers.push({
      code: "LINGKE_CHECK_STALE",
      section: "checks",
      message: `零客查词状态为 ${lingke.status}，请处理后重新确认`,
      targetId: lingke.id,
    });
  }

  // 4. Quote consistency for copy (PRD §5.5 & Tech Spec §2.4)
  if (params.quoteItems.length > 0) {
    const unfilled = params.quoteItems.filter(
      (item) => item.amount === null || item.amount.trim() === "",
    );
    if (unfilled.length > 0) {
      blockers.push({
        code: "UNFILLED_QUOTE_AMOUNTS",
        section: "quotes",
        message: `仍有 ${unfilled.length} 项报价金额留空，必须填写实际报价后方可定稿`,
      });
    }
    if (
      params.quoteVerifiedVersion === null ||
      params.quoteVerifiedVersion !== params.quoteVersion
    ) {
      blockers.push({
        code: "COPY_QUOTE_NOT_VERIFIED",
        section: "quotes",
        message: `正文报价核对未同步至当前报价版本 V${params.quoteVersion}，请先核齐正文报价`,
      });
    }
  }

  // 5. Image selection, cover, order, before/after pairing & quote-bound image confirmation (PRD §5.5 & §6)
  if (params.selectedSlots.length === 0) {
    blockers.push({
      code: "NO_SELECTED_IMAGES",
      section: "images",
      message: "至少需要选定一张发布图片后方可定稿",
    });
  } else {
    const coverSlots = params.selectedSlots.filter((s) => s.isCover);
    if (coverSlots.length === 0) {
      blockers.push({
        code: "MISSING_COVER_IMAGE",
        section: "images",
        message: "必须指定一张已选图片作为封面",
      });
    } else if (coverSlots.length > 1) {
      blockers.push({
        code: "MULTIPLE_COVER_IMAGES",
        section: "images",
        message: `检测到 ${coverSlots.length} 张封面，每篇定稿只能有一张封面`,
      });
    }

    const seenAssets = new Set<string>();
    for (const slot of params.selectedSlots) {
      if (seenAssets.has(slot.asset.id)) {
        blockers.push({
          code: "DUPLICATE_SELECTED_ASSET",
          section: "images",
          message: "不同图片位选用了同一张资产，请先调整选图避免重复发布",
          targetId: slot.slotId,
        });
      }
      seenAssets.add(slot.asset.id);

      if (slot.needsRecheck) {
        blockers.push({
          code: "IMAGE_NEEDS_RECHECK",
          section: "images",
          message: `图片位（${slot.slotType}）标记为待核对，请重新核对或确认后再定稿`,
          targetId: slot.slotId,
        });
      }

      if (slot.asset.boundQuoteVersion !== null) {
        if (slot.asset.boundQuoteVersion !== params.quoteVersion) {
          blockers.push({
            code: "QUOTE_IMAGE_STALE",
            section: "images",
            message: `报价图片（${slot.slotType}）仍绑定旧报价 V${slot.asset.boundQuoteVersion}（当前 V${params.quoteVersion}），请重渲或重改图`,
            targetId: slot.slotId,
          });
        } else if (
          slot.asset.fullImageConfirmedAt === null ||
          slot.asset.fullImageConfirmedQuoteVersion !== params.quoteVersion
        ) {
          blockers.push({
            code: "QUOTE_IMAGE_UNCONFIRMED",
            section: "images",
            message: `报价图片（${slot.slotType}）尚未完成当前报价 V${params.quoteVersion} 的整图一次性确认`,
            targetId: slot.slotId,
          });
        }
      }
    }

    if (params.imageMode === "before_after") {
      const hasBefore = params.selectedSlots.some((s) => s.slotType === "before");
      const hasAfter = params.selectedSlots.some((s) => s.slotType === "after");
      if (!hasBefore || !hasAfter) {
        blockers.push({
          code: "BEFORE_AFTER_INCOMPLETE",
          section: "images",
          message: "前后对比模式必须同时选定前图（before）与对应后图（after）",
        });
      }
    }
  }

  return { blockers, warnings };
}

function slotOrdersMatch(
  expected: ReviewSlotAssetSelection[],
  actual: ReviewSlotAssetSelection[],
): boolean {
  if (expected.length !== actual.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    const e = expected[i]!;
    const a = actual[i]!;
    if (e.slotId !== a.slotId || e.assetId !== a.assetId || e.isCover !== a.isCover) {
      return false;
    }
  }
  return true;
}

export class ReviewsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  private async loadReleasesForTask(
    tx: DbOrTx,
    ownerUserId: string,
    taskId: string,
  ): Promise<TaskReleaseSummary[]> {
    const releaseRows = await tx
      .select()
      .from(taskReleases)
      .where(and(eq(taskReleases.taskId, taskId), eq(taskReleases.ownerUserId, ownerUserId)))
      .orderBy(desc(taskReleases.releaseNo));

    if (releaseRows.length === 0) return [];
    const releaseIds = releaseRows.map((r) => r.id);

    const joinedAssets = await tx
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
          eq(releaseAssets.taskId, taskId),
          eq(releaseAssets.ownerUserId, ownerUserId),
          inArray(releaseAssets.releaseId, releaseIds),
        ),
      )
      .orderBy(asc(releaseAssets.sortOrder));

    const assetsByRelease = new Map<string, ReleaseAssetSummary[]>();
    for (const row of joinedAssets) {
      const list = assetsByRelease.get(row.releaseAsset.releaseId) ?? [];
      list.push({
        assetId: row.releaseAsset.assetId,
        sortOrder: row.releaseAsset.sortOrder,
        isCover: row.releaseAsset.isCover,
        boundQuoteVersion: row.releaseAsset.boundQuoteVersion,
        storageKey: row.media.storageKey,
        mimeType: row.media.mimeType as AllowedImageMime,
        width: row.media.width,
        height: row.media.height,
        fileSize: row.media.fileSize,
        assetKind: row.media.assetKind,
        auditSnapshot: row.releaseAsset.auditSnapshot ?? {},
      });
      assetsByRelease.set(row.releaseAsset.releaseId, list);
    }

    return releaseRows.map((rel) => ({
      id: rel.id,
      taskId: rel.taskId,
      accountId: rel.accountId,
      platform: rel.platform as Platform,
      releaseNo: rel.releaseNo,
      copyVersionId: rel.copyVersionId,
      contentHash: rel.contentHash.trim(),
      titleSnapshot: rel.titleSnapshot,
      bodySnapshot: rel.bodySnapshot,
      hashtagsSnapshot: rel.hashtagsSnapshot ?? [],
      quoteSnapshot: rel.quoteSnapshot ?? {},
      quoteVersion: rel.quoteVersion,
      hasPrice: rel.hasPrice,
      releaseStatus: rel.releaseStatus as ReleaseStatus,
      wasEverClaimable: rel.wasEverClaimable,
      approvedAt: rel.approvedAt.toISOString(),
      approvedDateBj: rel.approvedDateBj,
      assets: assetsByRelease.get(rel.id) ?? [],
    }));
  }

  private async loadReviewContext(tx: DbOrTx, ownerUserId: string, taskId: string) {
    const joined = await tx
      .select({
        task: tasks,
        account: {
          nickname: accounts.nickname,
          platformAccountCode: accounts.platformAccountCode,
        },
        draft: taskCopyDrafts,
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

    const currentContentHash = found.draft.contentHash.trim();

    // Run sequentially so calling loadReviewContext inside a single-connection `tx` never pipelines on one pg.Client
    const checkRows = await tx
      .select()
      .from(checkRuns)
      .where(and(eq(checkRuns.taskId, taskId), eq(checkRuns.ownerUserId, ownerUserId)))
      .orderBy(desc(checkRuns.createdAt));

    const quoteRows = await tx
      .select()
      .from(taskQuoteItems)
      .where(and(eq(taskQuoteItems.taskId, taskId), eq(taskQuoteItems.ownerUserId, ownerUserId)))
      .orderBy(asc(taskQuoteItems.sortOrder), asc(taskQuoteItems.id));

    const slotAssetRows = await tx
      .select({
        slot: taskImageSlots,
        asset: mediaAssets,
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
      .where(and(eq(taskImageSlots.taskId, taskId), eq(taskImageSlots.ownerUserId, ownerUserId)))
      .orderBy(asc(taskImageSlots.sortOrder), asc(taskImageSlots.createdAt));

    const releases = await this.loadReleasesForTask(tx, ownerUserId, taskId);

    const mappedChecks = checkRows.map((row) => mapCheckRun(row, currentContentHash));
    const latestBuiltin = mappedChecks.find((c) => c.checkType === "builtin") ?? null;
    const latestLingke =
      mappedChecks.find((c) => c.checkType === "lingke_api" || c.checkType === "lingke_manual") ??
      null;

    const quoteItems: TaskQuoteItem[] = quoteRows.map((row) => ({
      id: row.id,
      taskId: row.taskId,
      itemName: row.itemName,
      unit: row.unit,
      amount: row.amount,
      scopeNote: row.scopeNote,
      sortOrder: row.sortOrder,
      updatedAt: row.updatedAt.toISOString(),
    }));

    const selectedSlots: ReviewSelectedSlot[] = slotAssetRows.map((row) => ({
      slotId: row.slot.id,
      slotType: row.slot.slotType as ImageSlotType,
      sortOrder: row.slot.sortOrder,
      isCover: row.slot.isCover,
      paragraphRef: row.slot.paragraphRef,
      needsRecheck: row.slot.needsRecheck,
      asset: mapAsset(row.asset),
    }));

    const expectedSlotAssetOrder: ReviewSlotAssetSelection[] = selectedSlots.map((s) => ({
      slotId: s.slotId,
      assetId: s.asset.id,
      isCover: s.isCover,
    }));

    const { blockers, warnings } = evaluateReleaseEligibility({
      title: found.draft.title,
      body: found.draft.body,
      contentHash: currentContentHash,
      imageMode: found.task.imageMode as TaskImageMode,
      quoteVersion: found.task.quoteVersion,
      quoteVerifiedVersion: found.draft.quoteVerifiedVersion,
      quoteItems,
      latestBuiltin,
      latestLingke,
      selectedSlots,
    });

    const summary: TaskReviewSummary = {
      task: {
        id: found.task.id,
        platform: found.task.platform as Platform,
        accountId: found.task.accountId,
        accountNickname: found.account.nickname,
        accountPlatformCode: found.account.platformAccountCode,
        workStatus: found.task.workStatus as TaskWorkStatus,
        imageMode: found.task.imageMode as TaskImageMode,
        quoteVersion: found.task.quoteVersion,
        hasPrice: found.task.hasPrice,
        activeReleaseId: found.task.activeReleaseId,
        latestPublishedReleaseId: found.task.latestPublishedReleaseId,
        confirmedFacts: toStringArray(found.task.confirmedFacts),
        mustKeepItems: toStringArray(found.task.mustKeepItems),
      },
      draft: {
        title: found.draft.title,
        body: found.draft.body,
        hashtags: found.draft.hashtags ?? [],
        contentHash: currentContentHash,
        revision: found.draft.revision,
        quoteVerifiedVersion: found.draft.quoteVerifiedVersion,
        updatedAt: found.draft.updatedAt.toISOString(),
      },
      checks: {
        latestBuiltin,
        latestLingke,
      },
      quoteItems,
      selectedSlots,
      expectedSlotAssetOrder,
      blockers,
      warnings,
      canApprove: blockers.length === 0,
      releases,
    };

    return {
      found,
      summary,
    };
  }

  async getReviewSummary(ownerUserId: string, taskId: string): Promise<TaskReviewSummary> {
    const { summary } = await this.loadReviewContext(this.db, ownerUserId, taskId);
    return summary;
  }

  async listReleases(ownerUserId: string, taskId: string): Promise<TaskReleaseSummary[]> {
    const exists = await this.db
      .select({ id: tasks.id })
      .from(tasks)
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);
    if (!exists[0]) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }
    return this.loadReleasesForTask(this.db, ownerUserId, taskId);
  }

  async submitForReview(
    ownerUserId: string,
    taskId: string,
    deviceId: string | null,
    input: SubmitReviewRequest,
  ): Promise<{
    workStatus: TaskWorkStatus;
    release: TaskReleaseSummary | null;
    internalNote: string | null;
  }> {
    const now = this.nowFn();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);
      const task = taskRows[0];
      if (!task) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      if (task.workStatus === "ready_to_publish" || task.workStatus === "completed") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Task is currently ${task.workStatus}; start a revision before re-submitting for review`,
        );
      }

      const draftRows = await tx
        .select()
        .from(taskCopyDrafts)
        .where(and(eq(taskCopyDrafts.taskId, taskId), eq(taskCopyDrafts.ownerUserId, ownerUserId)))
        .limit(1);
      const draft = draftRows[0];
      if (!draft) {
        throw new AppContractError(404, "NOT_FOUND", "Task draft not found");
      }

      const maxVerRows = await tx
        .select({
          maxNo: sql<number>`COALESCE(MAX(${taskCopyVersions.versionNo}), 0)`,
        })
        .from(taskCopyVersions)
        .where(
          and(eq(taskCopyVersions.taskId, taskId), eq(taskCopyVersions.ownerUserId, ownerUserId)),
        );
      const nextVersionNo = Number(maxVerRows[0]?.maxNo ?? 0) + 1;

      await tx
        .update(taskCopyVersions)
        .set({ isCurrent: false, supersededAt: now })
        .where(
          and(
            eq(taskCopyVersions.taskId, taskId),
            eq(taskCopyVersions.ownerUserId, ownerUserId),
            eq(taskCopyVersions.isCurrent, true),
          ),
        );

      await tx.insert(taskCopyVersions).values({
        taskId,
        ownerUserId,
        versionNo: nextVersionNo,
        versionKind: "submitted_review",
        isCurrent: true,
        title: draft.title,
        body: draft.body,
        hashtags: draft.hashtags ?? [],
        contentHash: draft.contentHash,
        doubaoPromptRendered: draft.doubaoPromptRendered,
        templateVersionId: draft.templateVersionId,
        createdByDeviceId: deviceId,
        submittedAt: now,
      });

      await tx
        .update(tasks)
        .set({
          workStatus: "pending_review",
          updatedAt: now,
        })
        .where(eq(tasks.id, taskId));

      return {
        workStatus: "pending_review" as const,
        release: null,
        internalNote: input.note ?? null,
      };
    });
  }

  async rejectReview(
    ownerUserId: string,
    taskId: string,
    input: RejectReviewRequest,
  ): Promise<{
    workStatus: TaskWorkStatus;
    release: TaskReleaseSummary | null;
    internalNote: string;
  }> {
    const now = this.nowFn();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select({ id: tasks.id, workStatus: tasks.workStatus })
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);
      const task = taskRows[0];
      if (!task) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }
      if (task.workStatus !== "pending_review") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Only tasks in pending_review can be returned to editing (current: ${task.workStatus})`,
        );
      }

      await tx
        .update(tasks)
        .set({
          workStatus: "editing",
          updatedAt: now,
        })
        .where(eq(tasks.id, taskId));

      return {
        workStatus: "editing" as const,
        release: null,
        internalNote: input.reason,
      };
    });
  }

  /**
   * Atomic release approval & immutable freeze (PRD §6 + Tech Spec §2.3 & §2.4).
   * - Guards against stale review view (draft revision, contentHash, quoteVersion, slot order) -> 409 CONFLICT.
   * - Guards against any unmet copy/check/quote/image prerequisite -> 400 VALIDATION_ERROR with structured details.
   * - Freezes immutable task_copy_versions (released), task_releases (active, was_ever_claimable=true),
   *   and release_assets (sequential sortOrder), superseding any prior suspended release.
   */
  async approveAndFreezeRelease(
    ownerUserId: string,
    taskId: string,
    deviceId: string | null,
    input: ApproveReviewRequest,
  ): Promise<{
    workStatus: TaskWorkStatus;
    release: TaskReleaseSummary;
  }> {
    const now = this.nowFn();
    const approvedDateBj = formatBeijingDate(now);

    const createdReleaseId = await this.db.transaction(async (tx) => {
      // Lock task row first to serialize concurrent approvals/revisions/quote edits
      const lockedTaskRows = await tx
        .select({ id: tasks.id, workStatus: tasks.workStatus })
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);
      const lockedTask = lockedTaskRows[0];
      if (!lockedTask) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }
      if (lockedTask.workStatus !== "pending_review") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Task must be in pending_review before approval (current: ${lockedTask.workStatus})`,
        );
      }

      const { found, summary } = await this.loadReviewContext(tx, ownerUserId, taskId);

      // 1. Stale review view / concurrency guard (PRD §6)
      const driftReasons: string[] = [];
      if (summary.draft.revision !== input.expectedDraftRevision) {
        driftReasons.push(
          `草稿版本已更新（页面看到 r${input.expectedDraftRevision}，最新为 r${summary.draft.revision}）`,
        );
      }
      if (summary.draft.contentHash !== input.expectedContentHash) {
        driftReasons.push("正文内容哈希已变更");
      }
      if (summary.task.quoteVersion !== input.expectedQuoteVersion) {
        driftReasons.push(
          `报价版本已变更（页面看到 V${input.expectedQuoteVersion}，最新为 V${summary.task.quoteVersion}）`,
        );
      }
      if (!slotOrdersMatch(input.expectedSlotAssetOrder, summary.expectedSlotAssetOrder)) {
        driftReasons.push("已选图片、封面或顺序已发生变化");
      }

      if (driftReasons.length > 0) {
        throw new AppContractError(
          409,
          "CONFLICT",
          `审核期间内容已发生变更，请刷新查看最新版本后再定稿：${driftReasons.join("；")}`,
          {
            details: driftReasons.map((message) => ({ path: "review", message })),
          },
        );
      }

      // 2. Blocking eligibility gates ("只有有效版本可以定稿")
      if (summary.blockers.length > 0) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `当前版本存在 ${summary.blockers.length} 项阻止定稿问题，请修正后再试`,
          {
            details: summary.blockers.map((b) => ({
              path: `${b.section}:${b.code}`,
              message: b.message,
            })),
          },
        );
      }

      const unoverriddenWarnings = summary.warnings.filter((w) => !w.overridden);
      if (unoverriddenWarnings.length > 0 && !input.confirmWarningsReviewed) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "存在未复核确认的提醒项（语境风险词/5%重复率/必留信息），请人工核对后勾选确认",
          {
            details: unoverriddenWarnings.map((w) => ({
              path: `checks:${w.code}`,
              message: w.message,
            })),
          },
        );
      }

      // 3. Supersede any previous suspended/active releases on this task (preserving was_ever_claimable=true!)
      await tx
        .update(taskReleases)
        .set({ releaseStatus: "superseded" })
        .where(
          and(
            eq(taskReleases.taskId, taskId),
            eq(taskReleases.ownerUserId, ownerUserId),
            inArray(taskReleases.releaseStatus, ["active", "suspended"]),
          ),
        );

      // 4. Write immutable 'released' task_copy_versions snapshot
      const maxCopyVerRows = await tx
        .select({
          maxNo: sql<number>`COALESCE(MAX(${taskCopyVersions.versionNo}), 0)`,
        })
        .from(taskCopyVersions)
        .where(
          and(eq(taskCopyVersions.taskId, taskId), eq(taskCopyVersions.ownerUserId, ownerUserId)),
        );
      const nextCopyVerNo = Number(maxCopyVerRows[0]?.maxNo ?? 0) + 1;

      await tx
        .update(taskCopyVersions)
        .set({ isCurrent: false, supersededAt: now })
        .where(
          and(
            eq(taskCopyVersions.taskId, taskId),
            eq(taskCopyVersions.ownerUserId, ownerUserId),
            eq(taskCopyVersions.isCurrent, true),
          ),
        );

      const insertedCopyVers = await tx
        .insert(taskCopyVersions)
        .values({
          taskId,
          ownerUserId,
          versionNo: nextCopyVerNo,
          versionKind: "released",
          isCurrent: true,
          title: found.draft.title,
          body: found.draft.body,
          hashtags: found.draft.hashtags ?? [],
          contentHash: found.draft.contentHash,
          doubaoPromptRendered: found.draft.doubaoPromptRendered,
          templateVersionId: found.draft.templateVersionId,
          createdByDeviceId: deviceId,
          submittedAt: now,
        })
        .returning({ id: taskCopyVersions.id });
      const releasedCopyVersionId = insertedCopyVers[0]?.id;
      if (!releasedCopyVersionId) {
        throw new Error("Failed to insert released task_copy_versions row");
      }

      // 5. Allocate next release_no and insert immutable task_releases row
      const maxRelRows = await tx
        .select({
          maxNo: sql<number>`COALESCE(MAX(${taskReleases.releaseNo}), 0)`,
        })
        .from(taskReleases)
        .where(and(eq(taskReleases.taskId, taskId), eq(taskReleases.ownerUserId, ownerUserId)));
      const nextReleaseNo = Number(maxRelRows[0]?.maxNo ?? 0) + 1;

      const quoteSnapshot: Record<string, unknown> = {
        quoteVersion: found.task.quoteVersion,
        hasPrice: found.task.hasPrice,
        items: summary.quoteItems.map((item) => ({
          id: item.id,
          itemName: item.itemName,
          unit: item.unit,
          amount: item.amount,
          scopeNote: item.scopeNote,
          sortOrder: item.sortOrder,
        })),
      };

      const insertedReleases = await tx
        .insert(taskReleases)
        .values({
          ownerUserId,
          platform: found.task.platform,
          accountId: found.task.accountId,
          taskId,
          releaseNo: nextReleaseNo,
          copyVersionId: releasedCopyVersionId,
          contentHash: found.draft.contentHash,
          titleSnapshot: found.draft.title,
          bodySnapshot: found.draft.body,
          hashtagsSnapshot: found.draft.hashtags ?? [],
          quoteSnapshot,
          quoteVersion: found.task.quoteVersion,
          hasPrice: found.task.hasPrice,
          releaseStatus: "active",
          wasEverClaimable: true,
          approvedAt: now,
          approvedDateBj,
        })
        .returning({ id: taskReleases.id });

      const newReleaseId = insertedReleases[0]?.id;
      if (!newReleaseId) {
        throw new Error("Failed to insert task_releases row");
      }

      // 6. Freeze ordered release_assets (ON DELETE RESTRICT on media_assets)
      await tx.insert(releaseAssets).values(
        summary.selectedSlots.map((slot, index) => ({
          releaseId: newReleaseId,
          ownerUserId,
          taskId,
          assetId: slot.asset.id,
          sortOrder: index,
          isCover: slot.isCover,
          boundQuoteVersion: slot.asset.boundQuoteVersion,
          auditSnapshot: {
            slotId: slot.slotId,
            slotType: slot.slotType,
            paragraphRef: slot.paragraphRef,
            fullImageConfirmedAt: slot.asset.fullImageConfirmedAt,
            fullImageConfirmedQuoteVersion: slot.asset.fullImageConfirmedQuoteVersion,
            quoteEditRegionCount: slot.asset.quoteEditRegions.length,
          },
        })),
      );

      // 7. Transition task to ready_to_publish & point active_release_id to new Release
      await tx
        .update(tasks)
        .set({
          workStatus: "ready_to_publish",
          activeReleaseId: newReleaseId,
          updatedAt: now,
        })
        .where(eq(tasks.id, taskId));

      return newReleaseId;
    });

    const releases = await this.loadReleasesForTask(this.db, ownerUserId, taskId);
    const created = releases.find((r) => r.id === createdReleaseId);
    if (!created) {
      throw new Error("Created release not found after commit");
    }

    return {
      workStatus: "ready_to_publish",
      release: created,
    };
  }

  /**
   * Start revision from ready_to_publish or completed (Tech Spec §2.3 & PRD §3.6).
   * IMMEDIATELY suspends any active release (`active -> suspended`, keeping `was_ever_claimable = true`)
   * so mobile/PC old-page copy/download/image claim requests are blocked by ClaimGuard (P1D-02).
   */
  async startRevision(
    ownerUserId: string,
    taskId: string,
    input: StartRevisionRequest,
  ): Promise<{
    workStatus: TaskWorkStatus;
    release: TaskReleaseSummary | null;
    suspendedReleaseId: string | null;
    internalNote: string | null;
  }> {
    const now = this.nowFn();

    const suspendedReleaseId = await this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);
      const task = taskRows[0];
      if (!task) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      if (task.workStatus !== "ready_to_publish" && task.workStatus !== "completed") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Cannot start revision when task status is ${task.workStatus}`,
        );
      }

      let suspendedId: string | null = null;
      const activeReleases = await tx
        .select({ id: taskReleases.id })
        .from(taskReleases)
        .where(
          and(
            eq(taskReleases.taskId, taskId),
            eq(taskReleases.ownerUserId, ownerUserId),
            eq(taskReleases.releaseStatus, "active"),
          ),
        )
        .for("update");

      if (activeReleases.length > 0) {
        suspendedId = activeReleases[0]!.id;
        await tx
          .update(taskReleases)
          .set({ releaseStatus: "suspended" })
          .where(
            and(
              eq(taskReleases.taskId, taskId),
              eq(taskReleases.ownerUserId, ownerUserId),
              eq(taskReleases.releaseStatus, "active"),
            ),
          );
      }

      await tx
        .update(tasks)
        .set({
          workStatus: "editing",
          activeReleaseId: null,
          updatedAt: now,
        })
        .where(eq(tasks.id, taskId));

      return suspendedId;
    });

    const releases = await this.loadReleasesForTask(this.db, ownerUserId, taskId);
    const suspendedRelease = suspendedReleaseId
      ? (releases.find((r) => r.id === suspendedReleaseId) ?? null)
      : null;

    return {
      workStatus: "editing",
      release: suspendedRelease,
      suspendedReleaseId,
      internalNote: input.reason ?? null,
    };
  }
}
