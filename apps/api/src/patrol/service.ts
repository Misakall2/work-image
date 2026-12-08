import {
  type AppDatabase,
  accounts,
  patrolAccountResults,
  patrolRuns,
  postMetricSnapshots,
  referencePosts,
} from "@work-image/db";
import type {
  ListPatrolRunsQuery,
  PatrolAccountJobPayload,
  PatrolAccountResultItem,
  PatrolAccountStatus,
  PatrolCoverageSummary,
  PatrolRunDetail,
  PatrolRunMode,
  PatrolRunSummary,
  Platform,
  StartPatrolRunRequest,
} from "@work-image/shared";
import { and, asc, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { AppContractError } from "../errors.js";

export type EnqueuePatrolAccountJobFn = (payload: PatrolAccountJobPayload) => Promise<void>;

export class PatrolService {
  constructor(
    private readonly db: AppDatabase,
    private readonly enqueueJob: EnqueuePatrolAccountJobFn = async () => undefined,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  private async computeBodyStatsForRun(
    ownerUserId: string,
    patrolRunId: string,
  ): Promise<{ bodyAvailableCount: number; bodyMissingCount: number }> {
    const rows = await this.db
      .select({
        bodyFetchStatus: referencePosts.bodyFetchStatus,
        cnt: sql<number>`count(distinct ${referencePosts.id})::int`,
      })
      .from(postMetricSnapshots)
      .innerJoin(
        referencePosts,
        and(
          eq(referencePosts.id, postMetricSnapshots.postId),
          eq(referencePosts.ownerUserId, postMetricSnapshots.ownerUserId),
        ),
      )
      .where(
        and(
          eq(postMetricSnapshots.ownerUserId, ownerUserId),
          eq(postMetricSnapshots.patrolRunId, patrolRunId),
        ),
      )
      .groupBy(referencePosts.bodyFetchStatus);

    let bodyAvailableCount = 0;
    let bodyMissingCount = 0;
    for (const r of rows) {
      if (r.bodyFetchStatus === "ok" || r.bodyFetchStatus === "manual_filled") {
        bodyAvailableCount += r.cnt;
      } else {
        bodyMissingCount += r.cnt;
      }
    }
    return { bodyAvailableCount, bodyMissingCount };
  }

  private buildCoverageSummary(
    run: typeof patrolRuns.$inferSelect,
    bodyStats: { bodyAvailableCount: number; bodyMissingCount: number },
  ): PatrolCoverageSummary {
    const completedAccountsCount =
      run.validCount + run.partialCount + run.failedCount + run.pendingProfileCount;
    const validCoverageRatio =
      run.totalAccounts === 0
        ? 0
        : Number((run.validCount / run.totalAccounts).toFixed(4));
    const totalBodyObserved = bodyStats.bodyAvailableCount + bodyStats.bodyMissingCount;
    const bodyAvailabilityRatio =
      totalBodyObserved === 0
        ? null
        : Number((bodyStats.bodyAvailableCount / totalBodyObserved).toFixed(4));

    return {
      totalAccounts: run.totalAccounts,
      validCount: run.validCount,
      partialCount: run.partialCount,
      failedCount: run.failedCount,
      pendingProfileCount: run.pendingProfileCount,
      completedAccountsCount,
      validCoverageRatio,
      hasCoverageGap: run.validCount < run.totalAccounts,
      bodyAvailableCount: bodyStats.bodyAvailableCount,
      bodyMissingCount: bodyStats.bodyMissingCount,
      bodyAvailabilityRatio,
    };
  }

  async startRun(
    ownerUserId: string,
    input: StartPatrolRunRequest,
  ): Promise<{ run: PatrolRunDetail; enqueuedAccountCount: number }> {
    const now = this.nowFn();
    const uniqueAccountIds = input.accountIds ? Array.from(new Set(input.accountIds)) : undefined;

    const { runRow, jobsToEnqueue } = await this.db.transaction(async (tx) => {
      const conditions: SQL[] = [
        eq(accounts.ownerUserId, ownerUserId),
        eq(accounts.platform, input.platform),
      ];
      if (uniqueAccountIds && uniqueAccountIds.length > 0) {
        conditions.push(inArray(accounts.id, uniqueAccountIds));
      }

      const targetAccounts = await tx
        .select({
          id: accounts.id,
          profileUrl: accounts.profileUrl,
          profileBindStatus: accounts.profileBindStatus,
        })
        .from(accounts)
        .where(and(...conditions))
        .orderBy(asc(accounts.createdAt));

      if (uniqueAccountIds && targetAccounts.length !== uniqueAccountIds.length) {
        throw new AppContractError(
          404,
          "NOT_FOUND",
          "One or more specified accounts were not found on this platform",
        );
      }

      const pendingAccounts = targetAccounts.filter(
        (a) => !a.profileUrl || a.profileBindStatus === "pending_profile",
      );
      const boundAccounts = targetAccounts.filter(
        (a) => Boolean(a.profileUrl) && a.profileBindStatus === "bound",
      );

      const allPendingOrEmpty = boundAccounts.length === 0;
      const insertedRuns = await tx
        .insert(patrolRuns)
        .values({
          ownerUserId,
          platform: input.platform,
          mode: input.mode,
          adapterName: input.adapterName,
          totalAccounts: targetAccounts.length,
          validCount: 0,
          partialCount: 0,
          failedCount: 0,
          pendingProfileCount: pendingAccounts.length,
          startedAt: now,
          finishedAt: allPendingOrEmpty ? now : null,
          meta: {
            requestedSubset: Boolean(uniqueAccountIds && uniqueAccountIds.length > 0),
          },
        })
        .returning();

      const createdRun = insertedRuns[0]!;

      // Immediately persist `pending_profile` results so coverage denominator & gaps show up right away
      for (const acc of pendingAccounts) {
        await tx.insert(patrolAccountResults).values({
          ownerUserId,
          platform: input.platform,
          patrolRunId: createdRun.id,
          accountId: acc.id,
          status: "pending_profile",
          isEmptyVerified: false,
          postsSeen: 0,
          missingFields: ["profile_url"],
          errorCode: null,
          observedAt: now,
        });
      }

      const fetchMode =
        input.mode === "history_backfill"
          ? ("history_backfill" as const)
          : ("recent_14d" as const);
      const jobs: PatrolAccountJobPayload[] = boundAccounts.map((acc) => ({
        patrolRunId: createdRun.id,
        ownerUserId,
        platform: input.platform,
        accountId: acc.id,
        fetchMode,
        attemptNo: 1,
      }));

      return { runRow: createdRun, jobsToEnqueue: jobs };
    });

    for (const job of jobsToEnqueue) {
      await this.enqueueJob(job);
    }

    const detail = await this.getRunDetail(ownerUserId, runRow.id);
    return {
      run: detail,
      enqueuedAccountCount: jobsToEnqueue.length,
    };
  }

  async listRuns(
    ownerUserId: string,
    query: ListPatrolRunsQuery,
  ): Promise<{ items: PatrolRunSummary[]; total: number }> {
    const conditions: SQL[] = [eq(patrolRuns.ownerUserId, ownerUserId)];
    if (query.platform) {
      conditions.push(eq(patrolRuns.platform, query.platform));
    }
    if (query.mode) {
      conditions.push(eq(patrolRuns.mode, query.mode));
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [totalRows, runs] = await Promise.all([
      this.db.select({ total: count() }).from(patrolRuns).where(whereClause),
      this.db
        .select()
        .from(patrolRuns)
        .where(whereClause)
        .orderBy(desc(patrolRuns.startedAt))
        .limit(query.pageSize)
        .offset(offset),
    ]);

    const items: PatrolRunSummary[] = [];
    for (const run of runs) {
      const bodyStats = await this.computeBodyStatsForRun(ownerUserId, run.id);
      items.push({
        id: run.id,
        platform: run.platform as Platform,
        mode: run.mode as PatrolRunMode,
        adapterName: run.adapterName,
        coverage: this.buildCoverageSummary(run, bodyStats),
        firstCandidateAt: run.firstCandidateAt ? run.firstCandidateAt.toISOString() : null,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
      });
    }

    return {
      items,
      total: Number(totalRows[0]?.total ?? 0),
    };
  }

  async getRunDetail(ownerUserId: string, runId: string): Promise<PatrolRunDetail> {
    const runRows = await this.db
      .select()
      .from(patrolRuns)
      .where(and(eq(patrolRuns.id, runId), eq(patrolRuns.ownerUserId, ownerUserId)))
      .limit(1);

    const run = runRows[0];
    if (!run) {
      throw new AppContractError(404, "NOT_FOUND", "Patrol run not found");
    }

    const [bodyStats, resultRows] = await Promise.all([
      this.computeBodyStatsForRun(ownerUserId, run.id),
      this.db
        .select({
          result: patrolAccountResults,
          accountNickname: accounts.nickname,
          accountPlatformCode: accounts.platformAccountCode,
        })
        .from(patrolAccountResults)
        .innerJoin(
          accounts,
          and(
            eq(accounts.id, patrolAccountResults.accountId),
            eq(accounts.ownerUserId, patrolAccountResults.ownerUserId),
          ),
        )
        .where(
          and(
            eq(patrolAccountResults.patrolRunId, run.id),
            eq(patrolAccountResults.ownerUserId, ownerUserId),
          ),
        )
        .orderBy(asc(patrolAccountResults.status), asc(accounts.platformAccountCode)),
    ]);

    const accountResults: PatrolAccountResultItem[] = resultRows.map((row) => ({
      id: row.result.id,
      accountId: row.result.accountId,
      accountNickname: row.accountNickname,
      accountPlatformCode: row.accountPlatformCode,
      status: row.result.status as PatrolAccountStatus,
      isEmptyVerified: row.result.isEmptyVerified,
      postsSeen: row.result.postsSeen,
      missingFields: Array.isArray(row.result.missingFields) ? row.result.missingFields : [],
      errorCode: row.result.errorCode,
      observedAt: row.result.observedAt.toISOString(),
    }));

    return {
      id: run.id,
      platform: run.platform as Platform,
      mode: run.mode as PatrolRunMode,
      adapterName: run.adapterName,
      coverage: this.buildCoverageSummary(run, bodyStats),
      firstCandidateAt: run.firstCandidateAt ? run.firstCandidateAt.toISOString() : null,
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
      accountResults,
    };
  }

  async retryAccount(
    ownerUserId: string,
    runId: string,
    accountId: string,
  ): Promise<{ patrolRunId: string; accountId: string; attemptNo: number; enqueued: boolean }> {
    const runRows = await this.db
      .select()
      .from(patrolRuns)
      .where(and(eq(patrolRuns.id, runId), eq(patrolRuns.ownerUserId, ownerUserId)))
      .limit(1);

    const run = runRows[0];
    if (!run) {
      throw new AppContractError(404, "NOT_FOUND", "Patrol run not found");
    }

    const accountRows = await this.db
      .select({
        id: accounts.id,
        platform: accounts.platform,
        profileUrl: accounts.profileUrl,
        profileBindStatus: accounts.profileBindStatus,
      })
      .from(accounts)
      .where(
        and(
          eq(accounts.id, accountId),
          eq(accounts.ownerUserId, ownerUserId),
          eq(accounts.platform, run.platform),
        ),
      )
      .limit(1);

    const account = accountRows[0];
    if (!account) {
      throw new AppContractError(404, "NOT_FOUND", "Account not found on this patrol platform");
    }
    if (!account.profileUrl || account.profileBindStatus === "pending_profile") {
      throw new AppContractError(
        409,
        "CONFLICT",
        "该账号仍为「待补主页」状态，请先补齐主页链接后再发起单号重试",
      );
    }

    const maxAttemptRows = await this.db
      .select({
        maxAttempt: sql<number>`coalesce(max(${postMetricSnapshots.observationAttemptNo}), 1)::int`,
      })
      .from(postMetricSnapshots)
      .innerJoin(
        referencePosts,
        and(
          eq(referencePosts.id, postMetricSnapshots.postId),
          eq(referencePosts.ownerUserId, postMetricSnapshots.ownerUserId),
        ),
      )
      .where(
        and(
          eq(postMetricSnapshots.ownerUserId, ownerUserId),
          eq(postMetricSnapshots.patrolRunId, run.id),
          eq(referencePosts.accountId, account.id),
        ),
      );

    const nextAttemptNo = Number(maxAttemptRows[0]?.maxAttempt ?? 1) + 1;
    const fetchMode =
      run.mode === "history_backfill" ? ("history_backfill" as const) : ("recent_14d" as const);

    await this.enqueueJob({
      patrolRunId: run.id,
      ownerUserId,
      platform: run.platform as Platform,
      accountId: account.id,
      fetchMode,
      attemptNo: nextAttemptNo,
    });

    return {
      patrolRunId: run.id,
      accountId: account.id,
      attemptNo: nextAttemptNo,
      enqueued: true,
    };
  }
}
