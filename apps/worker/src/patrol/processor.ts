import { createHash } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  patrolAccountResults,
  patrolRuns,
  postMetricSnapshots,
  referencePostRevisions,
  referencePosts,
} from "@work-image/db";
import {
  type PatrolAccountJobPayload,
  type PatrolAccountStatus,
  calculateBeijingDayAge,
  formatBeijingDate,
} from "@work-image/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import type { FetchAccountPostsResult, PatrolSourceAdapter } from "./adapter.js";
import { evaluatePatrolAccountOutcome, parsePatrolPublishedAt } from "./coverage.js";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export interface ProcessPatrolAccountOutcome {
  patrolRunId: string;
  accountId: string;
  status: PatrolAccountStatus;
  isEmptyVerified: boolean;
  postsSeen: number;
  missingFields: string[];
  errorCode: string | null;
}

/**
 * Process a single account inside a patrol run:
 * 1. Accounts lacking profileUrl / pending_profile are recorded as `pending_profile` without hitting adapter.
 * 2. Calls PatrolSourceAdapter.fetchAccountPosts outside DB transaction.
 * 3. Evaluates strict Tech Spec §2.1 coverage status (`valid` / `partial` / `failed`).
 * 4. Persists reference_posts (NEVER overwriting `manual_filled` body!), reference_post_revisions,
 *    post_metric_snapshots (distinguishing measured 0 vs null_unknown; is_initial_ingest on first capture;
 *    never creating manual read states), patrol_account_results, and locked patrol_runs aggregate counts.
 */
export async function processPatrolAccountJob(
  db: AppDatabase,
  adapter: PatrolSourceAdapter,
  payload: PatrolAccountJobPayload,
  nowFn: () => Date = () => new Date(),
): Promise<ProcessPatrolAccountOutcome> {
  const accountRows = await db
    .select({
      id: accounts.id,
      ownerUserId: accounts.ownerUserId,
      platform: accounts.platform,
      platformAccountCode: accounts.platformAccountCode,
      profileUrl: accounts.profileUrl,
      profileBindStatus: accounts.profileBindStatus,
    })
    .from(accounts)
    .where(
      and(
        eq(accounts.id, payload.accountId),
        eq(accounts.ownerUserId, payload.ownerUserId),
        eq(accounts.platform, payload.platform),
      ),
    )
    .limit(1);

  const account = accountRows[0];
  if (!account) {
    throw new Error(`Patrol target account ${payload.accountId} not found`);
  }

  const now = nowFn();

  if (!account.profileUrl || account.profileBindStatus === "pending_profile") {
    return persistAccountResultAndSyncRun(db, {
      payload,
      status: "pending_profile",
      isEmptyVerified: false,
      postsSeen: 0,
      missingFields: ["profile_url"],
      errorCode: null,
      observedAt: now,
      postsToIngest: [],
    });
  }

  let fetchResult: FetchAccountPostsResult;
  try {
    fetchResult = await adapter.fetchAccountPosts({
      accountId: account.id,
      platformAccountCode: account.platformAccountCode,
      profileUrl: account.profileUrl,
      mode: payload.fetchMode,
    });
  } catch (error) {
    const code =
      error instanceof Error && error.name && error.name !== "Error"
        ? error.name.toUpperCase()
        : "PATROL_ADAPTER_ERROR";
    fetchResult = {
      fetchStatus: "failed",
      isEmptyVerified: false,
      posts: [],
      errorCode: code,
    };
  }

  const evaluated = evaluatePatrolAccountOutcome(fetchResult);
  const validPostsForIngest =
    fetchResult.fetchStatus === "failed"
      ? []
      : fetchResult.posts.filter(
          (p) => typeof p.platformPostId === "string" && p.platformPostId.trim().length > 0,
        );

  return persistAccountResultAndSyncRun(db, {
    payload,
    status: evaluated.status,
    isEmptyVerified: evaluated.isEmptyVerified,
    postsSeen: evaluated.postsSeen,
    missingFields: evaluated.missingFields,
    errorCode: evaluated.errorCode,
    observedAt: now,
    postsToIngest: validPostsForIngest,
  });
}

async function persistAccountResultAndSyncRun(
  db: AppDatabase,
  params: {
    payload: PatrolAccountJobPayload;
    status: PatrolAccountStatus;
    isEmptyVerified: boolean;
    postsSeen: number;
    missingFields: string[];
    errorCode: string | null;
    observedAt: Date;
    postsToIngest: FetchAccountPostsResult["posts"];
  },
): Promise<ProcessPatrolAccountOutcome> {
  const { payload, status, isEmptyVerified, postsSeen, missingFields, errorCode, observedAt } =
    params;

  await db.transaction(async (tx) => {
    let anyPostIngested = false;

    for (const post of params.postsToIngest) {
      const platformPostId = post.platformPostId!.trim();
      const postTitle = post.title.status === "ok" ? post.title.value.trim() : "";
      const bodyText =
        post.body.status === "ok" && post.body.value.trim().length > 0
          ? post.body.value.trim()
          : null;
      const hasBody = bodyText !== null;

      const parsedPublished =
        post.publishedAt.status === "ok"
          ? parsePatrolPublishedAt(post.publishedAt.value)
          : { publishedAt: null, publishedDateBj: null, valid: false };

      const existingPostRows = await tx
        .select()
        .from(referencePosts)
        .where(
          and(
            eq(referencePosts.ownerUserId, payload.ownerUserId),
            eq(referencePosts.platform, payload.platform),
            eq(referencePosts.accountId, payload.accountId),
            eq(referencePosts.platformPostId, platformPostId),
          ),
        )
        .limit(1);

      let postRow = existingPostRows[0];
      if (!postRow) {
        const inserted = await tx
          .insert(referencePosts)
          .values({
            ownerUserId: payload.ownerUserId,
            platform: payload.platform,
            accountId: payload.accountId,
            platformPostId,
            sourceType: "patrol",
            url: post.url,
            title: postTitle,
            body: bodyText,
            bodyFetchStatus: hasBody ? "ok" : "missing",
            publishedAt: parsedPublished.publishedAt,
            publishedDateBj: parsedPublished.publishedDateBj,
            createdAt: observedAt,
            updatedAt: observedAt,
          })
          .returning();
        postRow = inserted[0]!;
      } else {
        // Spec §2.1: NEVER overwrite operator's manual_filled body!
        const isManualFilled = postRow.bodyFetchStatus === "manual_filled";
        const nextBody = isManualFilled ? postRow.body : (bodyText ?? postRow.body);
        const nextBodyStatus = isManualFilled
          ? "manual_filled"
          : hasBody
            ? "ok"
            : postRow.bodyFetchStatus;

        const updated = await tx
          .update(referencePosts)
          .set({
            url: post.url ?? postRow.url,
            title: postTitle || postRow.title,
            body: nextBody,
            bodyFetchStatus: nextBodyStatus,
            publishedAt: parsedPublished.publishedAt ?? postRow.publishedAt,
            publishedDateBj: parsedPublished.publishedDateBj ?? postRow.publishedDateBj,
            updatedAt: observedAt,
          })
          .where(eq(referencePosts.id, postRow.id))
          .returning();
        postRow = updated[0]!;
      }

      // Append immutable reference_post_revision when patrol fetched valid body (and not manual_filled)
      if (hasBody && bodyText && postRow.bodyFetchStatus !== "manual_filled") {
        const contentHash = sha256Hex(`${postRow.title}\n${bodyText}`);
        const latestRevRows = await tx
          .select({
            id: referencePostRevisions.id,
            revisionNo: referencePostRevisions.revisionNo,
            contentHash: referencePostRevisions.contentHash,
          })
          .from(referencePostRevisions)
          .where(eq(referencePostRevisions.postId, postRow.id))
          .orderBy(desc(referencePostRevisions.revisionNo))
          .limit(1);

        const latestRev = latestRevRows[0];
        if (!latestRev || latestRev.contentHash !== contentHash) {
          const nextRevNo = (latestRev?.revisionNo ?? 0) + 1;
          const insertedRev = await tx
            .insert(referencePostRevisions)
            .values({
              ownerUserId: payload.ownerUserId,
              postId: postRow.id,
              platform: payload.platform,
              revisionNo: nextRevNo,
              source: "patrol_fetch",
              title: postRow.title || "(无标题)",
              body: bodyText,
              contentHash,
              actorUserId: null,
              patrolRunId: payload.patrolRunId,
              createdAt: observedAt,
            })
            .returning({ id: referencePostRevisions.id });

          await tx
            .update(referencePosts)
            .set({ currentRevisionId: insertedRev[0]!.id, updatedAt: observedAt })
            .where(eq(referencePosts.id, postRow.id));
        }
      }

      // Persist metric snapshot (idempotent on (post_id, patrol_run_id, observation_attempt_no))
      const snapObservedAt = new Date(post.observedAt);
      const validSnapObservedAt = Number.isNaN(snapObservedAt.getTime())
        ? observedAt
        : snapObservedAt;
      const observedDateBj = formatBeijingDate(validSnapObservedAt);
      const effectivePublishedDateBj = parsedPublished.publishedDateBj ?? postRow.publishedDateBj;
      const dayAge = effectivePublishedDateBj
        ? calculateBeijingDayAge(effectivePublishedDateBj, observedDateBj)
        : null;

      // Distinguish measured 0 from null_unknown strictly!
      const likesCount = post.likesCount.status === "ok" ? post.likesCount.value : null;
      const commentsCount = post.commentsCount.status === "ok" ? post.commentsCount.value : null;
      const isInitialIngest = postRow.firstSnapshotId === null;

      const insertedSnap = await tx
        .insert(postMetricSnapshots)
        .values({
          ownerUserId: payload.ownerUserId,
          platform: payload.platform,
          postId: postRow.id,
          patrolRunId: payload.patrolRunId,
          observationAttemptNo: payload.attemptNo,
          observedAt: validSnapObservedAt,
          observedDateBj,
          dayAge,
          likesCount,
          commentsCount,
          isInitialIngest,
        })
        .onConflictDoUpdate({
          target: [
            postMetricSnapshots.postId,
            postMetricSnapshots.patrolRunId,
            postMetricSnapshots.observationAttemptNo,
          ],
          set: {
            observedAt: validSnapObservedAt,
            observedDateBj,
            dayAge,
            likesCount,
            commentsCount,
          },
        })
        .returning({ id: postMetricSnapshots.id });

      const snapId = insertedSnap[0]!.id;
      await tx
        .update(referencePosts)
        .set({
          firstSnapshotId: postRow.firstSnapshotId ?? snapId,
          latestSnapshotId: snapId,
          updatedAt: observedAt,
        })
        .where(eq(referencePosts.id, postRow.id));

      anyPostIngested = true;
    }

    // Upsert per-account patrol result
    await tx
      .insert(patrolAccountResults)
      .values({
        ownerUserId: payload.ownerUserId,
        platform: payload.platform,
        patrolRunId: payload.patrolRunId,
        accountId: payload.accountId,
        status,
        isEmptyVerified,
        postsSeen,
        missingFields,
        errorCode,
        observedAt,
      })
      .onConflictDoUpdate({
        target: [patrolAccountResults.patrolRunId, patrolAccountResults.accountId],
        set: {
          status,
          isEmptyVerified,
          postsSeen,
          missingFields,
          errorCode,
          observedAt,
        },
      });

    // Serialize patrol_runs aggregate counter updates via FOR UPDATE row lock
    const lockedRunRows = await tx
      .select()
      .from(patrolRuns)
      .where(
        and(
          eq(patrolRuns.id, payload.patrolRunId),
          eq(patrolRuns.ownerUserId, payload.ownerUserId),
        ),
      )
      .for("update")
      .limit(1);

    const runRow = lockedRunRows[0];
    if (runRow) {
      const countsRows = await tx
        .select({
          status: patrolAccountResults.status,
          cnt: sql<number>`count(*)::int`,
        })
        .from(patrolAccountResults)
        .where(eq(patrolAccountResults.patrolRunId, runRow.id))
        .groupBy(patrolAccountResults.status);

      let validCount = 0;
      let partialCount = 0;
      let failedCount = 0;
      let pendingProfileCount = 0;
      for (const c of countsRows) {
        if (c.status === "valid") validCount = c.cnt;
        else if (c.status === "partial") partialCount = c.cnt;
        else if (c.status === "failed") failedCount = c.cnt;
        else if (c.status === "pending_profile") pendingProfileCount = c.cnt;
      }

      const completedCount = validCount + partialCount + failedCount + pendingProfileCount;
      const isDone = runRow.totalAccounts > 0 && completedCount >= runRow.totalAccounts;

      await tx
        .update(patrolRuns)
        .set({
          validCount,
          partialCount,
          failedCount,
          pendingProfileCount,
          firstCandidateAt:
            runRow.firstCandidateAt ?? (anyPostIngested ? observedAt : null),
          finishedAt: isDone ? observedAt : runRow.finishedAt,
        })
        .where(eq(patrolRuns.id, runRow.id));
    }
  });

  return {
    patrolRunId: payload.patrolRunId,
    accountId: payload.accountId,
    status,
    isEmptyVerified,
    postsSeen,
    missingFields,
    errorCode,
  };
}
