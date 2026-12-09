import { randomUUID } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  checkRuns,
  referencePostRevisions,
  referencePosts,
  taskCopyDrafts,
  tasks,
} from "@work-image/db";
import {
  type BatchCreateTopicGroupRequest,
  type BodyFetchStatus,
  type CheckRunStatus,
  type Platform,
  type TaskAccountProfileSnapshot,
  TaskAccountProfileSnapshotSchema,
  type TaskImageMode,
  type TaskWorkStatus,
  type TopicGroupDetail,
  type TopicGroupReferenceSummary,
  type TopicGroupSiblingItem,
  type TopicGroupSiblingWarning,
  type TopicGroupSummary,
  computeBigramDiceSimilarity,
} from "@work-image/shared";
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { AppContractError } from "../errors.js";
import { computeCopyContentHash } from "./service.js";

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function buildAccountProfileSnapshot(
  account: typeof accounts.$inferSelect,
  now: Date,
): TaskAccountProfileSnapshot {
  return {
    nickname: account.nickname,
    platformAccountCode: account.platformAccountCode,
    platform: account.platform as Platform,
    city: account.city,
    tradeRole: account.tradeRole,
    publicTitle: account.publicTitle,
    serviceArea: account.serviceArea,
    teamAdvantages: Array.isArray(account.teamAdvantages) ? account.teamAdvantages : [],
    defaultTone: account.defaultTone,
    defaultWritingTemplateId: account.defaultWritingTemplateId,
    capturedAt: now.toISOString(),
  };
}

function normalizeTradeLabel(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

function buildSiblingWarnings(siblings: TopicGroupSiblingItem[]): TopicGroupSiblingWarning[] {
  const warnings: TopicGroupSiblingWarning[] = [];

  for (let i = 0; i < siblings.length; i++) {
    for (let j = i + 1; j < siblings.length; j++) {
      const a = siblings[i]!;
      const b = siblings[j]!;

      const tradeA = normalizeTradeLabel(a.tradeFocus ?? a.tradeRole);
      const tradeB = normalizeTradeLabel(b.tradeFocus ?? b.tradeRole);
      const isSameTrade = tradeA.length > 0 && tradeA === tradeB;

      // PRD §5.3: Same-trade siblings must change at least one of openingHook or mainSellingPoint
      if (isSameTrade) {
        const hookA = (a.openingHook ?? "").trim();
        const hookB = (b.openingHook ?? "").trim();
        const pointA = (a.mainSellingPoint ?? "").trim();
        const pointB = (b.mainSellingPoint ?? "").trim();

        const hooksSimilar =
          hookA.length > 0 && hookB.length > 0 && computeBigramDiceSimilarity(hookA, hookB) >= 0.7;
        const pointsSimilar =
          pointA.length > 0 &&
          pointB.length > 0 &&
          computeBigramDiceSimilarity(pointA, pointB) >= 0.7;

        if (hooksSimilar && pointsSimilar) {
          warnings.push({
            kind: "same_trade_similar_angle",
            taskIds: [a.taskId, b.taskId],
            message: `同工种「${a.accountNickname}」与「${b.accountNickname}」的开头切入点与主卖点高度相似，建议至少替换其中一项，或在审核时单篇打回重写。`,
          });
        }
      }

      // Opening/body similarity advisory even when formal 5% exact-12-char dedup hasn't fired
      if (a.hasDraftContent && b.hasDraftContent) {
        const bodySim = computeBigramDiceSimilarity(a.draftBody, b.draftBody);
        const openingSim = computeBigramDiceSimilarity(
          a.draftBody.slice(0, 80),
          b.draftBody.slice(0, 80),
        );
        if (bodySim >= 0.65 || openingSim >= 0.75) {
          warnings.push({
            kind: "high_sibling_text_overlap",
            taskIds: [a.taskId, b.taskId],
            message: `「${a.accountNickname}」与「${b.accountNickname}」成稿开头或正文措辞高度接近（开头相似度 ${Math.round(openingSim * 100)}%），请人工核对是否需要单篇退回按工种改写。`,
          });
        }
      }
    }
  }

  return warnings;
}

export class TopicGroupsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  async batchCreate(
    ownerUserId: string,
    deviceId: string,
    input: BatchCreateTopicGroupRequest,
  ): Promise<TopicGroupDetail> {
    const now = this.nowFn();

    // Prevent duplicate accountId in one batch create
    const seenAccountIds = new Set<string>();
    for (const target of input.targets) {
      if (seenAccountIds.has(target.accountId)) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `同源批量建组包含重复账号 ${target.accountId}，请每个账号仅勾选一次`,
        );
      }
      seenAccountIds.add(target.accountId);
    }

    const topicGroupId = await this.db.transaction(async (tx) => {
      const refRows = await tx
        .select()
        .from(referencePosts)
        .where(
          and(
            eq(referencePosts.id, input.referencePostId),
            eq(referencePosts.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      const refPost = refRows[0];
      if (!refPost) {
        throw new AppContractError(404, "NOT_FOUND", "Reference post not found");
      }

      let resolvedRevId: string | null = refPost.currentRevisionId ?? null;
      if (input.referencePostRevisionId) {
        const revRows = await tx
          .select({ id: referencePostRevisions.id })
          .from(referencePostRevisions)
          .where(
            and(
              eq(referencePostRevisions.id, input.referencePostRevisionId),
              eq(referencePostRevisions.postId, refPost.id),
              eq(referencePostRevisions.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);
        if (!revRows[0]) {
          throw new AppContractError(404, "NOT_FOUND", "Reference post revision not found");
        }
        resolvedRevId = revRows[0].id;
      }

      const targetIds = Array.from(seenAccountIds);
      const accountRows = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, targetIds)));

      const accountMap = new Map(accountRows.map((a) => [a.id, a]));
      for (const id of targetIds) {
        if (!accountMap.has(id)) {
          throw new AppContractError(404, "NOT_FOUND", `Target account ${id} not found`);
        }
      }

      const groupId = randomUUID();
      for (const target of input.targets) {
        const acc = accountMap.get(target.accountId)!;
        const snapshot = buildAccountProfileSnapshot(acc, now);

        const inserted = await tx
          .insert(tasks)
          .values({
            ownerUserId,
            platform: acc.platform,
            accountId: acc.id,
            referencePostId: refPost.id,
            referencePostRevisionId: resolvedRevId,
            topicGroupId: groupId,
            workStatus: "pending_copy",
            accountProfileSnapshot: snapshot as unknown as Record<string, unknown>,
            topicAngle: target.topicAngle ?? (refPost.title ? `参考选题：${refPost.title}` : null),
            tradeFocus: target.tradeFocus ?? acc.tradeRole ?? null,
            openingHook: target.openingHook ?? null,
            mainSellingPoint: target.mainSellingPoint ?? null,
            confirmedFacts: target.confirmedFacts,
            mustKeepItems: target.mustKeepItems,
            selectedComments: target.selectedComments,
            imageMode: target.imageMode,
            sharedSceneVars: {},
            quoteVersion: 1,
            hasPrice: false,
          })
          .returning({ id: tasks.id });

        const created = inserted[0]!;
        await tx.insert(taskCopyDrafts).values({
          taskId: created.id,
          ownerUserId,
          title: "",
          body: "",
          hashtags: [],
          contentHash: computeCopyContentHash("", "", []),
          revision: 1,
          updatedByDeviceId: deviceId,
          updatedAt: now,
        });
      }

      return groupId;
    });

    return this.getGroupDetail(ownerUserId, topicGroupId);
  }

  async listGroups(ownerUserId: string): Promise<TopicGroupSummary[]> {
    const rows = await this.db
      .select({
        task: tasks,
        accountNickname: accounts.nickname,
      })
      .from(tasks)
      .innerJoin(
        accounts,
        and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
      )
      .where(
        and(
          eq(tasks.ownerUserId, ownerUserId),
          isNull(tasks.deletedAt),
          isNotNull(tasks.topicGroupId),
        ),
      )
      .orderBy(desc(tasks.updatedAt));

    if (rows.length === 0) return [];

    const refIds = Array.from(
      new Set(rows.map((r) => r.task.referencePostId).filter((id): id is string => Boolean(id))),
    );
    const refMap = new Map<string, TopicGroupReferenceSummary>();
    if (refIds.length > 0) {
      const refRows = await this.db
        .select()
        .from(referencePosts)
        .where(and(eq(referencePosts.ownerUserId, ownerUserId), inArray(referencePosts.id, refIds)));
      for (const ref of refRows) {
        refMap.set(ref.id, {
          id: ref.id,
          title: ref.title,
          url: ref.url,
          bodyFetchStatus: ref.bodyFetchStatus as BodyFetchStatus,
          publishedDateBj: ref.publishedDateBj,
        });
      }
    }

    const groupMap = new Map<
      string,
      {
        topicGroupId: string;
        referencePostId: string | null;
        totalTasks: number;
        statusCounts: TopicGroupSummary["statusCounts"];
        accountNicknames: string[];
        latestUpdatedAt: Date;
      }
    >();

    for (const row of rows) {
      const gid = row.task.topicGroupId!;
      let entry = groupMap.get(gid);
      if (!entry) {
        entry = {
          topicGroupId: gid,
          referencePostId: row.task.referencePostId,
          totalTasks: 0,
          statusCounts: {
            pendingCopy: 0,
            editing: 0,
            pendingReview: 0,
            readyToPublish: 0,
            completed: 0,
          },
          accountNicknames: [],
          latestUpdatedAt: row.task.updatedAt,
        };
        groupMap.set(gid, entry);
      }

      entry.totalTasks += 1;
      if (!entry.referencePostId && row.task.referencePostId) {
        entry.referencePostId = row.task.referencePostId;
      }
      if (row.task.updatedAt > entry.latestUpdatedAt) {
        entry.latestUpdatedAt = row.task.updatedAt;
      }
      if (!entry.accountNicknames.includes(row.accountNickname)) {
        entry.accountNicknames.push(row.accountNickname);
      }
      switch (row.task.workStatus as TaskWorkStatus) {
        case "pending_copy":
          entry.statusCounts.pendingCopy += 1;
          break;
        case "editing":
          entry.statusCounts.editing += 1;
          break;
        case "pending_review":
          entry.statusCounts.pendingReview += 1;
          break;
        case "ready_to_publish":
          entry.statusCounts.readyToPublish += 1;
          break;
        case "completed":
          entry.statusCounts.completed += 1;
          break;
      }
    }

    return Array.from(groupMap.values())
      .sort((a, b) => b.latestUpdatedAt.getTime() - a.latestUpdatedAt.getTime())
      .map((entry) => ({
        topicGroupId: entry.topicGroupId,
        referencePost: entry.referencePostId ? (refMap.get(entry.referencePostId) ?? null) : null,
        totalTasks: entry.totalTasks,
        statusCounts: entry.statusCounts,
        accountNicknames: entry.accountNicknames,
        latestUpdatedAt: entry.latestUpdatedAt.toISOString(),
      }));
  }

  async getGroupDetail(ownerUserId: string, topicGroupId: string): Promise<TopicGroupDetail> {
    const joined = await this.db
      .select({
        task: tasks,
        account: accounts,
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
      .where(
        and(
          eq(tasks.ownerUserId, ownerUserId),
          eq(tasks.topicGroupId, topicGroupId),
          isNull(tasks.deletedAt),
        ),
      )
      .orderBy(asc(tasks.createdAt), asc(tasks.id));

    if (joined.length === 0) {
      throw new AppContractError(404, "NOT_FOUND", "Topic group not found");
    }

    const refPostId = joined.find((r) => r.task.referencePostId)?.task.referencePostId ?? null;
    let referencePost: TopicGroupReferenceSummary | null = null;
    if (refPostId) {
      const refRows = await this.db
        .select()
        .from(referencePosts)
        .where(and(eq(referencePosts.id, refPostId), eq(referencePosts.ownerUserId, ownerUserId)))
        .limit(1);
      if (refRows[0]) {
        referencePost = {
          id: refRows[0].id,
          title: refRows[0].title,
          url: refRows[0].url,
          bodyFetchStatus: refRows[0].bodyFetchStatus as BodyFetchStatus,
          publishedDateBj: refRows[0].publishedDateBj,
        };
      }
    }

    const taskIds = joined.map((r) => r.task.id);
    const builtinChecks = await this.db
      .select()
      .from(checkRuns)
      .where(
        and(
          eq(checkRuns.ownerUserId, ownerUserId),
          eq(checkRuns.checkType, "builtin"),
          inArray(checkRuns.taskId, taskIds),
        ),
      )
      .orderBy(desc(checkRuns.createdAt));

    const latestCheckByTask = new Map<string, typeof checkRuns.$inferSelect>();
    for (const chk of builtinChecks) {
      if (!latestCheckByTask.has(chk.taskId)) {
        latestCheckByTask.set(chk.taskId, chk);
      }
    }

    const siblings: TopicGroupSiblingItem[] = joined.map((row) => {
      const parsedSnap = TaskAccountProfileSnapshotSchema.safeParse(
        row.task.accountProfileSnapshot,
      );
      const snap = parsedSnap.success ? parsedSnap.data : null;
      const latestCheck = latestCheckByTask.get(row.task.id) ?? null;
      const draftHash = row.draft.contentHash.trim();

      return {
        taskId: row.task.id,
        accountId: row.account.id,
        accountNickname: row.account.nickname,
        accountPlatformCode: row.account.platformAccountCode,
        platform: row.task.platform as Platform,
        city: snap?.city ?? row.account.city,
        tradeRole: snap?.tradeRole ?? row.account.tradeRole,
        workStatus: row.task.workStatus as TaskWorkStatus,
        topicAngle: row.task.topicAngle,
        tradeFocus: row.task.tradeFocus,
        openingHook: row.task.openingHook,
        mainSellingPoint: row.task.mainSellingPoint,
        selectedComments: toStringArray(row.task.selectedComments),
        imageMode: row.task.imageMode as TaskImageMode,
        draftTitle: row.draft.title,
        draftBody: row.draft.body,
        draftHashtags: Array.isArray(row.draft.hashtags) ? row.draft.hashtags : [],
        draftBatchToken: row.draft.batchToken,
        draftRevision: row.draft.revision,
        hasDraftContent: row.draft.body.trim().length > 0,
        draftUpdatedAt: row.draft.updatedAt.toISOString(),
        latestBuiltinCheck: latestCheck
          ? {
              status: latestCheck.status as CheckRunStatus,
              isFresh: latestCheck.contentHash.trim() === draftHash,
              charCount: latestCheck.charCount,
              dupNumerator: latestCheck.dupNumerator,
              dupDenominator: latestCheck.dupDenominator,
              dupRatio: latestCheck.dupRatio !== null ? Number(latestCheck.dupRatio) : null,
            }
          : null,
      };
    });

    return {
      topicGroupId,
      referencePost,
      siblings,
      siblingWarnings: buildSiblingWarnings(siblings),
    };
  }
}
