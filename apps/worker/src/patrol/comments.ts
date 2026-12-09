import { type AppDatabase, postComments } from "@work-image/db";
import {
  type PatrolCommentItem,
  buildUntraceableCommentKey,
  normalizePatrolComment,
} from "@work-image/shared";
import { and, eq, isNull, sql } from "drizzle-orm";

export interface IngestPostCommentsParams {
  ownerUserId: string;
  postId: string;
  comments: PatrolCommentItem[];
  nowFn?: () => Date;
}

export interface IngestPostCommentsOutcome {
  receivedCount: number;
  insertedCount: number;
  deduplicatedCount: number;
  traceableInquiryCount: number;
}

/**
 * Idempotently ingest comments for a reference post:
 * - Traceable comments (non-null `platform_comment_id`) are deduplicated via PostgreSQL partial unique index
 *   `uq_post_comments_post_platform_comment` (`ON CONFLICT DO NOTHING`).
 * - Untraceable comments (`platform_comment_id IS NULL`) are deduplicated per post by `(author_name, content)`
 *   and always stored with `is_traceable = false` so they never falsely trigger new-inquiry reflow alerts.
 */
export async function ingestPostComments(
  db: AppDatabase,
  params: IngestPostCommentsParams,
): Promise<IngestPostCommentsOutcome> {
  const now = (params.nowFn ?? (() => new Date()))();
  let insertedCount = 0;
  let deduplicatedCount = 0;
  let traceableInquiryCount = 0;

  await db.transaction(async (tx) => {
    const normalizedList = params.comments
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
            eq(postComments.ownerUserId, params.ownerUserId),
            eq(postComments.postId, params.postId),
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
            ownerUserId: params.ownerUserId,
            postId: params.postId,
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
          ownerUserId: params.ownerUserId,
          postId: params.postId,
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
    receivedCount: params.comments.length,
    insertedCount,
    deduplicatedCount,
    traceableInquiryCount,
  };
}
