import { randomUUID } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  patrolAccountResults,
  patrolRuns,
  postComments,
  postMetricSnapshots,
  postUserReadStates,
  referencePosts,
  taskCopyDrafts,
  tasks,
} from "@work-image/db";
import {
  type BodyFetchStatus,
  type CommentForDeltaInput,
  type GetPatrolCandidatesQuery,
  type MetricSnapshotInput,
  type OldPostDeltaEvaluation,
  type PatrolCandidateCard,
  type PatrolCandidatesDashboardResponse,
  type PatrolFailedAccountItem,
  type PatrolRunMode,
  type PatrolRunSummary,
  type Platform,
  type PostReadType,
  type SameDayAgeEvaluation,
  type SelectTasksFromCandidateRequest,
  type SelectTasksFromCandidateResponse,
  type TaskAccountProfileSnapshot,
  type TaskWorkStatus,
  calculateBeijingDayAge,
  compareSnapshotsNewestFirst,
  evaluateOldPostDelta,
  evaluateSameDayAgeBaseline,
  formatBeijingDate,
} from "@work-image/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { AppContractError } from "../errors.js";
import { computeCopyContentHash } from "../tasks/service.js";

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

function buildSameDayAgeReason(evalResult: SameDayAgeEvaluation): string {
  const dayLabel = evalResult.dayAge !== null ? `第${evalResult.dayAge}天` : "发布日未知";
  if (evalResult.tier === "above_normal") {
    const parts: string[] = [];
    if (evalResult.likes.triggered && evalResult.likes.peerMedian !== null) {
      parts.push(
        `点赞${evalResult.likes.actualValue ?? 0}（同号${evalResult.likes.peerSampleCount}篇中位数${evalResult.likes.peerMedian}的${evalResult.likes.ratioToMedian?.toFixed(2) ?? evalResult.ratioThreshold}倍）`,
      );
    }
    if (evalResult.comments.triggered && evalResult.comments.peerMedian !== null) {
      parts.push(
        `评论${evalResult.comments.actualValue ?? 0}（同号${evalResult.comments.peerSampleCount}篇中位数${evalResult.comments.peerMedian}，+${evalResult.comments.deltaFromMedian ?? 0}条）`,
      );
    }
    return `${dayLabel}高于平时：${parts.join("；")}`;
  }

  const likesText = evalResult.likes.actualValue !== null ? `${evalResult.likes.actualValue}赞` : "点赞未知";
  const commentsText =
    evalResult.comments.actualValue !== null ? `${evalResult.comments.actualValue}评` : "评论未知";
  if (evalResult.dayAge === null) {
    return `发布日未知（${likesText} / ${commentsText}），仅展示可见数据`;
  }
  const maxPeers = Math.max(evalResult.likes.peerSampleCount, evalResult.comments.peerSampleCount);
  if (maxPeers < evalResult.minPeerSamples) {
    return `${dayLabel}值得看看：${likesText} / ${commentsText}（同日龄样本${maxPeers}/${evalResult.minPeerSamples}篇，暂不作倍数比较）`;
  }
  if (evalResult.likes.peerMedian === 0 && evalResult.comments.peerMedian === 0) {
    return `${dayLabel}值得看看：${likesText} / ${commentsText}（同日龄中位数为0，仅展示实测值）`;
  }
  return `${dayLabel}值得看看：${likesText} / ${commentsText}（未达${evalResult.ratioThreshold}倍门槛）`;
}

function buildOldPostReflowReason(delta: OldPostDeltaEvaluation): string {
  const baselineLabel = delta.baselineType === "human_read" ? "距上次查看" : "距首次收录";
  const elapsedLabel =
    delta.elapsedHoursSinceBaseline >= 24
      ? `${Math.round(delta.elapsedHoursSinceBaseline / 24)}天`
      : `${delta.elapsedHoursSinceBaseline}小时`;

  const parts: string[] = [];
  if (delta.triggerReasons.includes("new_inquiry_comment")) {
    parts.push(`新增${delta.traceableNewInquiryCount}条明确询价/接单评论`);
  }
  if (delta.triggerReasons.includes("likes_delta") && delta.likesDelta !== null) {
    parts.push(`新增${delta.likesDelta}赞`);
  }
  if (delta.triggerReasons.includes("comments_delta") && delta.commentsDelta !== null) {
    parts.push(`新增${delta.commentsDelta}条评论`);
  }
  return `${baselineLabel}${elapsedLabel}：${parts.join("、")}`;
}

export class PatrolCandidatesService {
  constructor(
    private readonly db: AppDatabase,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  private async buildRunSummary(
    ownerUserId: string,
    runRow: typeof patrolRuns.$inferSelect | undefined,
  ): Promise<PatrolRunSummary | null> {
    if (!runRow) return null;

    const bodyStats = await this.db
      .select({
        bodyFetchStatus: referencePosts.bodyFetchStatus,
        cnt: sql<number>`count(DISTINCT ${referencePosts.id})::int`,
      })
      .from(postMetricSnapshots)
      .innerJoin(
        referencePosts,
        and(
          eq(postMetricSnapshots.postId, referencePosts.id),
          eq(postMetricSnapshots.ownerUserId, referencePosts.ownerUserId),
        ),
      )
      .where(
        and(
          eq(postMetricSnapshots.patrolRunId, runRow.id),
          eq(postMetricSnapshots.ownerUserId, ownerUserId),
        ),
      )
      .groupBy(referencePosts.bodyFetchStatus);

    let bodyAvailableCount = 0;
    let bodyMissingCount = 0;
    for (const row of bodyStats) {
      if (row.bodyFetchStatus === "ok" || row.bodyFetchStatus === "manual_filled") {
        bodyAvailableCount += row.cnt;
      } else {
        bodyMissingCount += row.cnt;
      }
    }

    const totalBodies = bodyAvailableCount + bodyMissingCount;
    const completedAccountsCount =
      runRow.validCount + runRow.partialCount + runRow.failedCount + runRow.pendingProfileCount;
    const validCoverageRatio =
      runRow.totalAccounts > 0
        ? Number((runRow.validCount / runRow.totalAccounts).toFixed(4))
        : 0;
    const hasCoverageGap =
      runRow.partialCount > 0 || runRow.failedCount > 0 || runRow.pendingProfileCount > 0;

    return {
      id: runRow.id,
      platform: runRow.platform as Platform,
      mode: runRow.mode as PatrolRunMode,
      adapterName: runRow.adapterName,
      coverage: {
        totalAccounts: runRow.totalAccounts,
        validCount: runRow.validCount,
        partialCount: runRow.partialCount,
        failedCount: runRow.failedCount,
        pendingProfileCount: runRow.pendingProfileCount,
        completedAccountsCount,
        validCoverageRatio,
        hasCoverageGap,
        bodyAvailableCount,
        bodyMissingCount,
        bodyAvailabilityRatio:
          totalBodies > 0 ? Number((bodyAvailableCount / totalBodies).toFixed(4)) : null,
      },
      firstCandidateAt: runRow.firstCandidateAt ? runRow.firstCandidateAt.toISOString() : null,
      startedAt: runRow.startedAt.toISOString(),
      finishedAt: runRow.finishedAt ? runRow.finishedAt.toISOString() : null,
    };
  }

  /**
   * Build the homepage patrol overview + 3-bucket candidate dashboard (`aboveNormal`, `oldPostReflow`, `worthWatching`).
   * Strictly read-only: opening homepage NEVER creates or modifies `post_user_read_states` (PRD §3.3.6).
   */
  async getCandidatesDashboard(
    ownerUserId: string,
    query: GetPatrolCandidatesQuery,
  ): Promise<Omit<PatrolCandidatesDashboardResponse, "requestId">> {
    const now = this.nowFn();
    const todayBj = formatBeijingDate(now);

    // 1. Load company accounts overview for this platform
    const accountRows = await this.db
      .select({
        id: accounts.id,
        nickname: accounts.nickname,
        platformAccountCode: accounts.platformAccountCode,
        profileUrl: accounts.profileUrl,
        profileBindStatus: accounts.profileBindStatus,
        isMyPostingAccount: accounts.isMyPostingAccount,
      })
      .from(accounts)
      .where(and(eq(accounts.ownerUserId, ownerUserId), eq(accounts.platform, query.platform)));

    const accountMap = new Map(accountRows.map((a) => [a.id, a]));
    let boundProfileCount = 0;
    let pendingProfileCount = 0;
    let fixedPostingCount = 0;
    for (const acc of accountRows) {
      if (acc.profileUrl && acc.profileBindStatus !== "pending_profile") {
        boundProfileCount += 1;
      } else {
        pendingProfileCount += 1;
      }
      if (acc.isMyPostingAccount) {
        fixedPostingCount += 1;
      }
    }

    // 2. Load latest recent run (scheduled_0900 / manual_boot) & latest history_backfill run separately (PRD §3.3.1)
    const recentRunRows = await this.db
      .select()
      .from(patrolRuns)
      .where(
        and(
          eq(patrolRuns.ownerUserId, ownerUserId),
          eq(patrolRuns.platform, query.platform),
          inArray(patrolRuns.mode, ["scheduled_0900", "manual_boot"]),
        ),
      )
      .orderBy(desc(patrolRuns.startedAt))
      .limit(1);

    const historyRunRows = await this.db
      .select()
      .from(patrolRuns)
      .where(
        and(
          eq(patrolRuns.ownerUserId, ownerUserId),
          eq(patrolRuns.platform, query.platform),
          eq(patrolRuns.mode, "history_backfill"),
        ),
      )
      .orderBy(desc(patrolRuns.startedAt))
      .limit(1);

    const latestRecentRunRow = recentRunRows[0];
    const latestHistoryRunRow = historyRunRows[0];
    const latestRecentRun = await this.buildRunSummary(ownerUserId, latestRecentRunRow);
    const latestHistoryRun = await this.buildRunSummary(ownerUserId, latestHistoryRunRow);

    // Failed or partial accounts from latest recent run for one-click single-account retry
    const failedAccounts: PatrolFailedAccountItem[] = [];
    if (latestRecentRunRow) {
      const badResults = await this.db
        .select()
        .from(patrolAccountResults)
        .where(
          and(
            eq(patrolAccountResults.patrolRunId, latestRecentRunRow.id),
            eq(patrolAccountResults.ownerUserId, ownerUserId),
            inArray(patrolAccountResults.status, ["failed", "partial"]),
          ),
        )
        .orderBy(desc(patrolAccountResults.observedAt));

      for (const r of badResults) {
        const acc = accountMap.get(r.accountId);
        if (!acc) continue;
        failedAccounts.push({
          patrolRunId: r.patrolRunId,
          accountId: r.accountId,
          accountNickname: acc.nickname,
          accountPlatformCode: acc.platformAccountCode,
          status: r.status as "failed" | "partial",
          errorCode: r.errorCode,
          missingFields: Array.isArray(r.missingFields) ? r.missingFields : [],
          observedAt: r.observedAt.toISOString(),
        });
      }
    }

    // 3. Load all reference posts for this platform (optionally filtered by accountId)
    const postConditions = [
      eq(referencePosts.ownerUserId, ownerUserId),
      eq(referencePosts.platform, query.platform),
    ];
    if (query.accountId) {
      postConditions.push(eq(referencePosts.accountId, query.accountId));
    }
    const postRows = await this.db
      .select()
      .from(referencePosts)
      .where(and(...postConditions));

    if (postRows.length === 0) {
      return {
        todayBeijingDate: todayBj,
        platform: query.platform,
        ratioThreshold: query.ratioThreshold,
        recentDays: query.recentDays,
        patrolOverview: {
          totalAccounts: accountRows.length,
          boundProfileCount,
          pendingProfileCount,
          fixedPostingCount,
          latestRecentRun,
          latestHistoryRun,
          failedAccounts,
        },
        counts: {
          aboveNormalCount: 0,
          worthWatchingCount: 0,
          oldPostReflowCount: 0,
          totalActiveCandidates: 0,
          inspectedPostsCount: 0,
        },
        aboveNormal: [],
        worthWatching: [],
        oldPostReflow: [],
        emptyStateReason:
          accountRows.length === 0
            ? "尚未导入公司账号，请先在「账号资料卡」导入或新建公司账号。"
            : "当前暂无可评估的巡查作品快照，可点击「启动巡查」或补录主页链接。",
      };
    }

    // Load all metric snapshots for this owner + platform so peer baselines are exact per account
    const allAccountIds = Array.from(new Set(postRows.map((p) => p.accountId)));
    const allPostIdsForPeerScope = await this.db
      .select({ id: referencePosts.id, accountId: referencePosts.accountId })
      .from(referencePosts)
      .where(
        and(
          eq(referencePosts.ownerUserId, ownerUserId),
          eq(referencePosts.platform, query.platform),
          inArray(referencePosts.accountId, allAccountIds),
        ),
      );
    const postToAccount = new Map(allPostIdsForPeerScope.map((p) => [p.id, p.accountId]));
    const peerScopePostIds = allPostIdsForPeerScope.map((p) => p.id);

    const allSnapshots =
      peerScopePostIds.length > 0
        ? await this.db
            .select()
            .from(postMetricSnapshots)
            .where(
              and(
                eq(postMetricSnapshots.ownerUserId, ownerUserId),
                inArray(postMetricSnapshots.postId, peerScopePostIds),
              ),
            )
        : [];

    const snapshotsByPost = new Map<string, Array<typeof postMetricSnapshots.$inferSelect>>();
    const snapshotsByAccount = new Map<string, MetricSnapshotInput[]>();

    for (const snap of allSnapshots) {
      const list = snapshotsByPost.get(snap.postId) ?? [];
      list.push(snap);
      snapshotsByPost.set(snap.postId, list);

      const accId = postToAccount.get(snap.postId);
      if (accId) {
        const accList = snapshotsByAccount.get(accId) ?? [];
        accList.push({
          id: snap.id,
          postId: snap.postId,
          observedAt: snap.observedAt,
          observationAttemptNo: snap.observationAttemptNo,
          dayAge: snap.dayAge,
          likesCount: snap.likesCount,
          commentsCount: snap.commentsCount,
        });
        snapshotsByAccount.set(accId, accList);
      }
    }

    const targetPostIds = postRows.map((p) => p.id);
    const allComments = await this.db
      .select()
      .from(postComments)
      .where(
        and(eq(postComments.ownerUserId, ownerUserId), inArray(postComments.postId, targetPostIds)),
      );
    const commentsByPost = new Map<string, Array<typeof postComments.$inferSelect>>();
    for (const c of allComments) {
      const list = commentsByPost.get(c.postId) ?? [];
      list.push(c);
      commentsByPost.set(c.postId, list);
    }

    const allReadStates = await this.db
      .select()
      .from(postUserReadStates)
      .where(
        and(
          eq(postUserReadStates.ownerUserId, ownerUserId),
          inArray(postUserReadStates.postId, targetPostIds),
        ),
      );
    const readStateByPost = new Map(allReadStates.map((r) => [r.postId, r]));

    // 4. Evaluate each post into `aboveNormal`, `worthWatching`, or `oldPostReflow`
    const aboveNormal: PatrolCandidateCard[] = [];
    const worthWatching: PatrolCandidateCard[] = [];
    const oldPostReflow: PatrolCandidateCard[] = [];
    let inspectedPostsCount = 0;

    for (const post of postRows) {
      const postSnaps = snapshotsByPost.get(post.id);
      if (!postSnaps || postSnaps.length === 0) continue;

      const acc = accountMap.get(post.accountId);
      if (!acc) continue;

      inspectedPostsCount += 1;

      const sortedNewestFirst = [...postSnaps].sort(compareSnapshotsNewestFirst);
      const snapById = new Map(postSnaps.map((s) => [s.id, s]));
      const latestSnap =
        (post.latestSnapshotId ? snapById.get(post.latestSnapshotId) : undefined) ??
        sortedNewestFirst[0]!;

      const readState = readStateByPost.get(post.id) ?? null;
      const postCommentRows = commentsByPost.get(post.id) ?? [];

      const commentInputs: CommentForDeltaInput[] = postCommentRows.map((c) => ({
        id: c.id,
        platformCommentId: c.platformCommentId,
        isTraceable: c.isTraceable,
        authorName: c.authorName,
        content: c.content,
        commentedAt: c.commentedAt,
        isInquiryDetected: c.isInquiryDetected,
      }));

      // Compute oldPostDeltaEvaluation (works for both old posts & post-read re-trigger on recent posts)
      const baselineType = readState ? "human_read" : "initial_ingest";
      const baselineSnap = readState
        ? snapById.get(readState.baselineSnapshotId)
        : (post.firstSnapshotId ? snapById.get(post.firstSnapshotId) : undefined) ??
          sortedNewestFirst[sortedNewestFirst.length - 1];

      const oldPostDeltaEvaluation = baselineSnap
        ? evaluateOldPostDelta({
            baselineType,
            baselineSnapshot: {
              id: baselineSnap.id,
              postId: baselineSnap.postId,
              observedAt: baselineSnap.observedAt,
              observationAttemptNo: baselineSnap.observationAttemptNo,
              dayAge: baselineSnap.dayAge,
              likesCount: baselineSnap.likesCount,
              commentsCount: baselineSnap.commentsCount,
            },
            latestSnapshot: {
              id: latestSnap.id,
              postId: latestSnap.postId,
              observedAt: latestSnap.observedAt,
              observationAttemptNo: latestSnap.observationAttemptNo,
              dayAge: latestSnap.dayAge,
              likesCount: latestSnap.likesCount,
              commentsCount: latestSnap.commentsCount,
            },
            comments: commentInputs,
          })
        : null;

      // Determine Beijing natural-day age for new vs old cutoff (PRD §3.3: <= 14 days recent, > 14 days old)
      const ageForCutoff = post.publishedDateBj
        ? calculateBeijingDayAge(post.publishedDateBj, todayBj)
        : latestSnap.dayAge;
      const isOldPost = ageForCutoff !== null && ageForCutoff > query.recentDays;

      const commentById = new Map(postCommentRows.map((c) => [c.id, c]));
      const newInquiryHighlights = (oldPostDeltaEvaluation?.traceableNewInquiryIds ?? [])
        .map((id) => commentById.get(id))
        .filter(
          (c): c is typeof postComments.$inferSelect & { commentedAt: Date } =>
            Boolean(c && c.commentedAt),
        )
        .map((c) => ({
          id: c.id,
          authorName: c.authorName,
          content: c.content,
          commentedAt: c.commentedAt.toISOString(),
        }));

      const formattedReadState = readState
        ? {
            postId: readState.postId,
            lastReadType: readState.lastReadType as PostReadType,
            baselineSnapshotId: readState.baselineSnapshotId,
            baselineObservedAt: readState.baselineObservedAt.toISOString(),
            readAt: readState.readAt.toISOString(),
          }
        : null;

      if (isOldPost) {
        // Old posts (> 14d) surface on homepage ONLY when oldPostDeltaEvaluation.shouldReflow === true
        if (!oldPostDeltaEvaluation || !oldPostDeltaEvaluation.shouldReflow) {
          continue;
        }
        oldPostReflow.push({
          postId: post.id,
          accountId: post.accountId,
          accountNickname: acc.nickname,
          accountPlatformCode: acc.platformAccountCode,
          platform: post.platform as Platform,
          platformPostId: post.platformPostId,
          url: post.url,
          title: post.title,
          bodyFetchStatus: post.bodyFetchStatus as BodyFetchStatus,
          publishedAt: post.publishedAt ? post.publishedAt.toISOString() : null,
          publishedDateBj: post.publishedDateBj,
          latestSnapshotId: latestSnap.id,
          latestObservedAt: latestSnap.observedAt.toISOString(),
          dayAge: latestSnap.dayAge,
          likesCount: latestSnap.likesCount,
          commentsCount: latestSnap.commentsCount,
          bucket: "old_post_reflow",
          isRead: false,
          readState: formattedReadState,
          sameDayAgeEvaluation: null,
          oldPostDeltaEvaluation,
          newInquiryHighlights,
          reasonSummary: buildOldPostReflowReason(oldPostDeltaEvaluation),
        });
        continue;
      }

      // Recent post (<= 14 days, or publishedDateBj unknown)
      const sameDayAgeEvaluation = evaluateSameDayAgeBaseline({
        targetPostId: post.id,
        targetLatestSnapshot: {
          id: latestSnap.id,
          postId: latestSnap.postId,
          observedAt: latestSnap.observedAt,
          observationAttemptNo: latestSnap.observationAttemptNo,
          dayAge: latestSnap.dayAge,
          likesCount: latestSnap.likesCount,
          commentsCount: latestSnap.commentsCount,
        },
        accountSnapshots: snapshotsByAccount.get(post.accountId) ?? [],
        options: {
          ratioThreshold: query.ratioThreshold,
        },
      });

      // If operator already read/dismissed this recent post:
      // - If new post-read growth hits reflow threshold -> surface in oldPostReflow as re-triggered reminder!
      // - Else -> reminder collapsed (`isRead = true`), hidden unless `includeRead = true`.
      if (readState) {
        if (oldPostDeltaEvaluation?.shouldReflow) {
          oldPostReflow.push({
            postId: post.id,
            accountId: post.accountId,
            accountNickname: acc.nickname,
            accountPlatformCode: acc.platformAccountCode,
            platform: post.platform as Platform,
            platformPostId: post.platformPostId,
            url: post.url,
            title: post.title,
            bodyFetchStatus: post.bodyFetchStatus as BodyFetchStatus,
            publishedAt: post.publishedAt ? post.publishedAt.toISOString() : null,
            publishedDateBj: post.publishedDateBj,
            latestSnapshotId: latestSnap.id,
            latestObservedAt: latestSnap.observedAt.toISOString(),
            dayAge: latestSnap.dayAge,
            likesCount: latestSnap.likesCount,
            commentsCount: latestSnap.commentsCount,
            bucket: "old_post_reflow",
            isRead: false,
            readState: formattedReadState,
            sameDayAgeEvaluation,
            oldPostDeltaEvaluation,
            newInquiryHighlights,
            reasonSummary: buildOldPostReflowReason(oldPostDeltaEvaluation),
          });
          continue;
        }
        if (!query.includeRead) {
          continue;
        }
      }

      const card: PatrolCandidateCard = {
        postId: post.id,
        accountId: post.accountId,
        accountNickname: acc.nickname,
        accountPlatformCode: acc.platformAccountCode,
        platform: post.platform as Platform,
        platformPostId: post.platformPostId,
        url: post.url,
        title: post.title,
        bodyFetchStatus: post.bodyFetchStatus as BodyFetchStatus,
        publishedAt: post.publishedAt ? post.publishedAt.toISOString() : null,
        publishedDateBj: post.publishedDateBj,
        latestSnapshotId: latestSnap.id,
        latestObservedAt: latestSnap.observedAt.toISOString(),
        dayAge: latestSnap.dayAge,
        likesCount: latestSnap.likesCount,
        commentsCount: latestSnap.commentsCount,
        bucket: sameDayAgeEvaluation.tier,
        isRead: Boolean(readState),
        readState: formattedReadState,
        sameDayAgeEvaluation,
        oldPostDeltaEvaluation,
        newInquiryHighlights,
        reasonSummary: buildSameDayAgeReason(sameDayAgeEvaluation),
      };

      if (sameDayAgeEvaluation.tier === "above_normal") {
        aboveNormal.push(card);
      } else {
        worthWatching.push(card);
      }
    }

    // Deterministic sorting inside each bucket
    aboveNormal.sort((a, b) => {
      const ratioA = Math.max(
        a.sameDayAgeEvaluation?.likes.ratioToMedian ?? 0,
        a.sameDayAgeEvaluation?.comments.ratioToMedian ?? 0,
      );
      const ratioB = Math.max(
        b.sameDayAgeEvaluation?.likes.ratioToMedian ?? 0,
        b.sameDayAgeEvaluation?.comments.ratioToMedian ?? 0,
      );
      if (ratioB !== ratioA) return ratioB - ratioA;
      const likesDiff = (b.likesCount ?? -1) - (a.likesCount ?? -1);
      if (likesDiff !== 0) return likesDiff;
      return b.latestObservedAt.localeCompare(a.latestObservedAt);
    });

    oldPostReflow.sort((a, b) => {
      const inqDiff =
        (b.oldPostDeltaEvaluation?.traceableNewInquiryCount ?? 0) -
        (a.oldPostDeltaEvaluation?.traceableNewInquiryCount ?? 0);
      if (inqDiff !== 0) return inqDiff;
      const likesDiff =
        (b.oldPostDeltaEvaluation?.likesDelta ?? -1) - (a.oldPostDeltaEvaluation?.likesDelta ?? -1);
      if (likesDiff !== 0) return likesDiff;
      const cmtDiff =
        (b.oldPostDeltaEvaluation?.commentsDelta ?? -1) -
        (a.oldPostDeltaEvaluation?.commentsDelta ?? -1);
      if (cmtDiff !== 0) return cmtDiff;
      return b.latestObservedAt.localeCompare(a.latestObservedAt);
    });

    worthWatching.sort((a, b) => {
      const likesDiff = (b.likesCount ?? -1) - (a.likesCount ?? -1);
      if (likesDiff !== 0) return likesDiff;
      const cmtDiff = (b.commentsCount ?? -1) - (a.commentsCount ?? -1);
      if (cmtDiff !== 0) return cmtDiff;
      return b.latestObservedAt.localeCompare(a.latestObservedAt);
    });

    const totalActiveCandidates =
      aboveNormal.length + worthWatching.length + oldPostReflow.length;

    let emptyStateReason: string | null = null;
    if (totalActiveCandidates === 0) {
      if (inspectedPostsCount === 0) {
        emptyStateReason = "已查范围内暂无带指标快照的作品，可启动巡查或前往参考作品库手工收录。";
      } else {
        emptyStateReason = `已评估 ${inspectedPostsCount} 篇作品，当前均已处理或未达到旧帖回流门槛（可勾选「显示已看过」查看近期已读作品）。`;
      }
    }

    return {
      todayBeijingDate: todayBj,
      platform: query.platform,
      ratioThreshold: query.ratioThreshold,
      recentDays: query.recentDays,
      patrolOverview: {
        totalAccounts: accountRows.length,
        boundProfileCount,
        pendingProfileCount,
        fixedPostingCount,
        latestRecentRun,
        latestHistoryRun,
        failedAccounts,
      },
      counts: {
        aboveNormalCount: aboveNormal.length,
        worthWatchingCount: worthWatching.length,
        oldPostReflowCount: oldPostReflow.length,
        totalActiveCandidates,
        inspectedPostsCount,
      },
      aboveNormal,
      worthWatching,
      oldPostReflow,
      emptyStateReason,
    };
  }

  /**
   * PRD §3.3.4: Select a candidate post (and optional checked owner comments) to generate
   * isolated tasks for 1..N target accounts sharing one `topicGroupId` and `referencePostId`.
   */
  async selectTasksFromCandidate(
    ownerUserId: string,
    deviceId: string,
    postId: string,
    input: SelectTasksFromCandidateRequest,
  ): Promise<Omit<SelectTasksFromCandidateResponse, "requestId">> {
    const now = this.nowFn();
    const uniqueAccountIds = Array.from(new Set(input.targetAccountIds));
    const uniqueCommentIds = Array.from(new Set(input.selectedCommentIds));

    return this.db.transaction(async (tx) => {
      const postRows = await tx
        .select()
        .from(referencePosts)
        .where(and(eq(referencePosts.id, postId), eq(referencePosts.ownerUserId, ownerUserId)))
        .limit(1);

      const post = postRows[0];
      if (!post) {
        throw new AppContractError(404, "NOT_FOUND", "Candidate reference post not found");
      }

      // Verify target accounts belong to ownerUserId
      const targetAccountRows = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueAccountIds)));

      const targetAccountMap = new Map(targetAccountRows.map((a) => [a.id, a]));
      for (const accId of uniqueAccountIds) {
        if (!targetAccountMap.has(accId)) {
          throw new AppContractError(404, "NOT_FOUND", `Target account ${accId} not found`);
        }
      }

      // Verify selected comments belong to (post.id, ownerUserId)
      const selectedCommentTexts: string[] = [];
      if (uniqueCommentIds.length > 0) {
        const commentRows = await tx
          .select()
          .from(postComments)
          .where(
            and(
              eq(postComments.ownerUserId, ownerUserId),
              eq(postComments.postId, post.id),
              inArray(postComments.id, uniqueCommentIds),
            ),
          );

        const commentMap = new Map(commentRows.map((c) => [c.id, c]));
        for (const commentId of uniqueCommentIds) {
          const found = commentMap.get(commentId);
          if (!found) {
            throw new AppContractError(
              404,
              "NOT_FOUND",
              `Selected comment ${commentId} not found for this candidate post`,
            );
          }
          selectedCommentTexts.push(
            found.authorName ? `${found.authorName}：${found.content}` : found.content,
          );
        }
      }

      // Optional atomic detail_viewed read baseline lock at exact rendered snapshot
      if (input.baselineSnapshotId) {
        const snapRows = await tx
          .select()
          .from(postMetricSnapshots)
          .where(
            and(
              eq(postMetricSnapshots.id, input.baselineSnapshotId),
              eq(postMetricSnapshots.postId, post.id),
              eq(postMetricSnapshots.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);

        const snap = snapRows[0];
        if (!snap) {
          throw new AppContractError(
            404,
            "NOT_FOUND",
            "Baseline metric snapshot not found for this candidate post",
          );
        }

        await tx
          .insert(postUserReadStates)
          .values({
            postId: post.id,
            ownerUserId,
            lastReadType: "detail_viewed",
            baselineSnapshotId: snap.id,
            baselineObservedAt: snap.observedAt,
            readAt: now,
          })
          .onConflictDoUpdate({
            target: postUserReadStates.postId,
            set: {
              lastReadType: "detail_viewed",
              baselineSnapshotId: snap.id,
              baselineObservedAt: snap.observedAt,
              readAt: now,
            },
          });
      }

      const topicGroupId = randomUUID();
      const createdTasks: SelectTasksFromCandidateResponse["createdTasks"] = [];

      for (const accId of uniqueAccountIds) {
        const targetAcc = targetAccountMap.get(accId)!;
        const snapshot = buildAccountProfileSnapshot(targetAcc, now);

        const inserted = await tx
          .insert(tasks)
          .values({
            ownerUserId,
            platform: targetAcc.platform,
            accountId: targetAcc.id,
            referencePostId: post.id,
            referencePostRevisionId: post.currentRevisionId ?? null,
            topicGroupId,
            workStatus: "pending_copy",
            accountProfileSnapshot: snapshot as unknown as Record<string, unknown>,
            topicAngle: input.angleNotes ?? (post.title ? `参考选题：${post.title}` : null),
            tradeFocus: targetAcc.tradeRole ?? null,
            openingHook: null,
            mainSellingPoint: null,
            confirmedFacts: [],
            mustKeepItems: [],
            selectedComments: selectedCommentTexts,
            imageMode: input.imageMode,
            sharedSceneVars: {},
            quoteVersion: 1,
            hasPrice: false,
          })
          .returning({ id: tasks.id, workStatus: tasks.workStatus });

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

        createdTasks.push({
          taskId: created.id,
          targetAccountId: targetAcc.id,
          targetAccountNickname: targetAcc.nickname,
          targetAccountPlatformCode: targetAcc.platformAccountCode,
          workStatus: created.workStatus as TaskWorkStatus,
        });
      }

      return {
        sourcePostId: post.id,
        topicGroupId,
        selectedCommentCount: selectedCommentTexts.length,
        createdTasks,
      };
    });
  }
}
