import {
  type AppDatabase,
  publishMatchCandidates,
  publishRecords,
  referencePosts,
  taskReleases,
  tasks,
} from "@work-image/db";
import {
  MATCH_PUBLISH_QUEUE_NAME,
  type MatchPublishJobPayload,
  MatchPublishJobPayloadSchema,
  type Platform,
  scorePublishReleaseMatch,
} from "@work-image/shared";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import type PgBoss from "pg-boss";

export interface RunPublishMatchOutcome {
  accountId: string;
  platform: Platform;
  eligibleReleasesCount: number;
  scannedPostsCount: number;
  upsertedPendingCount: number;
  dismissedStaleCount: number;
}

/**
 * Match every `was_ever_claimable` unpublished historical Release (V1, V2, ...) on an account
 * against unbound `reference_posts` on the SAME `(ownerUserId, platform, accountId)`.
 *
 * Strict invariants (PRD §3.6 & Tech Spec §2.3):
 * - NEVER auto-confirms or writes `publish_records` (operator must click "确认是这篇").
 * - Preserves existing `confirmed` / `dismissed` decisions on repeated scans.
 * - Auto-dismisses stale `pending` candidates whose `matched_post_id` has already been bound to a publish record.
 */
export async function runPublishMatchForAccount(
  db: AppDatabase,
  params: {
    ownerUserId: string;
    platform: Platform;
    accountId: string;
    patrolRunId?: string | null;
    minScore?: number;
    nowFn?: () => Date;
  },
): Promise<RunPublishMatchOutcome> {
  const now = (params.nowFn ?? (() => new Date()))();
  const minScore = params.minScore ?? 0.4;
  const patrolRunId = params.patrolRunId ?? null;

  return db.transaction(async (tx) => {
    // 1. Load all confirmed publish_records on this platform/owner to know bound posts & published tasks
    const existingRecords = await tx
      .select({
        taskId: publishRecords.taskId,
        platformPostId: publishRecords.platformPostId,
        isPrimary: publishRecords.isPrimary,
      })
      .from(publishRecords)
      .where(
        and(
          eq(publishRecords.ownerUserId, params.ownerUserId),
          eq(publishRecords.platform, params.platform),
        ),
      );

    const boundPlatformPostIds = new Set<string>();
    const tasksWithPrimaryPublish = new Set<string>();
    for (const rec of existingRecords) {
      if (rec.platformPostId) {
        boundPlatformPostIds.add(rec.platformPostId);
      }
      if (rec.isPrimary) {
        tasksWithPrimaryPublish.add(rec.taskId);
      }
    }

    // 2. Load ALL reference_posts on this (owner, platform, account)
    const accountPosts = await tx
      .select()
      .from(referencePosts)
      .where(
        and(
          eq(referencePosts.ownerUserId, params.ownerUserId),
          eq(referencePosts.platform, params.platform),
          eq(referencePosts.accountId, params.accountId),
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

    // Dismiss stale pending candidates whose matchedPostId is already bound to a publish_record
    let dismissedStaleCount = 0;
    if (boundPostRowIds.size > 0) {
      const dismissed = await tx
        .update(publishMatchCandidates)
        .set({ status: "dismissed", updatedAt: now })
        .where(
          and(
            eq(publishMatchCandidates.ownerUserId, params.ownerUserId),
            eq(publishMatchCandidates.platform, params.platform),
            eq(publishMatchCandidates.accountId, params.accountId),
            eq(publishMatchCandidates.status, "pending"),
            inArray(publishMatchCandidates.matchedPostId, Array.from(boundPostRowIds)),
          ),
        )
        .returning({ id: publishMatchCandidates.id });
      dismissedStaleCount += dismissed.length;
    }

    // 3. Load ALL was_ever_claimable, non-published releases on this account (includes active, suspended, superseded V1/V2!)
    const candidateReleaseRows = await tx
      .select({
        release: taskReleases,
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
      .where(
        and(
          eq(taskReleases.ownerUserId, params.ownerUserId),
          eq(taskReleases.platform, params.platform),
          eq(taskReleases.accountId, params.accountId),
          eq(taskReleases.wasEverClaimable, true),
          ne(taskReleases.releaseStatus, "published"),
        ),
      );

    const eligibleReleases = candidateReleaseRows
      .map((r) => r.release)
      .filter((rel) => !tasksWithPrimaryPublish.has(rel.taskId));

    // Also dismiss stale pending candidates for tasks that already have a primary publish record
    if (tasksWithPrimaryPublish.size > 0) {
      const dismissedTasks = await tx
        .update(publishMatchCandidates)
        .set({ status: "dismissed", updatedAt: now })
        .where(
          and(
            eq(publishMatchCandidates.ownerUserId, params.ownerUserId),
            eq(publishMatchCandidates.platform, params.platform),
            eq(publishMatchCandidates.accountId, params.accountId),
            eq(publishMatchCandidates.status, "pending"),
            inArray(publishMatchCandidates.taskId, Array.from(tasksWithPrimaryPublish)),
          ),
        )
        .returning({ id: publishMatchCandidates.id });
      dismissedStaleCount += dismissedTasks.length;
    }

    if (eligibleReleases.length === 0 || unboundPosts.length === 0) {
      return {
        accountId: params.accountId,
        platform: params.platform,
        eligibleReleasesCount: eligibleReleases.length,
        scannedPostsCount: unboundPosts.length,
        upsertedPendingCount: 0,
        dismissedStaleCount,
      };
    }

    // Load existing candidate statuses so we never overwrite operator's confirmed/dismissed decision
    const existingCandidates = await tx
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
          eq(publishMatchCandidates.ownerUserId, params.ownerUserId),
          eq(publishMatchCandidates.platform, params.platform),
          eq(publishMatchCandidates.accountId, params.accountId),
        ),
      );

    const existingMap = new Map(
      existingCandidates.map((c) => [
        `${c.taskId}:${c.matchedReleaseId}:${c.matchedPostId}`,
        c,
      ]),
    );

    let upsertedPendingCount = 0;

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
          { minScore },
        );

        if (!score.matched) continue;

        const key = `${rel.taskId}:${rel.id}:${post.id}`;
        const existing = existingMap.get(key);
        if (existing) {
          // Never re-open confirmed or dismissed candidates; only refresh pending score/run metadata
          if (existing.status === "pending") {
            await tx
              .update(publishMatchCandidates)
              .set({
                lastPatrolRunId: patrolRunId ?? undefined,
                similarityScore: score.similarityScore.toFixed(4),
                updatedAt: now,
              })
              .where(eq(publishMatchCandidates.id, existing.id));
            upsertedPendingCount += 1;
          }
          continue;
        }

        await tx
          .insert(publishMatchCandidates)
          .values({
            ownerUserId: params.ownerUserId,
            platform: params.platform,
            accountId: params.accountId,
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

        upsertedPendingCount += 1;
      }
    }

    return {
      accountId: params.accountId,
      platform: params.platform,
      eligibleReleasesCount: eligibleReleases.length,
      scannedPostsCount: unboundPosts.length,
      upsertedPendingCount,
      dismissedStaleCount,
    };
  });
}

export interface RegisterMatchPublishWorkerOptions {
  boss: PgBoss;
  db: AppDatabase;
  batchSize?: number;
  pollingIntervalSeconds?: number;
  nowFn?: () => Date;
  onProcessed?: (outcome: RunPublishMatchOutcome) => void;
}

export async function registerMatchPublishWorker(
  options: RegisterMatchPublishWorkerOptions,
): Promise<string> {
  await options.boss.createQueue(MATCH_PUBLISH_QUEUE_NAME);

  return options.boss.work<MatchPublishJobPayload>(
    MATCH_PUBLISH_QUEUE_NAME,
    {
      batchSize: options.batchSize ?? 5,
      pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2,
    },
    async (jobs) => {
      for (const job of jobs) {
        const parsed = MatchPublishJobPayloadSchema.parse(job.data);
        const outcome = await runPublishMatchForAccount(options.db, {
          ownerUserId: parsed.ownerUserId,
          platform: parsed.platform,
          accountId: parsed.accountId,
          patrolRunId: parsed.patrolRunId ?? null,
          minScore: parsed.minScore,
          nowFn: options.nowFn,
        });
        options.onProcessed?.(outcome);
      }
    },
  );
}
