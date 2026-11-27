import { createHash, randomUUID } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  referencePostRevisions,
  referencePosts,
} from "@work-image/db";
import {
  type BodyFetchStatus,
  type CreateReferencePostRequest,
  type CreateReferencePostRevisionRequest,
  type ListReferencePostsQuery,
  type ManualRevisionSource,
  type Platform,
  type ReferencePost,
  type ReferencePostAccountSummary,
  type ReferencePostDetail,
  type ReferencePostRevision,
  type ReferencePostRevisionSource,
  type ReferencePostSourceType,
  formatBeijingDate,
} from "@work-image/shared";
import { and, count, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { AppContractError } from "../errors.js";

type ReferencePostRow = typeof referencePosts.$inferSelect;
type ReferencePostRevisionRow = typeof referencePostRevisions.$inferSelect;

interface PgErrorWithCode {
  code?: string;
  cause?: { code?: string };
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as PgErrorWithCode;
  return err.code ?? err.cause?.code;
}

export function computeReferenceContentHash(title: string, body: string): string {
  return createHash("sha256").update(`${title}\n${body}`, "utf8").digest("hex");
}

function mapRevisionRow(row: ReferencePostRevisionRow): ReferencePostRevision {
  return {
    id: row.id,
    postId: row.postId,
    platform: row.platform as Platform,
    revisionNo: row.revisionNo,
    source: row.source as ReferencePostRevisionSource,
    title: row.title,
    body: row.body,
    contentHash: row.contentHash.trim(),
    actorUserId: row.actorUserId,
    patrolRunId: row.patrolRunId,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapPostRow(
  row: ReferencePostRow,
  account: ReferencePostAccountSummary,
  revisionCount: number,
): ReferencePost {
  return {
    id: row.id,
    platform: row.platform as Platform,
    accountId: row.accountId,
    account,
    platformPostId: row.platformPostId,
    sourceType: row.sourceType as ReferencePostSourceType,
    url: row.url,
    title: row.title,
    body: row.body,
    bodyFetchStatus: row.bodyFetchStatus as BodyFetchStatus,
    currentRevisionId: row.currentRevisionId,
    revisionCount,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    publishedDateBj: row.publishedDateBj ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class ReferencePostsService {
  constructor(private readonly db: AppDatabase) {}

  async list(
    ownerUserId: string,
    query: ListReferencePostsQuery,
  ): Promise<{ items: ReferencePost[]; total: number }> {
    const conditions: SQL[] = [eq(referencePosts.ownerUserId, ownerUserId)];

    if (query.platform) {
      conditions.push(eq(referencePosts.platform, query.platform));
    }
    if (query.accountId) {
      conditions.push(eq(referencePosts.accountId, query.accountId));
    }
    if (query.bodyFetchStatus) {
      conditions.push(eq(referencePosts.bodyFetchStatus, query.bodyFetchStatus));
    }
    if (query.sourceType) {
      conditions.push(eq(referencePosts.sourceType, query.sourceType));
    }
    if (query.q && query.q.length > 0) {
      const pattern = `%${query.q}%`;
      const searchCond = or(
        ilike(referencePosts.title, pattern),
        ilike(referencePosts.body, pattern),
        ilike(referencePosts.platformPostId, pattern),
        ilike(accounts.nickname, pattern),
        ilike(accounts.platformAccountCode, pattern),
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [totalRows, joinedRows] = await Promise.all([
      this.db
        .select({ total: count() })
        .from(referencePosts)
        .innerJoin(
          accounts,
          and(
            eq(accounts.id, referencePosts.accountId),
            eq(accounts.ownerUserId, referencePosts.ownerUserId),
          ),
        )
        .where(whereClause),
      this.db
        .select({
          post: referencePosts,
          account: {
            id: accounts.id,
            platform: accounts.platform,
            nickname: accounts.nickname,
            platformAccountCode: accounts.platformAccountCode,
          },
        })
        .from(referencePosts)
        .innerJoin(
          accounts,
          and(
            eq(accounts.id, referencePosts.accountId),
            eq(accounts.ownerUserId, referencePosts.ownerUserId),
          ),
        )
        .where(whereClause)
        .orderBy(desc(referencePosts.updatedAt), desc(referencePosts.createdAt))
        .limit(query.pageSize)
        .offset(offset),
    ]);

    const postIds = joinedRows.map((r) => r.post.id);
    const revCountMap = new Map<string, number>();

    if (postIds.length > 0) {
      const revCounts = await this.db
        .select({
          postId: referencePostRevisions.postId,
          total: count(),
        })
        .from(referencePostRevisions)
        .where(
          and(
            eq(referencePostRevisions.ownerUserId, ownerUserId),
            inArray(referencePostRevisions.postId, postIds),
          ),
        )
        .groupBy(referencePostRevisions.postId);

      for (const item of revCounts) {
        revCountMap.set(item.postId, Number(item.total));
      }
    }

    const items = joinedRows.map((entry) =>
      mapPostRow(
        entry.post,
        {
          id: entry.account.id,
          platform: entry.account.platform as Platform,
          nickname: entry.account.nickname,
          platformAccountCode: entry.account.platformAccountCode,
        },
        revCountMap.get(entry.post.id) ?? 0,
      ),
    );

    return {
      items,
      total: Number(totalRows[0]?.total ?? 0),
    };
  }

  async getDetail(ownerUserId: string, postId: string): Promise<ReferencePostDetail> {
    const joinedRows = await this.db
      .select({
        post: referencePosts,
        account: {
          id: accounts.id,
          platform: accounts.platform,
          nickname: accounts.nickname,
          platformAccountCode: accounts.platformAccountCode,
        },
      })
      .from(referencePosts)
      .innerJoin(
        accounts,
        and(
          eq(accounts.id, referencePosts.accountId),
          eq(accounts.ownerUserId, referencePosts.ownerUserId),
        ),
      )
      .where(and(eq(referencePosts.id, postId), eq(referencePosts.ownerUserId, ownerUserId)))
      .limit(1);

    const found = joinedRows[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Reference post not found");
    }

    const revRows = await this.db
      .select()
      .from(referencePostRevisions)
      .where(
        and(
          eq(referencePostRevisions.postId, found.post.id),
          eq(referencePostRevisions.ownerUserId, ownerUserId),
        ),
      )
      .orderBy(desc(referencePostRevisions.revisionNo));

    const revisions = revRows.map(mapRevisionRow);
    const accountSummary: ReferencePostAccountSummary = {
      id: found.account.id,
      platform: found.account.platform as Platform,
      nickname: found.account.nickname,
      platformAccountCode: found.account.platformAccountCode,
    };

    return {
      ...mapPostRow(found.post, accountSummary, revisions.length),
      revisions,
    };
  }

  async createManual(
    ownerUserId: string,
    input: CreateReferencePostRequest,
  ): Promise<ReferencePostDetail> {
    const platformPostId = input.platformPostId ?? `manual:${randomUUID()}`;
    const publishedAt = input.publishedAt ? new Date(input.publishedAt) : null;
    const publishedDateBj = publishedAt ? formatBeijingDate(publishedAt) : null;
    const bodyText = input.body ?? null;
    const hasBody = bodyText !== null && bodyText.length > 0;

    try {
      return await this.db.transaction(async (tx) => {
        const accountRows = await tx
          .select({
            id: accounts.id,
            platform: accounts.platform,
            nickname: accounts.nickname,
            platformAccountCode: accounts.platformAccountCode,
          })
          .from(accounts)
          .where(and(eq(accounts.id, input.accountId), eq(accounts.ownerUserId, ownerUserId)))
          .limit(1);

        const account = accountRows[0];
        if (!account) {
          throw new AppContractError(404, "NOT_FOUND", "Source account not found");
        }

        const platform = account.platform as Platform;
        const insertedPosts = await tx
          .insert(referencePosts)
          .values({
            ownerUserId,
            platform,
            accountId: account.id,
            platformPostId,
            sourceType: "manual",
            url: input.url ?? null,
            title: input.title,
            body: hasBody ? bodyText : null,
            bodyFetchStatus: hasBody ? "manual_filled" : "missing",
            currentRevisionId: null,
            publishedAt,
            publishedDateBj,
          })
          .returning();

        const createdPost = insertedPosts[0];
        if (!createdPost) {
          throw new Error("Failed to insert reference post");
        }

        const accountSummary: ReferencePostAccountSummary = {
          id: account.id,
          platform,
          nickname: account.nickname,
          platformAccountCode: account.platformAccountCode,
        };

        if (!hasBody) {
          return {
            ...mapPostRow(createdPost, accountSummary, 0),
            revisions: [],
          };
        }

        const contentHash = computeReferenceContentHash(input.title, bodyText);
        const insertedRevs = await tx
          .insert(referencePostRevisions)
          .values({
            ownerUserId,
            postId: createdPost.id,
            platform,
            revisionNo: 1,
            source: "manual_fill",
            title: input.title,
            body: bodyText,
            contentHash,
            actorUserId: ownerUserId,
            patrolRunId: null,
          })
          .returning();

        const rev1 = insertedRevs[0];
        if (!rev1) {
          throw new Error("Failed to insert initial reference post revision");
        }

        const updatedPosts = await tx
          .update(referencePosts)
          .set({
            currentRevisionId: rev1.id,
            updatedAt: rev1.createdAt,
          })
          .where(
            and(eq(referencePosts.id, createdPost.id), eq(referencePosts.ownerUserId, ownerUserId)),
          )
          .returning();

        const finalPost = updatedPosts[0] ?? {
          ...createdPost,
          currentRevisionId: rev1.id,
        };

        const mappedRev1 = mapRevisionRow(rev1);
        return {
          ...mapPostRow(finalPost, accountSummary, 1),
          revisions: [mappedRev1],
        };
      });
    } catch (error) {
      if (error instanceof AppContractError) {
        throw error;
      }
      const code = getPgErrorCode(error);
      if (code === "23505") {
        throw new AppContractError(
          409,
          "CONFLICT",
          `Reference post "${platformPostId}" already exists for this account`,
        );
      }
      throw error;
    }
  }

  async appendRevision(
    ownerUserId: string,
    postId: string,
    input: CreateReferencePostRevisionRequest,
  ): Promise<{ post: ReferencePostDetail; revision: ReferencePostRevision }> {
    return this.db.transaction(async (tx) => {
      // Row-level lock serializes concurrent revision appends for the same post
      const lockedRows = await tx
        .select()
        .from(referencePosts)
        .where(and(eq(referencePosts.id, postId), eq(referencePosts.ownerUserId, ownerUserId)))
        .for("update")
        .limit(1);

      const lockedPost = lockedRows[0];
      if (!lockedPost) {
        throw new AppContractError(404, "NOT_FOUND", "Reference post not found");
      }

      const accountRows = await tx
        .select({
          id: accounts.id,
          platform: accounts.platform,
          nickname: accounts.nickname,
          platformAccountCode: accounts.platformAccountCode,
        })
        .from(accounts)
        .where(and(eq(accounts.id, lockedPost.accountId), eq(accounts.ownerUserId, ownerUserId)))
        .limit(1);

      const account = accountRows[0];
      if (!account) {
        throw new AppContractError(404, "NOT_FOUND", "Source account not found");
      }

      const maxRows = await tx
        .select({
          maxRev: sql<number>`COALESCE(MAX(${referencePostRevisions.revisionNo}), 0)`,
        })
        .from(referencePostRevisions)
        .where(
          and(
            eq(referencePostRevisions.postId, lockedPost.id),
            eq(referencePostRevisions.ownerUserId, ownerUserId),
          ),
        );

      const nextRevisionNo = Number(maxRows[0]?.maxRev ?? 0) + 1;
      const nextTitle = input.title ?? lockedPost.title;
      const resolvedSource: ManualRevisionSource =
        input.source ??
        (lockedPost.currentRevisionId === null || lockedPost.bodyFetchStatus === "missing"
          ? "manual_fill"
          : "manual_edit");

      const contentHash = computeReferenceContentHash(nextTitle, input.body);

      const insertedRevs = await tx
        .insert(referencePostRevisions)
        .values({
          ownerUserId,
          postId: lockedPost.id,
          platform: lockedPost.platform,
          revisionNo: nextRevisionNo,
          source: resolvedSource,
          title: nextTitle,
          body: input.body,
          contentHash,
          actorUserId: ownerUserId,
          patrolRunId: null,
        })
        .returning();

      const createdRev = insertedRevs[0];
      if (!createdRev) {
        throw new Error("Failed to insert reference post revision");
      }

      const updatedPosts = await tx
        .update(referencePosts)
        .set({
          title: nextTitle,
          body: input.body,
          bodyFetchStatus: "manual_filled",
          currentRevisionId: createdRev.id,
          updatedAt: new Date(),
        })
        .where(
          and(eq(referencePosts.id, lockedPost.id), eq(referencePosts.ownerUserId, ownerUserId)),
        )
        .returning();

      const updatedPost = updatedPosts[0];
      if (!updatedPost) {
        throw new Error("Failed to update reference post current revision");
      }

      const allRevRows = await tx
        .select()
        .from(referencePostRevisions)
        .where(
          and(
            eq(referencePostRevisions.postId, lockedPost.id),
            eq(referencePostRevisions.ownerUserId, ownerUserId),
          ),
        )
        .orderBy(desc(referencePostRevisions.revisionNo));

      const mappedRevisions = allRevRows.map(mapRevisionRow);
      const mappedNewRevision = mapRevisionRow(createdRev);
      const accountSummary: ReferencePostAccountSummary = {
        id: account.id,
        platform: account.platform as Platform,
        nickname: account.nickname,
        platformAccountCode: account.platformAccountCode,
      };

      return {
        post: {
          ...mapPostRow(updatedPost, accountSummary, mappedRevisions.length),
          revisions: mappedRevisions,
        },
        revision: mappedNewRevision,
      };
    });
  }
}
