import {
  type AppDatabase,
  accounts,
  dailyScheduleEvents,
  dailySchedules,
  publishRecords,
  taskReleases,
  tasks,
} from "@work-image/db";
import {
  type ClaimHistoryReleaseItem,
  type ConfirmPublishRequest,
  type Platform,
  type PublishConfirmMethod,
  type PublishRecordListQuery,
  type PublishRecordSummary,
  type ReleaseStatus,
  type TaskWorkStatus,
  type UpdatePublishRecordRequest,
  formatBeijingDate,
} from "@work-image/shared";
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import type { AuthenticatedSession } from "../auth/service.js";
import { AppContractError } from "../errors.js";

export function extractPlatformPostIdFromUrl(
  platform: Platform,
  url: string | null | undefined,
): string | null {
  if (!url) return null;
  if (platform === "xhs") {
    const match = /\/(?:explore|discovery\/item|notes?)\/([a-fA-F0-9]{16,32})/i.exec(url);
    return match?.[1] ?? null;
  }
  const match = /\/(?:video|note)\/(\d{10,24})/.exec(url);
  return match?.[1] ?? null;
}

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

export class PublishRecordsService {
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
          "This release belongs to an account outside your mobile device's assigned phone group",
        );
      }
    }
  }

  /**
   * Manually confirm that a release (current `active` OR historical `suspended`/`superseded`
   * with `was_ever_claimable = true`) was published to the platform (PRD §3.6 & Tech Spec §2.3).
   * - Idempotent on duplicate confirmation of the same release (updates link/time in place).
   * - Enforces global uniqueness of `(platform, platform_post_id)` and primary `(task_id, platform)`.
   * - Never overwrites V1 attribution with V2; allows explicit handling when a newer active V2 exists.
   */
  async confirmPublish(
    session: AuthenticatedSession,
    releaseId: string,
    input: ConfirmPublishRequest,
  ): Promise<{
    reused: boolean;
    workStatus: TaskWorkStatus;
    releaseStatus: ReleaseStatus;
    record: PublishRecordSummary;
    hasActiveNewerRelease: boolean;
    activeNewerReleaseId: string | null;
  }> {
    const now = this.nowFn();
    const parsedPublishedAt = input.platformPublishedAt
      ? new Date(input.platformPublishedAt)
      : null;

    return this.db.transaction(async (tx) => {
      const joined = await tx
        .select({
          release: taskReleases,
          task: tasks,
          account: accounts,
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
        .innerJoin(
          accounts,
          and(
            eq(accounts.id, taskReleases.accountId),
            eq(accounts.ownerUserId, taskReleases.ownerUserId),
          ),
        )
        .where(and(eq(taskReleases.id, releaseId), eq(taskReleases.ownerUserId, session.userId)))
        .limit(1);

      const found = joined[0];
      if (!found) {
        throw new AppContractError(404, "NOT_FOUND", "Release not found");
      }

      this.assertMobileGroupAccess(session, found.account.phoneGroupId);

      // Lock parent task row to serialize publish confirmations / revisions
      const lockedTaskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, found.task.id), eq(tasks.ownerUserId, session.userId)))
        .for("update")
        .limit(1);
      const lockedTask = lockedTaskRows[0]!;

      const lockedReleaseRows = await tx
        .select()
        .from(taskReleases)
        .where(and(eq(taskReleases.id, releaseId), eq(taskReleases.ownerUserId, session.userId)))
        .for("update")
        .limit(1);
      const lockedRelease = lockedReleaseRows[0]!;

      if (!lockedRelease.wasEverClaimable) {
        throw new AppContractError(
          409,
          "CONFLICT",
          "Only releases that were ever claimable can be confirmed as published",
        );
      }

      const platform = lockedRelease.platform as Platform;
      const resolvedUrl = input.platformPostUrl ?? null;
      const resolvedPostId =
        input.platformPostId ?? extractPlatformPostIdFromUrl(platform, resolvedUrl);

      // 1. Check if THIS release already has a publish_records row (idempotent update per PRD §3.6)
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
        const nextUrl =
          input.platformPostUrl !== undefined
            ? input.platformPostUrl
            : existingForRelease.platformPostUrl;
        const nextPostId =
          input.platformPostId !== undefined
            ? input.platformPostId
            : input.platformPostUrl !== undefined
              ? extractPlatformPostIdFromUrl(platform, input.platformPostUrl)
              : existingForRelease.platformPostId;
        const nextPublishedAt =
          input.platformPublishedAt !== undefined
            ? parsedPublishedAt
            : existingForRelease.platformPublishedAt;

        if (nextPostId) {
          const conflictingPost = await tx
            .select({ id: publishRecords.id, releaseId: publishRecords.releaseId })
            .from(publishRecords)
            .where(
              and(
                eq(publishRecords.platform, platform),
                eq(publishRecords.platformPostId, nextPostId),
                ne(publishRecords.id, existingForRelease.id),
              ),
            )
            .limit(1);
          if (conflictingPost[0]) {
            throw new AppContractError(
              409,
              "CONFLICT",
              `平台作品 ${nextPostId} 已归属至其他发布记录，单个平台作品不能重复关联多条任务`,
            );
          }
        }

        const updatedRows = await tx
          .update(publishRecords)
          .set({
            platformPostUrl: nextUrl,
            platformPostId: nextPostId,
            platformPublishedAt: nextPublishedAt,
          })
          .where(eq(publishRecords.id, existingForRelease.id))
          .returning();
        const updatedRecord = updatedRows[0]!;

        const activeOther =
          lockedTask.activeReleaseId && lockedTask.activeReleaseId !== lockedRelease.id
            ? lockedTask.activeReleaseId
            : null;

        return {
          reused: true,
          workStatus: lockedTask.workStatus as TaskWorkStatus,
          releaseStatus: lockedRelease.releaseStatus as ReleaseStatus,
          record: mapPublishRecordSummary({
            record: updatedRecord,
            release: lockedRelease,
            account: found.account,
          }),
          hasActiveNewerRelease: activeOther !== null,
          activeNewerReleaseId: activeOther,
        };
      }

      // 2. Check primary publish record uniqueness on (task_id, platform) -> never overwrite another version!
      const existingPrimaryRows = await tx
        .select({ id: publishRecords.id, releaseId: publishRecords.releaseId })
        .from(publishRecords)
        .where(
          and(
            eq(publishRecords.taskId, lockedTask.id),
            eq(publishRecords.platform, platform),
            eq(publishRecords.isPrimary, true),
          ),
        )
        .limit(1);
      if (existingPrimaryRows[0]) {
        throw new AppContractError(
          409,
          "CONFLICT",
          "该任务在此平台已存在主发布记录，禁止使用其他版本覆盖既有历史归属",
        );
      }

      // 3. Check global uniqueness of (platform, platform_post_id)
      if (resolvedPostId) {
        const duplicatePostRows = await tx
          .select({ id: publishRecords.id, releaseId: publishRecords.releaseId })
          .from(publishRecords)
          .where(
            and(
              eq(publishRecords.platform, platform),
              eq(publishRecords.platformPostId, resolvedPostId),
            ),
          )
          .limit(1);
        if (duplicatePostRows[0]) {
          throw new AppContractError(
            409,
            "CONFLICT",
            `平台作品 ${resolvedPostId} 已归属至其他发布记录，单个平台作品不能重复关联多条任务`,
          );
        }
      }

      // 4. Insert publish_records row & transition target release -> 'published'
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
            confirmMethod: "manual",
            platformPostId: resolvedPostId,
            platformPostUrl: resolvedUrl,
            platformPublishedAt: parsedPublishedAt,
            confirmedAt: now,
          })
          .returning();
        createdRecord = inserted[0]!;
      } catch (error) {
        if (getPgErrorCode(error) === "23505") {
          throw new AppContractError(
            409,
            "CONFLICT",
            "发布记录唯一约束冲突（作品链接/ID或任务主发布记录已存在）",
          );
        }
        throw error;
      }

      await tx
        .update(taskReleases)
        .set({ releaseStatus: "published" })
        .where(eq(taskReleases.id, lockedRelease.id));

      // 5. Handle task work_status & any newer active release (Tech Spec §2.3 step 4)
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

      // 6. Sync daily_schedules strictly for the effective Beijing publish date (PRD §7.1: backfilling yesterday's publish must NOT alter today's schedule published count)
      const effectivePublishDateBj = formatBeijingDate(parsedPublishedAt ?? now);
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
          reason: `人工确认发布 V${lockedRelease.releaseNo} 同步排期状态`,
          createdAt: now,
        });
      }

      return {
        reused: false,
        workStatus: nextWorkStatus,
        releaseStatus: "published" as const,
        record: mapPublishRecordSummary({
          record: createdRecord,
          release: lockedRelease,
          account: found.account,
        }),
        hasActiveNewerRelease: remainingActiveNewerId !== null,
        activeNewerReleaseId: remainingActiveNewerId,
      };
    });
  }

  /**
   * Backfill or update platform post URL / post ID / actual platform publish timestamp.
   */
  async updatePublishRecord(
    session: AuthenticatedSession,
    recordId: string,
    input: UpdatePublishRecordRequest,
  ): Promise<PublishRecordSummary> {
    const parsedPublishedAt =
      input.platformPublishedAt === undefined
        ? undefined
        : input.platformPublishedAt === null
          ? null
          : new Date(input.platformPublishedAt);

    return this.db.transaction(async (tx) => {
      const joined = await tx
        .select({
          record: publishRecords,
          release: {
            releaseNo: taskReleases.releaseNo,
            titleSnapshot: taskReleases.titleSnapshot,
          },
          account: accounts,
        })
        .from(publishRecords)
        .innerJoin(
          taskReleases,
          and(
            eq(taskReleases.id, publishRecords.releaseId),
            eq(taskReleases.ownerUserId, publishRecords.ownerUserId),
          ),
        )
        .innerJoin(
          accounts,
          and(
            eq(accounts.id, publishRecords.accountId),
            eq(accounts.ownerUserId, publishRecords.ownerUserId),
          ),
        )
        .where(and(eq(publishRecords.id, recordId), eq(publishRecords.ownerUserId, session.userId)))
        .limit(1);

      const found = joined[0];
      if (!found) {
        throw new AppContractError(404, "NOT_FOUND", "Publish record not found");
      }

      this.assertMobileGroupAccess(session, found.account.phoneGroupId);

      const platform = found.record.platform as Platform;
      const nextUrl =
        input.platformPostUrl !== undefined ? input.platformPostUrl : found.record.platformPostUrl;
      const nextPostId =
        input.platformPostId !== undefined
          ? input.platformPostId
          : input.platformPostUrl !== undefined
            ? extractPlatformPostIdFromUrl(platform, input.platformPostUrl)
            : found.record.platformPostId;
      const nextPublishedAt =
        parsedPublishedAt !== undefined ? parsedPublishedAt : found.record.platformPublishedAt;

      if (nextPostId) {
        const duplicateRows = await tx
          .select({ id: publishRecords.id })
          .from(publishRecords)
          .where(
            and(
              eq(publishRecords.platform, platform),
              eq(publishRecords.platformPostId, nextPostId),
              ne(publishRecords.id, found.record.id),
            ),
          )
          .limit(1);
        if (duplicateRows[0]) {
          throw new AppContractError(
            409,
            "CONFLICT",
            `平台作品 ${nextPostId} 已归属至其他发布记录，不能重复关联`,
          );
        }
      }

      const updatedRows = await tx
        .update(publishRecords)
        .set({
          platformPostUrl: nextUrl,
          platformPostId: nextPostId,
          platformPublishedAt: nextPublishedAt,
        })
        .where(eq(publishRecords.id, found.record.id))
        .returning();

      return mapPublishRecordSummary({
        record: updatedRows[0]!,
        release: found.release,
        account: found.account,
      });
    });
  }

  async listPublishRecords(
    session: AuthenticatedSession,
    query: PublishRecordListQuery,
  ): Promise<{
    enforcedPhoneGroupId: string | null;
    items: PublishRecordSummary[];
  }> {
    const enforcedPhoneGroupId = session.deviceType === "mobile" ? session.phoneGroupId : null;
    if (session.deviceType === "mobile" && !enforcedPhoneGroupId) {
      return { enforcedPhoneGroupId: null, items: [] };
    }

    const conditions = [eq(publishRecords.ownerUserId, session.userId)];
    if (session.deviceType === "mobile" && enforcedPhoneGroupId) {
      conditions.push(eq(accounts.phoneGroupId, enforcedPhoneGroupId));
    }
    if (query.taskId) {
      conditions.push(eq(publishRecords.taskId, query.taskId));
    }
    if (query.accountId) {
      conditions.push(eq(publishRecords.accountId, query.accountId));
    }

    const rows = await this.db
      .select({
        record: publishRecords,
        release: {
          releaseNo: taskReleases.releaseNo,
          titleSnapshot: taskReleases.titleSnapshot,
        },
        account: {
          nickname: accounts.nickname,
          platformAccountCode: accounts.platformAccountCode,
        },
      })
      .from(publishRecords)
      .innerJoin(
        taskReleases,
        and(
          eq(taskReleases.id, publishRecords.releaseId),
          eq(taskReleases.ownerUserId, publishRecords.ownerUserId),
        ),
      )
      .innerJoin(
        accounts,
        and(
          eq(accounts.id, publishRecords.accountId),
          eq(accounts.ownerUserId, publishRecords.ownerUserId),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(publishRecords.confirmedAt));

    return {
      enforcedPhoneGroupId,
      items: rows.map(mapPublishRecordSummary),
    };
  }

  /**
   * List all claimable historical releases (`was_ever_claimable = true`), including
   * `suspended`, `superseded`, `published`, and `active`, so operators can archive missed
   * V1 publishes accurately without overwriting with V2 (PRD §3.6 & Tech Spec §2.3).
   */
  async listClaimHistory(session: AuthenticatedSession): Promise<{
    enforcedPhoneGroupId: string | null;
    items: ClaimHistoryReleaseItem[];
  }> {
    const enforcedPhoneGroupId = session.deviceType === "mobile" ? session.phoneGroupId : null;
    if (session.deviceType === "mobile" && !enforcedPhoneGroupId) {
      return { enforcedPhoneGroupId: null, items: [] };
    }

    const conditions = [
      eq(taskReleases.ownerUserId, session.userId),
      eq(taskReleases.wasEverClaimable, true),
      isNull(tasks.deletedAt),
    ];
    if (session.deviceType === "mobile" && enforcedPhoneGroupId) {
      conditions.push(eq(accounts.phoneGroupId, enforcedPhoneGroupId));
    }

    const rows = await this.db
      .select({
        release: taskReleases,
        task: {
          activeReleaseId: tasks.activeReleaseId,
        },
        account: accounts,
      })
      .from(taskReleases)
      .innerJoin(
        tasks,
        and(eq(tasks.id, taskReleases.taskId), eq(tasks.ownerUserId, taskReleases.ownerUserId)),
      )
      .innerJoin(
        accounts,
        and(
          eq(accounts.id, taskReleases.accountId),
          eq(accounts.ownerUserId, taskReleases.ownerUserId),
        ),
      )
      .where(and(...conditions))
      .orderBy(desc(taskReleases.approvedAt), desc(taskReleases.releaseNo));

    if (rows.length === 0) {
      return { enforcedPhoneGroupId, items: [] };
    }

    const releaseIds = rows.map((r) => r.release.id);
    const pubRows = await this.db
      .select()
      .from(publishRecords)
      .where(
        and(
          eq(publishRecords.ownerUserId, session.userId),
          inArray(publishRecords.releaseId, releaseIds),
        ),
      );
    const pubByRelease = new Map(pubRows.map((p) => [p.releaseId, p]));

    const items: ClaimHistoryReleaseItem[] = rows.map(({ release, task, account }) => {
      const pub = pubByRelease.get(release.id);
      const activeNewerReleaseId =
        task.activeReleaseId && task.activeReleaseId !== release.id ? task.activeReleaseId : null;

      return {
        releaseId: release.id,
        taskId: release.taskId,
        accountId: account.id,
        phoneGroupId: account.phoneGroupId,
        platform: release.platform as Platform,
        accountNickname: account.nickname,
        accountPlatformCode: account.platformAccountCode,
        releaseNo: release.releaseNo,
        titleSnapshot: release.titleSnapshot,
        releaseStatus: release.releaseStatus as ReleaseStatus,
        wasEverClaimable: release.wasEverClaimable,
        approvedAt: release.approvedAt.toISOString(),
        approvedDateBj: release.approvedDateBj,
        hasPrice: release.hasPrice,
        quoteVersion: release.quoteVersion,
        hasNewerActiveRelease: activeNewerReleaseId !== null,
        activeNewerReleaseId,
        publishRecord: pub
          ? mapPublishRecordSummary({
              record: pub,
              release,
              account,
            })
          : null,
      };
    });

    return { enforcedPhoneGroupId, items };
  }
}
