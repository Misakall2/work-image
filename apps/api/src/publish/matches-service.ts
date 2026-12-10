import {
  type AppDatabase,
  accounts,
  dailyScheduleEvents,
  dailySchedules,
  publishMatchCandidates,
  publishRecords,
  referencePosts,
  taskReleases,
  tasks,
} from "@work-image/db";
import {
  type BodyFetchStatus,
  type ConfirmPublishMatchRequest,
  type ListPublishMatchesQuery,
  type Platform,
  type PublishConfirmMethod,
  type PublishMatchCandidateItem,
  type PublishMatchCandidateStatus,
  type PublishRecordSummary,
  type ReleaseStatus,
  type ScanPublishMatchesRequest,
  type TaskWorkStatus,
  formatBeijingDate,
  scorePublishReleaseMatch,
} from "@work-image/shared";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { AuthenticatedSession } from "../auth/service.js";
import { AppContractError } from "../errors.js";

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as { code?: string; cause?: { code?: string } };
  return err.code ?? err.cause?.code;
}

function mapPublishRecordSummary(params: {
  record: typeof publishRecords.$inferSelect;
  release: { releaseNo: number; titleSnapshot: string };
  account: { nickname: string; platformAccountCode: string };
}): PublishRecordSummary {
  const effectiveInstant = params.record.platformPublishedAt ?? params.record.confirmedAt;
  return {
    id: params.record.id,
    platform: params.record.platform as Platform,
    accountId: params.record.accountId,
    accountNickname: params.account.nickname,
    accountPlatformCode: params.account.platformAccountCode,
    taskId: params.record.taskId,
    releaseId: params.record.releaseId,
    releaseNo: params.release.releaseNo,
    titleSnapshot: params.release.titleSnapshot,
    isPrimary: params.record.isPrimary,
    confirmMethod: params.record.confirmMethod as PublishConfirmMethod,
    platformPostId: params.record.platformPostId,
    platformPostUrl: params.record.platformPostUrl,
    platformPublishedAt: params.record.platformPublishedAt
      ? params.record.platformPublishedAt.toISOString()
      : null,
    confirmedAt: params.record.confirmedAt.toISOString(),
    effectivePublishDateBj: formatBeijingDate(effectiveInstant),
  };
}

export class PublishMatchesService {
  constructor(
    private readonly db: AppDatabase,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  private assertMobileGroupAccess(
    session: AuthenticatedSession,
    accountPhoneGroupId: string | null,
  ): void {
    if (session.deviceType === "mobile") {
      if (!session.phoneGroupId || accountPhoneGroupId !== session.phoneGroupId) {
        throw new AppContractError(
          403,
          "FORBIDDEN",
          "This match candidate belongs to an account outside your mobile device's assigned phone group",
        );
      }
    }
  }

  /**
   * Scan one account (or all accounts on platform) for missed publish matches across ALL
   * `was_ever_claimable` non-published historical Releases (V1, V2, ...).
   * Strictly NEVER auto-confirms or creates `publish_records`.
   */
  async scanMatches(
    session: AuthenticatedSession,
    input: ScanPublishMatchesRequest,
  ): Promise<{
    platform: Platform;
    scannedAccountsCount: number;
    eligibleReleasesCount: number;
    scannedPostsCount: number;
    upsertedPendingCount: number;
    dismissedStaleCount: number;
  }> {
    const now = this.nowFn();
    const accountConditions = [
      eq(accounts.ownerUserId, session.userId),
      eq(accounts.platform, input.platform),
    ];
    if (input.accountId) {
      accountConditions.push(eq(accounts.id, input.accountId));
    }
    if (session.deviceType === "mobile") {
      if (!session.phoneGroupId) {
        return {
          platform: input.platform,
          scannedAccountsCount: 0,
          eligibleReleasesCount: 0,
          scannedPostsCount: 0,
          upsertedPendingCount: 0,
          dismissedStaleCount: 0,
        };
      }
      accountConditions.push(eq(accounts.phoneGroupId, session.phoneGroupId));
    }

    const targetAccounts = await this.db
      .select({ id: accounts.id, phoneGroupId: accounts.phoneGroupId })
      .from(accounts)
      .where(and(...accountConditions));

    if (input.accountId && targetAccounts.length === 0) {
      throw new AppContractError(404, "NOT_FOUND", "Target account not found");
    }

    let eligibleReleasesCount = 0;
    let scannedPostsCount = 0;
    let upsertedPendingCount = 0;
    let dismissedStaleCount = 0;

    for (const acc of targetAccounts) {
      const outcome = await this.db.transaction(async (tx) => {
        const existingRecords = await tx
          .select({
            taskId: publishRecords.taskId,
            platformPostId: publishRecords.platformPostId,
            isPrimary: publishRecords.isPrimary,
          })
          .from(publishRecords)
          .where(
            and(
              eq(publishRecords.ownerUserId, session.userId),
              eq(publishRecords.platform, input.platform),
            ),
          );

        const boundPlatformPostIds = new Set<string>();
        const tasksWithPrimaryPublish = new Set<string>();
        for (const rec of existingRecords) {
          if (rec.platformPostId) boundPlatformPostIds.add(rec.platformPostId);
          if (rec.isPrimary) tasksWithPrimaryPublish.add(rec.taskId);
        }

        const accountPosts = await tx
          .select()
          .from(referencePosts)
          .where(
            and(
              eq(referencePosts.ownerUserId, session.userId),
              eq(referencePosts.platform, input.platform),
              eq(referencePosts.accountId, acc.id),
            ),
          );

        const boundPostRowIds = new Set<string>();
        const unboundPosts: Array<typeof referencePosts.$inferSelect> = [];
        for (const post of accountPosts) {
          if (boundPlatformPostIds.has(post.platformPostId)) {
            boundPostRowIds.add(post.id);
          } else {
            unboundPosts.push(post);
          }
        }

        let accDismissed = 0;
        if (boundPostRowIds.size > 0) {
          const dismissed = await tx
            .update(publishMatchCandidates)
            .set({ status: "dismissed", updatedAt: now })
            .where(
              and(
                eq(publishMatchCandidates.ownerUserId, session.userId),
                eq(publishMatchCandidates.platform, input.platform),
                eq(publishMatchCandidates.accountId, acc.id),
                eq(publishMatchCandidates.status, "pending"),
                inArray(publishMatchCandidates.matchedPostId, Array.from(boundPostRowIds)),
              ),
            )
            .returning({ id: publishMatchCandidates.id });
          accDismissed += dismissed.length;
        }

        if (tasksWithPrimaryPublish.size > 0) {
          const dismissedTasks = await tx
            .update(publishMatchCandidates)
            .set({ status: "dismissed", updatedAt: now })
            .where(
              and(
                eq(publishMatchCandidates.ownerUserId, session.userId),
                eq(publishMatchCandidates.platform, input.platform),
                eq(publishMatchCandidates.accountId, acc.id),
                eq(publishMatchCandidates.status, "pending"),
                inArray(publishMatchCandidates.taskId, Array.from(tasksWithPrimaryPublish)),
              ),
            )
            .returning({ id: publishMatchCandidates.id });
          accDismissed += dismissedTasks.length;
        }

        const releaseRows = await tx
          .select({ release: taskReleases })
          .from(taskReleases)
          .innerJoin(
            tasks,
            and(
              eq(tasks.id, taskReleases.taskId),
              eq(tasks.ownerUserId, taskReleases.ownerUserId),
              isNull(tasks.deletedAt),
            ),
          )
          .where(
            and(
              eq(taskReleases.ownerUserId, session.userId),
              eq(taskReleases.platform, input.platform),
              eq(taskReleases.accountId, acc.id),
              eq(taskReleases.wasEverClaimable, true),
              ne(taskReleases.releaseStatus, "published"),
            ),
          );

        const eligibleReleases = releaseRows
          .map((r) => r.release)
          .filter((rel) => !tasksWithPrimaryPublish.has(rel.taskId));

        if (eligibleReleases.length === 0 || unboundPosts.length === 0) {
          return {
            eligible: eligibleReleases.length,
            posts: unboundPosts.length,
            upserted: 0,
            dismissed: accDismissed,
          };
        }

        const existingCands = await tx
          .select({
            id: publishMatchCandidates.id,
            taskId: publishMatchCandidates.taskId,
            matchedReleaseId: publishMatchCandidates.matchedReleaseId,
            matchedPostId: publishMatchCandidates.matchedPostId,
            status: publishMatchCandidates.status,
          })
          .from(publishMatchCandidates)
          .where(
            and(
              eq(publishMatchCandidates.ownerUserId, session.userId),
              eq(publishMatchCandidates.platform, input.platform),
              eq(publishMatchCandidates.accountId, acc.id),
            ),
          );

        const existingMap = new Map(
          existingCands.map((c) => [`${c.taskId}:${c.matchedReleaseId}:${c.matchedPostId}`, c]),
        );

        let accUpserted = 0;
        const patrolRunId = input.patrolRunId ?? null;

        for (const rel of eligibleReleases) {
          for (const post of unboundPosts) {
            const score = scorePublishReleaseMatch(
              {
                id: rel.id,
                taskId: rel.taskId,
                releaseNo: rel.releaseNo,
                titleSnapshot: rel.titleSnapshot,
                bodySnapshot: rel.bodySnapshot,
                approvedAt: rel.approvedAt,
                approvedDateBj: rel.approvedDateBj,
              },
              {
                id: post.id,
                platformPostId: post.platformPostId,
                title: post.title,
                body: post.body,
                publishedAt: post.publishedAt,
                publishedDateBj: post.publishedDateBj,
              },
              { minScore: input.minScore },
            );

            if (!score.matched) continue;

            const key = `${rel.taskId}:${rel.id}:${post.id}`;
            const existing = existingMap.get(key);
            if (existing) {
              if (existing.status === "pending") {
                await tx
                  .update(publishMatchCandidates)
                  .set({
                    lastPatrolRunId: patrolRunId ?? undefined,
                    similarityScore: score.similarityScore.toFixed(4),
                    updatedAt: now,
                  })
                  .where(eq(publishMatchCandidates.id, existing.id));
                accUpserted += 1;
              }
              continue;
            }

            await tx
              .insert(publishMatchCandidates)
              .values({
                ownerUserId: session.userId,
                platform: input.platform,
                accountId: acc.id,
                taskId: rel.taskId,
                matchedReleaseId: rel.id,
                matchedPostId: post.id,
                firstPatrolRunId: patrolRunId,
                lastPatrolRunId: patrolRunId,
                similarityScore: score.similarityScore.toFixed(4),
                status: "pending",
                createdAt: now,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: [
                  publishMatchCandidates.platform,
                  publishMatchCandidates.taskId,
                  publishMatchCandidates.matchedReleaseId,
                  publishMatchCandidates.matchedPostId,
                ],
                set: {
                  lastPatrolRunId: patrolRunId,
                  similarityScore: score.similarityScore.toFixed(4),
                  updatedAt: now,
                },
              });
            accUpserted += 1;
          }
        }

        return {
          eligible: eligibleReleases.length,
          posts: unboundPosts.length,
          upserted: accUpserted,
          dismissed: accDismissed,
        };
      });

      eligibleReleasesCount += outcome.eligible;
      scannedPostsCount += outcome.posts;
      upsertedPendingCount += outcome.upserted;
      dismissedStaleCount += outcome.dismissed;
    }

    return {
      platform: input.platform,
      scannedAccountsCount: targetAccounts.length,
      eligibleReleasesCount,
      scannedPostsCount,
      upsertedPendingCount,
      dismissedStaleCount,
    };
  }

  /**
   * List publish match candidates enriched with release/post snapshots & competing candidate counts.
   * Mobile devices are strictly filtered to their server-side `phoneGroupId`.
   */
  async listMatches(
    session: AuthenticatedSession,
    query: ListPublishMatchesQuery,
  ): Promise<{
    enforcedPhoneGroupId: string | null;
    items: PublishMatchCandidateItem[];
  }> {
    const enforcedPhoneGroupId = session.deviceType === "mobile" ? session.phoneGroupId : null;
    if (session.deviceType === "mobile" && !enforcedPhoneGroupId) {
      return { enforcedPhoneGroupId: null, items: [] };
    }

    const conditions = [
      eq(publishMatchCandidates.ownerUserId, session.userId),
      eq(publishMatchCandidates.status, query.status),
    ];
    if (query.platform) {
      conditions.push(eq(publishMatchCandidates.platform, query.platform));
    }
    if (query.accountId) {
      conditions.push(eq(publishMatchCandidates.accountId, query.accountId));
    }
    if (query.taskId) {
      conditions.push(eq(publishMatchCandidates.taskId, query.taskId));
    }
    if (query.matchedPostId) {
      conditions.push(eq(publishMatchCandidates.matchedPostId, query.matchedPostId));
    }
    if (enforcedPhoneGroupId) {
      conditions.push(eq(accounts.phoneGroupId, enforcedPhoneGroupId));
    }

    const rows = await this.db
      .select({
        candidate: publishMatchCandidates,
        account: accounts,
        task: tasks,
        release: taskReleases,
        post: referencePosts,
      })
      .from(publishMatchCandidates)
      .innerJoin(
        accounts,
        and(
          eq(accounts.id, publishMatchCandidates.accountId),
          eq(accounts.ownerUserId, publishMatchCandidates.ownerUserId),
        ),
      )
      .innerJoin(
        tasks,
        and(
          eq(tasks.id, publishMatchCandidates.taskId),
          eq(tasks.ownerUserId, publishMatchCandidates.ownerUserId),
          isNull(tasks.deletedAt),
        ),
      )
      .innerJoin(
        taskReleases,
        and(
          eq(taskReleases.id, publishMatchCandidates.matchedReleaseId),
          eq(taskReleases.ownerUserId, publishMatchCandidates.ownerUserId),
        ),
      )
      .innerJoin(
        referencePosts,
        and(
          eq(referencePosts.id, publishMatchCandidates.matchedPostId),
          eq(referencePosts.ownerUserId, publishMatchCandidates.ownerUserId),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(publishMatchCandidates.similarityScore), desc(publishMatchCandidates.updatedAt));

    // Compute competing pending candidate counts per matchedPostId so UI can show side-by-side disambiguation
    const postIds = Array.from(new Set(rows.map((r) => r.candidate.matchedPostId)));
    const competingMap = new Map<string, number>();
    if (postIds.length > 0) {
      const pendingPeers = await this.db
        .select({
          matchedPostId: publishMatchCandidates.matchedPostId,
        })
        .from(publishMatchCandidates)
        .where(
          and(
            eq(publishMatchCandidates.ownerUserId, session.userId),
            eq(publishMatchCandidates.status, "pending"),
            inArray(publishMatchCandidates.matchedPostId, postIds),
          ),
        );
      for (const peer of pendingPeers) {
        competingMap.set(peer.matchedPostId, (competingMap.get(peer.matchedPostId) ?? 0) + 1);
      }
    }

    const items: PublishMatchCandidateItem[] = rows.map((row) => {
      const activeNewerId =
        row.task.activeReleaseId && row.task.activeReleaseId !== row.release.id
          ? row.task.activeReleaseId
          : null;

      return {
        id: row.candidate.id,
        platform: row.candidate.platform as Platform,
        accountId: row.account.id,
        accountNickname: row.account.nickname,
        accountPlatformCode: row.account.platformAccountCode,
        phoneGroupId: row.account.phoneGroupId,
        taskId: row.task.id,
        taskWorkStatus: row.task.workStatus as TaskWorkStatus,
        matchedReleaseId: row.release.id,
        matchedReleaseNo: row.release.releaseNo,
        matchedReleaseStatus: row.release.releaseStatus as ReleaseStatus,
        matchedReleaseTitle: row.release.titleSnapshot,
        matchedReleaseApprovedAt: row.release.approvedAt.toISOString(),
        matchedReleaseApprovedDateBj: row.release.approvedDateBj,
        hasNewerActiveRelease: activeNewerId !== null,
        activeNewerReleaseId: activeNewerId,
        matchedPostId: row.post.id,
        matchedPlatformPostId: row.post.platformPostId,
        matchedPostUrl: row.post.url,
        matchedPostTitle: row.post.title,
        matchedPostPublishedAt: row.post.publishedAt ? row.post.publishedAt.toISOString() : null,
        matchedPostPublishedDateBj: row.post.publishedDateBj,
        matchedPostBodyStatus: row.post.bodyFetchStatus as BodyFetchStatus,
        firstPatrolRunId: row.candidate.firstPatrolRunId,
        lastPatrolRunId: row.candidate.lastPatrolRunId,
        similarityScore: Number(row.candidate.similarityScore),
        status: row.candidate.status as PublishMatchCandidateStatus,
        competingCandidateCount: competingMap.get(row.candidate.matchedPostId) ?? 0,
        createdAt: row.candidate.createdAt.toISOString(),
        updatedAt: row.candidate.updatedAt.toISOString(),
      };
    });

    return { enforcedPhoneGroupId, items };
  }

  /**
   * Operator clicks "确认是这篇" (PRD §3.6 & Tech Spec §2.3):
   * - Attributes strictly to `candidate.matchedReleaseId` (e.g. historical V1, NEVER blindly V2!)
   * - Creates `publish_records(confirm_method='patrol_match')` enforcing global `(platform, platform_post_id)` uniqueness
   * - Updates `daily_schedules` ONLY for `effectivePublishDateBj = formatBeijingDate(matchedPost.publishedAt ?? now)`
   * - Immediately auto-dismisses all other competing `pending` candidates referencing the same `matchedPostId`
   */
  async confirmMatch(
    session: AuthenticatedSession,
    candidateId: string,
    input: ConfirmPublishMatchRequest,
  ): Promise<{
    candidateId: string;
    status: PublishMatchCandidateStatus;
    reused: boolean;
    workStatus: TaskWorkStatus;
    releaseStatus: ReleaseStatus;
    record: PublishRecordSummary;
    hasActiveNewerRelease: boolean;
    activeNewerReleaseId: string | null;
    dismissedCompetingCount: number;
  }> {
    const now = this.nowFn();

    return this.db.transaction(async (tx) => {
      const lockedCandidateRows = await tx
        .select()
        .from(publishMatchCandidates)
        .where(
          and(
            eq(publishMatchCandidates.id, candidateId),
            eq(publishMatchCandidates.ownerUserId, session.userId),
          ),
        )
        .for("update")
        .limit(1);

      const candidate = lockedCandidateRows[0];
      if (!candidate) {
        throw new AppContractError(404, "NOT_FOUND", "Publish match candidate not found");
      }

      const [accountRow] = await tx
        .select()
        .from(accounts)
        .where(
          and(
            eq(accounts.id, candidate.accountId),
            eq(accounts.ownerUserId, session.userId),
          ),
        )
        .limit(1);
      if (!accountRow) {
        throw new AppContractError(404, "NOT_FOUND", "Account not found");
      }

      this.assertMobileGroupAccess(session, accountRow.phoneGroupId);

      if (candidate.status === "dismissed") {
        throw new AppContractError(
          409,
          "CONFLICT",
          "该疑似发布线索已被忽略或因该作品归属其他任务而关闭，不能再确认",
        );
      }

      const [lockedTask] = await tx
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.id, candidate.taskId),
            eq(tasks.ownerUserId, session.userId),
            isNull(tasks.deletedAt),
          ),
        )
        .for("update")
        .limit(1);
      if (!lockedTask) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      const [lockedRelease] = await tx
        .select()
        .from(taskReleases)
        .where(
          and(
            eq(taskReleases.id, candidate.matchedReleaseId),
            eq(taskReleases.ownerUserId, session.userId),
          ),
        )
        .for("update")
        .limit(1);
      if (!lockedRelease) {
        throw new AppContractError(404, "NOT_FOUND", "Matched release not found");
      }

      const [matchedPost] = await tx
        .select()
        .from(referencePosts)
        .where(
          and(
            eq(referencePosts.id, candidate.matchedPostId),
            eq(referencePosts.ownerUserId, session.userId),
          ),
        )
        .limit(1);
      if (!matchedPost) {
        throw new AppContractError(404, "NOT_FOUND", "Matched platform post not found");
      }

      const platform = candidate.platform as Platform;

      // Idempotency: if this exact release already has a publish_records row, update link/time & return reused=true
      const existingForReleaseRows = await tx
        .select()
        .from(publishRecords)
        .where(
          and(
            eq(publishRecords.releaseId, lockedRelease.id),
            eq(publishRecords.ownerUserId, session.userId),
          ),
        )
        .limit(1);

      const existingForRelease = existingForReleaseRows[0];
      if (existingForRelease) {
        const conflictingPost = await tx
          .select({ id: publishRecords.id })
          .from(publishRecords)
          .where(
            and(
              eq(publishRecords.platform, platform),
              eq(publishRecords.platformPostId, matchedPost.platformPostId),
              ne(publishRecords.id, existingForRelease.id),
            ),
          )
          .limit(1);
        if (conflictingPost[0]) {
          throw new AppContractError(
            409,
            "CONFLICT",
            `平台作品 ${matchedPost.platformPostId} 已归属至其他发布记录，不能重复关联`,
          );
        }

        const updatedRecRows = await tx
          .update(publishRecords)
          .set({
            platformPostId: matchedPost.platformPostId,
            platformPostUrl: matchedPost.url ?? existingForRelease.platformPostUrl,
            platformPublishedAt: matchedPost.publishedAt ?? existingForRelease.platformPublishedAt,
          })
          .where(eq(publishRecords.id, existingForRelease.id))
          .returning();

        await tx
          .update(publishMatchCandidates)
          .set({ status: "confirmed", updatedAt: now })
          .where(eq(publishMatchCandidates.id, candidate.id));

        const dismissedCompeting = await tx
          .update(publishMatchCandidates)
          .set({ status: "dismissed", updatedAt: now })
          .where(
            and(
              eq(publishMatchCandidates.ownerUserId, session.userId),
              eq(publishMatchCandidates.matchedPostId, matchedPost.id),
              eq(publishMatchCandidates.status, "pending"),
              ne(publishMatchCandidates.id, candidate.id),
            ),
          )
          .returning({ id: publishMatchCandidates.id });

        const activeOther =
          lockedTask.activeReleaseId && lockedTask.activeReleaseId !== lockedRelease.id
            ? lockedTask.activeReleaseId
            : null;

        return {
          candidateId: candidate.id,
          status: "confirmed" as const,
          reused: true,
          workStatus: lockedTask.workStatus as TaskWorkStatus,
          releaseStatus: lockedRelease.releaseStatus as ReleaseStatus,
          record: mapPublishRecordSummary({
            record: updatedRecRows[0]!,
            release: lockedRelease,
            account: accountRow,
          }),
          hasActiveNewerRelease: activeOther !== null,
          activeNewerReleaseId: activeOther,
          dismissedCompetingCount: dismissedCompeting.length,
        };
      }

      // Check task primary publish uniqueness & global platform_post_id uniqueness
      const existingPrimary = await tx
        .select({ id: publishRecords.id })
        .from(publishRecords)
        .where(
          and(
            eq(publishRecords.taskId, lockedTask.id),
            eq(publishRecords.platform, platform),
            eq(publishRecords.isPrimary, true),
          ),
        )
        .limit(1);
      if (existingPrimary[0]) {
        throw new AppContractError(
          409,
          "CONFLICT",
          "该任务在此平台已存在主发布记录，禁止使用其他版本覆盖既有历史归属",
        );
      }

      const duplicatePost = await tx
        .select({ id: publishRecords.id })
        .from(publishRecords)
        .where(
          and(
            eq(publishRecords.platform, platform),
            eq(publishRecords.platformPostId, matchedPost.platformPostId),
          ),
        )
        .limit(1);
      if (duplicatePost[0]) {
        throw new AppContractError(
          409,
          "CONFLICT",
          `平台作品 ${matchedPost.platformPostId} 已归属至其他发布记录，单个平台作品不能重复关联多条任务`,
        );
      }

      // Insert publish_records with confirm_method = 'patrol_match'
      let createdRecord: typeof publishRecords.$inferSelect;
      try {
        const inserted = await tx
          .insert(publishRecords)
          .values({
            ownerUserId: session.userId,
            platform,
            accountId: lockedRelease.accountId,
            taskId: lockedTask.id,
            releaseId: lockedRelease.id,
            isPrimary: true,
            confirmMethod: "patrol_match",
            platformPostId: matchedPost.platformPostId,
            platformPostUrl: matchedPost.url,
            platformPublishedAt: matchedPost.publishedAt,
            confirmedAt: now,
          })
          .returning();
        createdRecord = inserted[0]!;
      } catch (error) {
        if (getPgErrorCode(error) === "23505") {
          throw new AppContractError(
            409,
            "CONFLICT",
            "发布记录唯一约束冲突（该平台作品或任务主发布记录已存在）",
          );
        }
        throw error;
      }

      // Transition matched release (e.g. V1) -> published
      await tx
        .update(taskReleases)
        .set({ releaseStatus: "published" })
        .where(eq(taskReleases.id, lockedRelease.id));

      // Check if a newer active release (e.g. V2) exists on this task
      const otherActiveRows = await tx
        .select({ id: taskReleases.id })
        .from(taskReleases)
        .where(
          and(
            eq(taskReleases.taskId, lockedTask.id),
            eq(taskReleases.ownerUserId, session.userId),
            eq(taskReleases.releaseStatus, "active"),
            ne(taskReleases.id, lockedRelease.id),
          ),
        )
        .limit(1);
      const newerActiveId = otherActiveRows[0]?.id ?? null;

      let nextWorkStatus: TaskWorkStatus;
      let nextActiveReleaseId: string | null;
      let remainingActiveNewerId: string | null = null;

      if (newerActiveId) {
        if (input.newerActiveReleaseAction === "supersede_and_complete") {
          await tx
            .update(taskReleases)
            .set({ releaseStatus: "superseded" })
            .where(eq(taskReleases.id, newerActiveId));
          nextWorkStatus = "completed";
          nextActiveReleaseId = null;
          remainingActiveNewerId = null;
        } else {
          // Keep newer active V2 ready to publish while attributing V1 as published!
          nextWorkStatus = "ready_to_publish";
          nextActiveReleaseId = newerActiveId;
          remainingActiveNewerId = newerActiveId;
        }
      } else {
        nextWorkStatus = "completed";
        nextActiveReleaseId = null;
      }

      await tx
        .update(tasks)
        .set({
          workStatus: nextWorkStatus,
          activeReleaseId: nextActiveReleaseId,
          latestPublishedReleaseId: lockedRelease.id,
          updatedAt: now,
        })
        .where(eq(tasks.id, lockedTask.id));

      // Mark this candidate confirmed & auto-dismiss ALL competing pending candidates for this post OR same task
      await tx
        .update(publishMatchCandidates)
        .set({ status: "confirmed", updatedAt: now })
        .where(eq(publishMatchCandidates.id, candidate.id));

      const dismissedByPost = await tx
        .update(publishMatchCandidates)
        .set({ status: "dismissed", updatedAt: now })
        .where(
          and(
            eq(publishMatchCandidates.ownerUserId, session.userId),
            eq(publishMatchCandidates.matchedPostId, matchedPost.id),
            eq(publishMatchCandidates.status, "pending"),
            ne(publishMatchCandidates.id, candidate.id),
          ),
        )
        .returning({ id: publishMatchCandidates.id });

      const dismissedByTask = await tx
        .update(publishMatchCandidates)
        .set({ status: "dismissed", updatedAt: now })
        .where(
          and(
            eq(publishMatchCandidates.ownerUserId, session.userId),
            eq(publishMatchCandidates.taskId, lockedTask.id),
            eq(publishMatchCandidates.status, "pending"),
            ne(publishMatchCandidates.id, candidate.id),
          ),
        )
        .returning({ id: publishMatchCandidates.id });

      // Date-scoped daily_schedules sync: strictly match the actual platform publish Beijing date!
      // (PRD §7.1: confirming yesterday's missed publish NEVER changes today's schedule published count!)
      const effectivePublishDateBj =
        matchedPost.publishedDateBj ??
        formatBeijingDate(matchedPost.publishedAt ?? now);

      const matchingSchedules = await tx
        .select()
        .from(dailySchedules)
        .where(
          and(
            eq(dailySchedules.ownerUserId, session.userId),
            eq(dailySchedules.accountId, lockedRelease.accountId),
            eq(dailySchedules.platform, platform),
            eq(dailySchedules.scheduleDate, effectivePublishDateBj),
            eq(dailySchedules.taskId, lockedTask.id),
          ),
        )
        .for("update")
        .limit(1);

      const matchingSchedule = matchingSchedules[0];
      if (matchingSchedule && matchingSchedule.status !== "published") {
        await tx
          .update(dailySchedules)
          .set({
            status: "published",
            version: matchingSchedule.version + 1,
            updatedByDeviceId: session.deviceId,
            updatedAt: now,
          })
          .where(eq(dailySchedules.id, matchingSchedule.id));

        await tx.insert(dailyScheduleEvents).values({
          ownerUserId: session.userId,
          scheduleId: matchingSchedule.id,
          accountId: matchingSchedule.accountId,
          platform: matchingSchedule.platform,
          scheduleDate: matchingSchedule.scheduleDate,
          eventType: "published",
          oldTaskId: matchingSchedule.taskId,
          newTaskId: matchingSchedule.taskId,
          oldSourceType: matchingSchedule.sourceType,
          newSourceType: matchingSchedule.sourceType,
          actorUserId: session.userId,
          actorDeviceId: session.deviceId,
          reason: `巡查漏发确认关联 V${lockedRelease.releaseNo} (${matchedPost.platformPostId})`,
          createdAt: now,
        });
      }

      return {
        candidateId: candidate.id,
        status: "confirmed" as const,
        reused: false,
        workStatus: nextWorkStatus,
        releaseStatus: "published" as const,
        record: mapPublishRecordSummary({
          record: createdRecord,
          release: lockedRelease,
          account: accountRow,
        }),
        hasActiveNewerRelease: remainingActiveNewerId !== null,
        activeNewerReleaseId: remainingActiveNewerId,
        dismissedCompetingCount: dismissedByPost.length + dismissedByTask.length,
      };
    });
  }

  /**
   * Operator clicks "不是这篇" — dismisses candidate while leaving the task untouched in ready_to_publish.
   */
  async dismissMatch(
    session: AuthenticatedSession,
    candidateId: string,
  ): Promise<{ candidateId: string; status: PublishMatchCandidateStatus }> {
    const now = this.nowFn();
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .select({
          candidate: publishMatchCandidates,
          phoneGroupId: accounts.phoneGroupId,
        })
        .from(publishMatchCandidates)
        .innerJoin(
          accounts,
          and(
            eq(accounts.id, publishMatchCandidates.accountId),
            eq(accounts.ownerUserId, publishMatchCandidates.ownerUserId),
          ),
        )
        .where(
          and(
            eq(publishMatchCandidates.id, candidateId),
            eq(publishMatchCandidates.ownerUserId, session.userId),
          ),
        )
        .limit(1);

      const found = rows[0];
      if (!found) {
        throw new AppContractError(404, "NOT_FOUND", "Publish match candidate not found");
      }

      this.assertMobileGroupAccess(session, found.phoneGroupId);

      if (found.candidate.status === "confirmed") {
        throw new AppContractError(409, "CONFLICT", "已确认归属的发布匹配线索不能再忽略");
      }

      await tx
        .update(publishMatchCandidates)
        .set({ status: "dismissed", updatedAt: now })
        .where(eq(publishMatchCandidates.id, found.candidate.id));

      return {
        candidateId: found.candidate.id,
        status: "dismissed" as const,
      };
    });
  }
}
