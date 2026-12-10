import {
  type AppDatabase,
  postComments,
  postMetricSnapshots,
  postUserReadStates,
  referencePosts,
} from "@work-image/db";
import {
  type CommentForDeltaInput,
  type GetPostMetricsQuery,
  type IngestPostCommentsRequest,
  type MarkPostReadRequest,
  type MetricSnapshotInput,
  type OldPostDeltaEvaluation,
  type PostCommentRecord,
  type PostMetricSnapshotItem,
  type PostMetricsDetailResponse,
  type PostReadType,
  type PostUserReadStateItem,
  buildUntraceableCommentKey,
  compareSnapshotsNewestFirst,
  evaluateOldPostDelta,
  evaluateSameDayAgeBaseline,
  normalizePatrolComment,
} from "@work-image/shared";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { AppContractError } from "../errors.js";

function mapSnapshotRow(row: typeof postMetricSnapshots.$inferSelect): PostMetricSnapshotItem {
  return {
    id: row.id,
    postId: row.postId,
    patrolRunId: row.patrolRunId,
    observationAttemptNo: row.observationAttemptNo,
    observedAt: row.observedAt.toISOString(),
    observedDateBj: row.observedDateBj,
    dayAge: row.dayAge,
    likesCount: row.likesCount,
    commentsCount: row.commentsCount,
    isInitialIngest: row.isInitialIngest,
  };
}

function mapSnapshotToEngineInput(
  row: typeof postMetricSnapshots.$inferSelect,
): MetricSnapshotInput {
  return {
    id: row.id,
    postId: row.postId,
    observedAt: row.observedAt,
    observationAttemptNo: row.observationAttemptNo,
    dayAge: row.dayAge,
    likesCount: row.likesCount,
    commentsCount: row.commentsCount,
  };
}

function mapCommentRow(row: typeof postComments.$inferSelect): PostCommentRecord {
  return {
    id: row.id,
    postId: row.postId,
    platformCommentId: row.platformCommentId,
    isTraceable: row.isTraceable,
    authorName: row.authorName,
    content: row.content,
    commentedAt: row.commentedAt ? row.commentedAt.toISOString() : null,
    isInquiryDetected: row.isInquiryDetected,
    firstSeenAt: row.firstSeenAt.toISOString(),
  };
}

function mapCommentToEngineInput(row: typeof postComments.$inferSelect): CommentForDeltaInput {
  return {
    id: row.id,
    platformCommentId: row.platformCommentId,
    isTraceable: row.isTraceable,
    authorName: row.authorName,
    content: row.content,
    commentedAt: row.commentedAt,
    isInquiryDetected: row.isInquiryDetected,
  };
}

function mapReadStateRow(row: typeof postUserReadStates.$inferSelect): PostUserReadStateItem {
  return {
    postId: row.postId,
    lastReadType: row.lastReadType as PostReadType,
    baselineSnapshotId: row.baselineSnapshotId,
    baselineObservedAt: row.baselineObservedAt.toISOString(),
    readAt: row.readAt.toISOString(),
  };
}

export class PatrolMetricsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  private async getOwnedPostOrThrow(ownerUserId: string, postId: string) {
    const rows = await this.db
      .select()
      .from(referencePosts)
      .where(and(eq(referencePosts.id, postId), eq(referencePosts.ownerUserId, ownerUserId)))
      .limit(1);

    const post = rows[0];
    if (!post) {
      throw new AppContractError(404, "NOT_FOUND", "Reference post not found");
    }
    return post;
  }

  private computeOldPostDelta(params: {
    post: typeof referencePosts.$inferSelect;
    snapshots: Array<typeof postMetricSnapshots.$inferSelect>;
    comments: Array<typeof postComments.$inferSelect>;
    readState: typeof postUserReadStates.$inferSelect | null;
  }): OldPostDeltaEvaluation | null {
    if (params.snapshots.length === 0) return null;

    const byId = new Map(params.snapshots.map((s) => [s.id, s]));
    const sortedNewestFirst = [...params.snapshots].sort(compareSnapshotsNewestFirst);
    const latestRow =
      (params.post.latestSnapshotId ? byId.get(params.post.latestSnapshotId) : undefined) ??
      sortedNewestFirst[0];

    if (!latestRow) return null;

    let baselineType: "human_read" | "initial_ingest";
    let baselineRow: typeof postMetricSnapshots.$inferSelect | undefined;

    if (params.readState) {
      baselineType = "human_read";
      baselineRow = byId.get(params.readState.baselineSnapshotId);
    } else {
      baselineType = "initial_ingest";
      baselineRow =
        (params.post.firstSnapshotId ? byId.get(params.post.firstSnapshotId) : undefined) ??
        sortedNewestFirst[sortedNewestFirst.length - 1];
    }

    if (!baselineRow) return null;

    return evaluateOldPostDelta({
      baselineType,
      baselineSnapshot: mapSnapshotToEngineInput(baselineRow),
      latestSnapshot: mapSnapshotToEngineInput(latestRow),
      comments: params.comments.map(mapCommentToEngineInput),
    });
  }

  async getPostMetrics(
    ownerUserId: string,
    postId: string,
    query: GetPostMetricsQuery,
  ): Promise<Omit<PostMetricsDetailResponse, "requestId">> {
    const post = await this.getOwnedPostOrThrow(ownerUserId, postId);

    const snapshotRows = await this.db
      .select()
      .from(postMetricSnapshots)
      .where(
        and(
          eq(postMetricSnapshots.postId, post.id),
          eq(postMetricSnapshots.ownerUserId, ownerUserId),
        ),
      )
      .orderBy(
        desc(postMetricSnapshots.observedAt),
        desc(postMetricSnapshots.observationAttemptNo),
        desc(postMetricSnapshots.id),
      );

    const commentRows = await this.db
      .select()
      .from(postComments)
      .where(and(eq(postComments.postId, post.id), eq(postComments.ownerUserId, ownerUserId)))
      .orderBy(
        sql`${postComments.commentedAt} DESC NULLS LAST`,
        desc(postComments.firstSeenAt),
        desc(postComments.id),
      );

    const readStateRows = await this.db
      .select()
      .from(postUserReadStates)
      .where(
        and(
          eq(postUserReadStates.postId, post.id),
          eq(postUserReadStates.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);

    const readState = readStateRows[0] ?? null;

    const byId = new Map(snapshotRows.map((s) => [s.id, s]));
    const targetLatestRow =
      (post.latestSnapshotId ? byId.get(post.latestSnapshotId) : undefined) ??
      snapshotRows[0] ??
      null;

    let sameDayAgeEvaluation = null;
    if (targetLatestRow) {
      let accountPeerSnapshots: MetricSnapshotInput[] = [];
      if (targetLatestRow.dayAge !== null) {
        const peerRows = await this.db
          .select({
            id: postMetricSnapshots.id,
            postId: postMetricSnapshots.postId,
            observedAt: postMetricSnapshots.observedAt,
            observationAttemptNo: postMetricSnapshots.observationAttemptNo,
            dayAge: postMetricSnapshots.dayAge,
            likesCount: postMetricSnapshots.likesCount,
            commentsCount: postMetricSnapshots.commentsCount,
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
              eq(referencePosts.ownerUserId, ownerUserId),
              eq(referencePosts.accountId, post.accountId),
              eq(postMetricSnapshots.dayAge, targetLatestRow.dayAge),
            ),
          );

        accountPeerSnapshots = peerRows;
      }

      sameDayAgeEvaluation = evaluateSameDayAgeBaseline({
        targetPostId: post.id,
        targetLatestSnapshot: mapSnapshotToEngineInput(targetLatestRow),
        accountSnapshots: accountPeerSnapshots,
        options: {
          ratioThreshold: query.ratioThreshold,
        },
      });
    }

    const oldPostDeltaEvaluation = this.computeOldPostDelta({
      post,
      snapshots: snapshotRows,
      comments: commentRows,
      readState,
    });

    return {
      postId: post.id,
      accountId: post.accountId,
      publishedDateBj: post.publishedDateBj,
      firstSnapshotId: post.firstSnapshotId,
      latestSnapshotId: post.latestSnapshotId,
      snapshots: snapshotRows.map(mapSnapshotRow),
      comments: commentRows.map(mapCommentRow),
      readState: readState ? mapReadStateRow(readState) : null,
      sameDayAgeEvaluation,
      oldPostDeltaEvaluation,
    };
  }

  async ingestComments(
    ownerUserId: string,
    postId: string,
    input: IngestPostCommentsRequest,
  ): Promise<{
    postId: string;
    receivedCount: number;
    insertedCount: number;
    deduplicatedCount: number;
    traceableInquiryCount: number;
  }> {
    const post = await this.getOwnedPostOrThrow(ownerUserId, postId);
    const now = this.nowFn();

    let insertedCount = 0;
    let deduplicatedCount = 0;
    let traceableInquiryCount = 0;

    await this.db.transaction(async (tx) => {
      const normalizedList = input.comments
        .map((item) => normalizePatrolComment(item))
        .filter((item) => item.content.length > 0);

      const hasUntraceable = normalizedList.some((c) => c.platformCommentId === null);
      const seenUntraceableKeys = new Set<string>();

      if (hasUntraceable) {
        const existingUntraceable = await tx
          .select({
            authorName: postComments.authorName,
            content: postComments.content,
          })
          .from(postComments)
          .where(
            and(
              eq(postComments.ownerUserId, ownerUserId),
              eq(postComments.postId, post.id),
              isNull(postComments.platformCommentId),
            ),
          );

        for (const row of existingUntraceable) {
          seenUntraceableKeys.add(buildUntraceableCommentKey(row.authorName, row.content));
        }
      }

      for (const comment of normalizedList) {
        if (comment.platformCommentId !== null) {
          const inserted = await tx
            .insert(postComments)
            .values({
              ownerUserId,
              postId: post.id,
              platformCommentId: comment.platformCommentId,
              isTraceable: comment.isTraceable,
              authorName: comment.authorName,
              content: comment.content,
              commentedAt: comment.commentedAt,
              isInquiryDetected: comment.isInquiryDetected,
              firstSeenAt: now,
            })
            .onConflictDoNothing({
              target: [postComments.postId, postComments.platformCommentId],
              where: sql`${postComments.platformCommentId} IS NOT NULL`,
            })
            .returning({ id: postComments.id });

          if (inserted.length === 1) {
            insertedCount += 1;
            if (comment.isTraceable && comment.isInquiryDetected) {
              traceableInquiryCount += 1;
            }
          } else {
            deduplicatedCount += 1;
          }
        } else {
          const key = buildUntraceableCommentKey(comment.authorName, comment.content);
          if (seenUntraceableKeys.has(key)) {
            deduplicatedCount += 1;
            continue;
          }

          await tx.insert(postComments).values({
            ownerUserId,
            postId: post.id,
            platformCommentId: null,
            isTraceable: false,
            authorName: comment.authorName,
            content: comment.content,
            commentedAt: comment.commentedAt,
            isInquiryDetected: comment.isInquiryDetected,
            firstSeenAt: now,
          });
          seenUntraceableKeys.add(key);
          insertedCount += 1;
        }
      }
    });

    return {
      postId: post.id,
      receivedCount: input.comments.length,
      insertedCount,
      deduplicatedCount,
      traceableInquiryCount,
    };
  }

  /**
   * Lock human-read baseline to the EXACT `baselineSnapshotId` rendered on screen at read/dismiss time
   * (PRD §3.3 & Tech Spec §2.6: concurrent newer background snapshots MUST NOT swallow unseen increments).
   */
  async markPostRead(
    ownerUserId: string,
    postId: string,
    input: MarkPostReadRequest,
  ): Promise<{
    readState: PostUserReadStateItem;
    oldPostDeltaEvaluation: OldPostDeltaEvaluation | null;
  }> {
    const post = await this.getOwnedPostOrThrow(ownerUserId, postId);

    const baselineSnapRows = await this.db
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

    const baselineSnap = baselineSnapRows[0];
    if (!baselineSnap) {
      throw new AppContractError(
        404,
        "NOT_FOUND",
        "Baseline metric snapshot not found for this reference post",
      );
    }

    const now = this.nowFn();
    const upsertedRows = await this.db
      .insert(postUserReadStates)
      .values({
        postId: post.id,
        ownerUserId,
        lastReadType: input.readType,
        baselineSnapshotId: baselineSnap.id,
        baselineObservedAt: baselineSnap.observedAt,
        readAt: now,
      })
      .onConflictDoUpdate({
        target: postUserReadStates.postId,
        set: {
          lastReadType: input.readType,
          baselineSnapshotId: baselineSnap.id,
          baselineObservedAt: baselineSnap.observedAt,
          readAt: now,
        },
      })
      .returning();

    const readStateRow = upsertedRows[0]!;

    const snapshotRows = await this.db
      .select()
      .from(postMetricSnapshots)
      .where(
        and(
          eq(postMetricSnapshots.postId, post.id),
          eq(postMetricSnapshots.ownerUserId, ownerUserId),
        ),
      )
      .orderBy(
        desc(postMetricSnapshots.observedAt),
        desc(postMetricSnapshots.observationAttemptNo),
        desc(postMetricSnapshots.id),
      );

    const commentRows = await this.db
      .select()
      .from(postComments)
      .where(and(eq(postComments.postId, post.id), eq(postComments.ownerUserId, ownerUserId)));

    const oldPostDeltaEvaluation = this.computeOldPostDelta({
      post,
      snapshots: snapshotRows,
      comments: commentRows,
      readState: readStateRow,
    });

    return {
      readState: mapReadStateRow(readStateRow),
      oldPostDeltaEvaluation,
    };
  }
}
