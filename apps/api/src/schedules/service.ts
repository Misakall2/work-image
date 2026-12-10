import {
  type AppDatabase,
  accounts,
  dailyScheduleEvents,
  dailySchedules,
  devices,
  taskCopyDrafts,
  taskReleases,
  tasks,
  users,
} from "@work-image/db";
import {
  type DailyScheduleAccountRow,
  type DailyScheduleBoardResponse,
  type DailyScheduleEvent,
  type DailyScheduleEventType,
  type DailyScheduleItem,
  type DailyScheduleSourceType,
  type DailyScheduleStatus,
  type ListDailyScheduleEventsQuery,
  type Platform,
  type ScheduleCandidateTask,
  type ScheduleStatusChangeRequest,
  type TaskWorkStatus,
  type UpsertDailyScheduleRequest,
  formatBeijingDate,
} from "@work-image/shared";
import { and, asc, count, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { AuthenticatedSession } from "../auth/service.js";
import { AppContractError, createScheduleConflictError } from "../errors.js";

interface PgErrorWithCode {
  code?: string;
  cause?: { code?: string };
}

function getPgErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const err = error as PgErrorWithCode;
  return err.code ?? err.cause?.code;
}

function resolveTaskTitle(
  draftTitle: string | null | undefined,
  releaseTitle: string | null | undefined,
  topicAngle: string | null | undefined,
): string {
  const candidates = [releaseTitle, draftTitle, topicAngle];
  for (const c of candidates) {
    if (c && c.trim().length > 0) return c.trim();
  }
  return "未命名笔记任务";
}

export class DailySchedulesService {
  constructor(
    private readonly db: AppDatabase,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  private assertMobileAccountAccess(
    session: AuthenticatedSession,
    accountPhoneGroupId: string | null,
  ): void {
    if (session.deviceType === "mobile") {
      if (!session.phoneGroupId || accountPhoneGroupId !== session.phoneGroupId) {
        throw new AppContractError(
          403,
          "FORBIDDEN",
          "Mobile device can only access schedules for accounts inside its assigned phone group",
        );
      }
    }
  }

  private async hydrateScheduleItem(
    ownerUserId: string,
    scheduleRow: typeof dailySchedules.$inferSelect,
  ): Promise<DailyScheduleItem> {
    const taskRows = await this.db
      .select({
        id: tasks.id,
        topicAngle: tasks.topicAngle,
        workStatus: tasks.workStatus,
        hasPrice: tasks.hasPrice,
        activeReleaseId: tasks.activeReleaseId,
        draftTitle: taskCopyDrafts.title,
      })
      .from(tasks)
      .leftJoin(taskCopyDrafts, eq(taskCopyDrafts.taskId, tasks.id))
      .where(and(eq(tasks.id, scheduleRow.taskId), eq(tasks.ownerUserId, ownerUserId)))
      .limit(1);

    const taskRow = taskRows[0];
    let releaseNo: number | null = null;
    let releaseApprovedDateBj: string | null = null;
    let releaseTitle: string | null = null;

    if (taskRow?.activeReleaseId) {
      const relRows = await this.db
        .select({
          releaseNo: taskReleases.releaseNo,
          approvedDateBj: taskReleases.approvedDateBj,
          titleSnapshot: taskReleases.titleSnapshot,
        })
        .from(taskReleases)
        .where(
          and(
            eq(taskReleases.id, taskRow.activeReleaseId),
            eq(taskReleases.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      if (relRows[0]) {
        releaseNo = relRows[0].releaseNo;
        releaseApprovedDateBj = relRows[0].approvedDateBj;
        releaseTitle = relRows[0].titleSnapshot;
      }
    }

    return {
      id: scheduleRow.id,
      accountId: scheduleRow.accountId,
      platform: scheduleRow.platform as Platform,
      scheduleDateBj: scheduleRow.scheduleDate,
      taskId: scheduleRow.taskId,
      taskTitle: resolveTaskTitle(taskRow?.draftTitle, releaseTitle, taskRow?.topicAngle),
      taskWorkStatus: (taskRow?.workStatus ?? "editing") as TaskWorkStatus,
      hasPrice: Boolean(taskRow?.hasPrice),
      activeReleaseId: taskRow?.activeReleaseId ?? null,
      activeReleaseNo: releaseNo,
      activeReleaseApprovedDateBj: releaseApprovedDateBj,
      sourceType: scheduleRow.sourceType as DailyScheduleSourceType,
      status: scheduleRow.status as DailyScheduleStatus,
      isTempAdded: scheduleRow.isTempAdded,
      version: scheduleRow.version,
      updatedByDeviceId: scheduleRow.updatedByDeviceId,
      updatedAt: scheduleRow.updatedAt.toISOString(),
    };
  }

  async getDailyBoard(
    session: AuthenticatedSession,
    requestedDateBj?: string,
  ): Promise<Omit<DailyScheduleBoardResponse, "requestId">> {
    const todayDateBj = formatBeijingDate(this.nowFn());
    const scheduleDateBj = requestedDateBj ?? todayDateBj;
    const enforcedPhoneGroupId = session.deviceType === "mobile" ? session.phoneGroupId : null;

    const accountConditions: SQL[] = [eq(accounts.ownerUserId, session.userId)];
    if (session.deviceType === "mobile") {
      if (!session.phoneGroupId) {
        return {
          enforcedPhoneGroupId: null,
          summary: {
            scheduleDateBj,
            todayDateBj,
            fixedPostingCount: 0,
            tempAddedCount: 0,
            plannedCount: 0,
            pausedCount: 0,
            publishedCount: 0,
            unscheduledFixedCount: 0,
            carryOverCount: 0,
          },
          rows: [],
          tempAddableAccounts: [],
        };
      }
      accountConditions.push(eq(accounts.phoneGroupId, session.phoneGroupId));
    }

    const [allOwnedAccounts, dateSchedules] = await Promise.all([
      this.db
        .select({
          id: accounts.id,
          platform: accounts.platform,
          platformAccountCode: accounts.platformAccountCode,
          nickname: accounts.nickname,
          phoneGroupId: accounts.phoneGroupId,
          isMyPostingAccount: accounts.isMyPostingAccount,
        })
        .from(accounts)
        .where(and(...accountConditions))
        .orderBy(asc(accounts.nickname), asc(accounts.platformAccountCode)),
      this.db
        .select()
        .from(dailySchedules)
        .where(
          and(
            eq(dailySchedules.ownerUserId, session.userId),
            eq(dailySchedules.scheduleDate, scheduleDateBj),
          ),
        ),
    ]);

    const scheduleByAccountId = new Map<string, typeof dailySchedules.$inferSelect>();
    for (const s of dateSchedules) {
      scheduleByAccountId.set(s.accountId, s);
    }

    // Accounts shown on the daily board: fixed posting accounts + accounts explicitly scheduled for this date (including temp-added)
    const boardAccounts = allOwnedAccounts.filter(
      (acc) => acc.isMyPostingAccount || scheduleByAccountId.has(acc.id),
    );
    const tempAddableAccounts = allOwnedAccounts
      .filter((acc) => !acc.isMyPostingAccount && !scheduleByAccountId.has(acc.id))
      .map((acc) => ({
        id: acc.id,
        platform: acc.platform as Platform,
        platformAccountCode: acc.platformAccountCode,
        nickname: acc.nickname,
        phoneGroupId: acc.phoneGroupId,
      }));

    const relevantAccountIds = boardAccounts.map((a) => a.id);
    const taskRows =
      relevantAccountIds.length > 0
        ? await this.db
            .select({
              id: tasks.id,
              accountId: tasks.accountId,
              topicAngle: tasks.topicAngle,
              workStatus: tasks.workStatus,
              hasPrice: tasks.hasPrice,
              activeReleaseId: tasks.activeReleaseId,
              updatedAt: tasks.updatedAt,
              draftTitle: taskCopyDrafts.title,
            })
            .from(tasks)
            .leftJoin(taskCopyDrafts, eq(taskCopyDrafts.taskId, tasks.id))
            .where(
              and(
                eq(tasks.ownerUserId, session.userId),
                inArray(tasks.accountId, relevantAccountIds),
                isNull(tasks.deletedAt),
              ),
            )
            .orderBy(desc(tasks.updatedAt))
        : [];

    const releaseIds = taskRows
      .map((t) => t.activeReleaseId)
      .filter((id): id is string => id !== null);
    const releaseRows =
      releaseIds.length > 0
        ? await this.db
            .select({
              id: taskReleases.id,
              releaseNo: taskReleases.releaseNo,
              approvedDateBj: taskReleases.approvedDateBj,
              titleSnapshot: taskReleases.titleSnapshot,
            })
            .from(taskReleases)
            .where(
              and(eq(taskReleases.ownerUserId, session.userId), inArray(taskReleases.id, releaseIds)),
            )
        : [];
    const releaseById = new Map(releaseRows.map((r) => [r.id, r]));
    const taskById = new Map(taskRows.map((t) => [t.id, t]));

    const tasksByAccount = new Map<string, ScheduleCandidateTask[]>();
    for (const t of taskRows) {
      if (t.workStatus === "completed") continue;
      const rel = t.activeReleaseId ? releaseById.get(t.activeReleaseId) : undefined;
      const candidate: ScheduleCandidateTask = {
        taskId: t.id,
        title: resolveTaskTitle(t.draftTitle, rel?.titleSnapshot, t.topicAngle),
        topicAngle: t.topicAngle,
        workStatus: t.workStatus as TaskWorkStatus,
        hasPrice: t.hasPrice,
        activeReleaseId: t.activeReleaseId,
        activeReleaseNo: rel?.releaseNo ?? null,
        activeReleaseApprovedDateBj: rel?.approvedDateBj ?? null,
        updatedAt: t.updatedAt.toISOString(),
      };
      const list = tasksByAccount.get(t.accountId) ?? [];
      list.push(candidate);
      tasksByAccount.set(t.accountId, list);
    }

    let fixedPostingCount = 0;
    let tempAddedCount = 0;
    let plannedCount = 0;
    let pausedCount = 0;
    let publishedCount = 0;
    let unscheduledFixedCount = 0;
    let carryOverCount = 0;

    const rows: DailyScheduleAccountRow[] = boardAccounts.map((acc) => {
      if (acc.isMyPostingAccount) fixedPostingCount += 1;
      const rawSchedule = scheduleByAccountId.get(acc.id);
      let schedule: DailyScheduleItem | null = null;

      if (rawSchedule) {
        if (rawSchedule.isTempAdded) tempAddedCount += 1;
        if (rawSchedule.status === "planned") plannedCount += 1;
        else if (rawSchedule.status === "paused") pausedCount += 1;
        else if (rawSchedule.status === "published") publishedCount += 1;
        if (rawSchedule.sourceType === "carry_over") carryOverCount += 1;

        const scheduledTask = taskById.get(rawSchedule.taskId);
        const rel = scheduledTask?.activeReleaseId
          ? releaseById.get(scheduledTask.activeReleaseId)
          : undefined;
        schedule = {
          id: rawSchedule.id,
          accountId: rawSchedule.accountId,
          platform: rawSchedule.platform as Platform,
          scheduleDateBj: rawSchedule.scheduleDate,
          taskId: rawSchedule.taskId,
          taskTitle: resolveTaskTitle(
            scheduledTask?.draftTitle,
            rel?.titleSnapshot,
            scheduledTask?.topicAngle,
          ),
          taskWorkStatus: (scheduledTask?.workStatus ?? "completed") as TaskWorkStatus,
          hasPrice: Boolean(scheduledTask?.hasPrice),
          activeReleaseId: scheduledTask?.activeReleaseId ?? null,
          activeReleaseNo: rel?.releaseNo ?? null,
          activeReleaseApprovedDateBj: rel?.approvedDateBj ?? null,
          sourceType: rawSchedule.sourceType as DailyScheduleSourceType,
          status: rawSchedule.status as DailyScheduleStatus,
          isTempAdded: rawSchedule.isTempAdded,
          version: rawSchedule.version,
          updatedByDeviceId: rawSchedule.updatedByDeviceId,
          updatedAt: rawSchedule.updatedAt.toISOString(),
        };
      } else if (acc.isMyPostingAccount) {
        unscheduledFixedCount += 1;
      }

      const candidates = tasksByAccount.get(acc.id) ?? [];
      const carryOverCandidates = candidates.filter(
        (c) => c.workStatus === "ready_to_publish" && c.activeReleaseId !== null,
      );

      return {
        accountId: acc.id,
        platform: acc.platform as Platform,
        platformAccountCode: acc.platformAccountCode,
        nickname: acc.nickname,
        phoneGroupId: acc.phoneGroupId,
        isMyPostingAccount: acc.isMyPostingAccount,
        schedule,
        carryOverCandidates,
        availableTasks: candidates,
      };
    });

    return {
      enforcedPhoneGroupId,
      summary: {
        scheduleDateBj,
        todayDateBj,
        fixedPostingCount,
        tempAddedCount,
        plannedCount,
        pausedCount,
        publishedCount,
        unscheduledFixedCount,
        carryOverCount,
      },
      rows,
      tempAddableAccounts,
    };
  }

  private async throwScheduleConflict(
    ownerUserId: string,
    existing: typeof dailySchedules.$inferSelect,
    message: string,
  ): Promise<never> {
    const existingItem = await this.hydrateScheduleItem(ownerUserId, existing);
    throw createScheduleConflictError({
      code: "SCHEDULE_CONFLICT",
      message,
      accountId: existing.accountId,
      platform: existing.platform as Platform,
      scheduleDateBj: existing.scheduleDate,
      existingScheduleId: existing.id,
      existingTaskId: existing.taskId,
      existingTaskTitle: existingItem.taskTitle,
      existingVersion: existing.version,
    });
  }

  async upsertDailySchedule(
    session: AuthenticatedSession,
    input: UpsertDailyScheduleRequest,
  ): Promise<{
    action: "created" | "replaced";
    schedule: DailyScheduleItem;
    replacedTaskId: string | null;
  }> {
    const current = this.nowFn();
    const scheduleDateBj = input.scheduleDateBj ?? formatBeijingDate(current);

    let savedResult: {
      action: "created" | "replaced";
      row: typeof dailySchedules.$inferSelect;
      replacedTaskId: string | null;
    };

    try {
      savedResult = await this.db.transaction(async (tx) => {
        const accountRows = await tx
          .select({
            id: accounts.id,
            platform: accounts.platform,
            phoneGroupId: accounts.phoneGroupId,
            isMyPostingAccount: accounts.isMyPostingAccount,
          })
          .from(accounts)
          .where(and(eq(accounts.id, input.accountId), eq(accounts.ownerUserId, session.userId)))
          .limit(1);

        const account = accountRows[0];
        if (!account) {
          throw new AppContractError(404, "NOT_FOUND", "Account not found");
        }
        this.assertMobileAccountAccess(session, account.phoneGroupId);

        const taskRows = await tx
          .select({
            id: tasks.id,
            accountId: tasks.accountId,
            platform: tasks.platform,
            workStatus: tasks.workStatus,
            activeReleaseId: tasks.activeReleaseId,
          })
          .from(tasks)
          .where(
            and(
              eq(tasks.id, input.taskId),
              eq(tasks.ownerUserId, session.userId),
              isNull(tasks.deletedAt),
            ),
          )
          .limit(1);

        const task = taskRows[0];
        if (!task) {
          throw new AppContractError(404, "NOT_FOUND", "Task not found");
        }
        if (task.accountId !== account.id || task.platform !== account.platform) {
          throw new AppContractError(
            400,
            "VALIDATION_ERROR",
            "Selected task does not belong to the target account or platform",
          );
        }
        if (task.workStatus === "completed") {
          throw new AppContractError(
            409,
            "CONFLICT",
            "该任务已完成发布归档，不能再安排到新的每日排期",
          );
        }
        if (input.sourceType === "carry_over") {
          if (task.workStatus !== "ready_to_publish" || !task.activeReleaseId) {
            throw new AppContractError(
              400,
              "VALIDATION_ERROR",
              "只有已审核定稿且存在有效待发 Release 的任务才允许「跨天沿用（今天发这篇）」",
            );
          }
        }

        const existingRows = await tx
          .select()
          .from(dailySchedules)
          .where(
            and(
              eq(dailySchedules.accountId, account.id),
              eq(dailySchedules.platform, account.platform),
              eq(dailySchedules.scheduleDate, scheduleDateBj),
            ),
          )
          .for("update")
          .limit(1);

        const existing = existingRows[0];
        const resolvedIsTempAdded =
          input.isTempAdded !== undefined ? input.isTempAdded : !account.isMyPostingAccount;

        if (existing) {
          if (existing.status === "published") {
            throw new AppContractError(
              409,
              "CONFLICT",
              `该账号在 ${scheduleDateBj} 已有已发布的排期记录，不可替换`,
            );
          }

          if (!input.replaceExisting || input.expectedVersion !== existing.version) {
            const existingTaskRows = await tx
              .select({
                topicAngle: tasks.topicAngle,
                draftTitle: taskCopyDrafts.title,
              })
              .from(tasks)
              .leftJoin(taskCopyDrafts, eq(taskCopyDrafts.taskId, tasks.id))
              .where(eq(tasks.id, existing.taskId))
              .limit(1);

            throw createScheduleConflictError({
              code: "SCHEDULE_CONFLICT",
              message: !input.replaceExisting
                ? `该账号在 ${scheduleDateBj} 已有排期安排（v${existing.version}），请确认后再替换`
                : `该账号在 ${scheduleDateBj} 的排期已更新至 v${existing.version}，请刷新核对后再确认替换`,
              accountId: existing.accountId,
              platform: existing.platform as Platform,
              scheduleDateBj: existing.scheduleDate,
              existingScheduleId: existing.id,
              existingTaskId: existing.taskId,
              existingTaskTitle: resolveTaskTitle(
                existingTaskRows[0]?.draftTitle,
                null,
                existingTaskRows[0]?.topicAngle,
              ),
              existingVersion: existing.version,
            });
          }

          const updatedRows = await tx
            .update(dailySchedules)
            .set({
              taskId: task.id,
              sourceType: input.sourceType,
              status: "planned",
              isTempAdded: existing.isTempAdded || resolvedIsTempAdded,
              version: existing.version + 1,
              updatedByDeviceId: session.deviceId,
              updatedAt: current,
            })
            .where(eq(dailySchedules.id, existing.id))
            .returning();

          const updated = updatedRows[0]!;
          await tx.insert(dailyScheduleEvents).values({
            ownerUserId: session.userId,
            scheduleId: updated.id,
            accountId: updated.accountId,
            platform: updated.platform,
            scheduleDate: updated.scheduleDate,
            eventType: "replaced",
            oldTaskId: existing.taskId,
            newTaskId: updated.taskId,
            oldSourceType: existing.sourceType,
            newSourceType: updated.sourceType,
            actorUserId: session.userId,
            actorDeviceId: session.deviceId,
            reason: input.reason ?? "显式确认替换当日排期（原未发稿保留）",
            createdAt: current,
          });

          return {
            action: "replaced" as const,
            row: updated,
            replacedTaskId: existing.taskId,
          };
        }

        const insertedRows = await tx
          .insert(dailySchedules)
          .values({
            ownerUserId: session.userId,
            accountId: account.id,
            platform: account.platform,
            scheduleDate: scheduleDateBj,
            taskId: task.id,
            sourceType: input.sourceType,
            status: "planned",
            isTempAdded: resolvedIsTempAdded,
            version: 1,
            updatedByDeviceId: session.deviceId,
            updatedAt: current,
          })
          .returning();

        const created = insertedRows[0]!;
        await tx.insert(dailyScheduleEvents).values({
          ownerUserId: session.userId,
          scheduleId: created.id,
          accountId: created.accountId,
          platform: created.platform,
          scheduleDate: created.scheduleDate,
          eventType: "created",
          oldTaskId: null,
          newTaskId: created.taskId,
          oldSourceType: null,
          newSourceType: created.sourceType,
          actorUserId: session.userId,
          actorDeviceId: session.deviceId,
          reason:
            input.reason ??
            (input.sourceType === "carry_over"
              ? "跨天沿用昨日待发定稿（今天发这篇）"
              : resolvedIsTempAdded
                ? "当日临时加号排期"
                : "创建今日发帖排期"),
          createdAt: current,
        });

        return {
          action: "created" as const,
          row: created,
          replacedTaskId: null,
        };
      });
    } catch (error) {
      // Handle true millisecond concurrent INSERT race on uq_daily_schedules_account_platform_date
      if (getPgErrorCode(error) === "23505") {
        const winnerRows = await this.db
          .select()
          .from(dailySchedules)
          .where(
            and(
              eq(dailySchedules.ownerUserId, session.userId),
              eq(dailySchedules.accountId, input.accountId),
              eq(dailySchedules.scheduleDate, scheduleDateBj),
            ),
          )
          .limit(1);
        if (winnerRows[0]) {
          await this.throwScheduleConflict(
            session.userId,
            winnerRows[0],
            `并发排期冲突：另一终端已先为该账号在 ${scheduleDateBj} 安排任务，请确认是否替换`,
          );
        }
      }
      throw error;
    }

    const hydrated = await this.hydrateScheduleItem(session.userId, savedResult.row);
    return {
      action: savedResult.action,
      schedule: hydrated,
      replacedTaskId: savedResult.replacedTaskId,
    };
  }

  async changeScheduleStatus(
    session: AuthenticatedSession,
    scheduleId: string,
    targetAction: "paused" | "resumed",
    input: ScheduleStatusChangeRequest,
  ): Promise<{
    action: "paused" | "resumed";
    schedule: DailyScheduleItem;
  }> {
    const current = this.nowFn();

    const updatedRow = await this.db.transaction(async (tx) => {
      const rows = await tx
        .select({
          schedule: dailySchedules,
          accountPhoneGroupId: accounts.phoneGroupId,
        })
        .from(dailySchedules)
        .innerJoin(
          accounts,
          and(
            eq(accounts.id, dailySchedules.accountId),
            eq(accounts.ownerUserId, dailySchedules.ownerUserId),
          ),
        )
        .where(and(eq(dailySchedules.id, scheduleId), eq(dailySchedules.ownerUserId, session.userId)))
        .for("update")
        .limit(1);

      const found = rows[0];
      if (!found) {
        throw new AppContractError(404, "NOT_FOUND", "Daily schedule not found");
      }
      this.assertMobileAccountAccess(session, found.accountPhoneGroupId);

      const existing = found.schedule;
      if (existing.status === "published") {
        throw new AppContractError(409, "CONFLICT", "已发布的排期记录不能暂停或恢复");
      }
      if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
        const existingTaskRows = await tx
          .select({ topicAngle: tasks.topicAngle, draftTitle: taskCopyDrafts.title })
          .from(tasks)
          .leftJoin(taskCopyDrafts, eq(taskCopyDrafts.taskId, tasks.id))
          .where(eq(tasks.id, existing.taskId))
          .limit(1);

        throw createScheduleConflictError({
          code: "SCHEDULE_CONFLICT",
          message: `排期版本已更新至 v${existing.version}，请刷新后重试`,
          accountId: existing.accountId,
          platform: existing.platform as Platform,
          scheduleDateBj: existing.scheduleDate,
          existingScheduleId: existing.id,
          existingTaskId: existing.taskId,
          existingTaskTitle: resolveTaskTitle(
            existingTaskRows[0]?.draftTitle,
            null,
            existingTaskRows[0]?.topicAngle,
          ),
          existingVersion: existing.version,
        });
      }

      const nextStatus: DailyScheduleStatus = targetAction === "paused" ? "paused" : "planned";
      if (existing.status === nextStatus) {
        return existing;
      }

      const updated = await tx
        .update(dailySchedules)
        .set({
          status: nextStatus,
          version: existing.version + 1,
          updatedByDeviceId: session.deviceId,
          updatedAt: current,
        })
        .where(eq(dailySchedules.id, existing.id))
        .returning();

      const saved = updated[0]!;
      await tx.insert(dailyScheduleEvents).values({
        ownerUserId: session.userId,
        scheduleId: saved.id,
        accountId: saved.accountId,
        platform: saved.platform,
        scheduleDate: saved.scheduleDate,
        eventType: targetAction,
        oldTaskId: saved.taskId,
        newTaskId: saved.taskId,
        oldSourceType: saved.sourceType,
        newSourceType: saved.sourceType,
        actorUserId: session.userId,
        actorDeviceId: session.deviceId,
        reason:
          input.reason ??
          (targetAction === "paused" ? "当天临时暂停该账号发帖安排" : "恢复当日发帖安排"),
        createdAt: current,
      });

      return saved;
    });

    return {
      action: targetAction,
      schedule: await this.hydrateScheduleItem(session.userId, updatedRow),
    };
  }

  async listEvents(
    session: AuthenticatedSession,
    query: ListDailyScheduleEventsQuery,
  ): Promise<{ items: DailyScheduleEvent[]; total: number }> {
    const conditions: SQL[] = [eq(dailyScheduleEvents.ownerUserId, session.userId)];
    if (query.date) {
      conditions.push(eq(dailyScheduleEvents.scheduleDate, query.date));
    }
    if (query.accountId) {
      conditions.push(eq(dailyScheduleEvents.accountId, query.accountId));
    }
    if (query.scheduleId) {
      conditions.push(eq(dailyScheduleEvents.scheduleId, query.scheduleId));
    }
    if (query.eventType) {
      conditions.push(eq(dailyScheduleEvents.eventType, query.eventType));
    }

    if (session.deviceType === "mobile") {
      if (!session.phoneGroupId) {
        return { items: [], total: 0 };
      }
      const groupAccounts = await this.db
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            eq(accounts.ownerUserId, session.userId),
            eq(accounts.phoneGroupId, session.phoneGroupId),
          ),
        );
      if (groupAccounts.length === 0) {
        return { items: [], total: 0 };
      }
      conditions.push(
        inArray(
          dailyScheduleEvents.accountId,
          groupAccounts.map((a) => a.id),
        ),
      );
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [totalRows, eventRows, accountRows, deviceRows, userRows] = await Promise.all([
      this.db.select({ total: count() }).from(dailyScheduleEvents).where(whereClause),
      this.db
        .select()
        .from(dailyScheduleEvents)
        .where(whereClause)
        .orderBy(desc(dailyScheduleEvents.createdAt), desc(dailyScheduleEvents.id))
        .limit(query.pageSize)
        .offset(offset),
      this.db
        .select({
          id: accounts.id,
          nickname: accounts.nickname,
          platformAccountCode: accounts.platformAccountCode,
        })
        .from(accounts)
        .where(eq(accounts.ownerUserId, session.userId)),
      this.db
        .select({ id: devices.id, deviceName: devices.deviceName })
        .from(devices)
        .where(eq(devices.ownerUserId, session.userId)),
      this.db
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(eq(users.id, session.userId))
        .limit(1),
    ]);

    const referencedTaskIds = Array.from(
      new Set(
        eventRows
          .flatMap((e) => [e.oldTaskId, e.newTaskId])
          .filter((id): id is string => id !== null),
      ),
    );
    const taskTitleRows =
      referencedTaskIds.length > 0
        ? await this.db
            .select({
              id: tasks.id,
              topicAngle: tasks.topicAngle,
              draftTitle: taskCopyDrafts.title,
            })
            .from(tasks)
            .leftJoin(taskCopyDrafts, eq(taskCopyDrafts.taskId, tasks.id))
            .where(
              and(eq(tasks.ownerUserId, session.userId), inArray(tasks.id, referencedTaskIds)),
            )
        : [];

    const accountMap = new Map(accountRows.map((a) => [a.id, a]));
    const deviceMap = new Map(deviceRows.map((d) => [d.id, d.deviceName]));
    const taskTitleMap = new Map(
      taskTitleRows.map((t) => [t.id, resolveTaskTitle(t.draftTitle, null, t.topicAngle)]),
    );
    const actorUsername = userRows[0]?.username ?? "operator";

    return {
      total: Number(totalRows[0]?.total ?? 0),
      items: eventRows.map((e) => {
        const acc = accountMap.get(e.accountId);
        return {
          id: e.id,
          scheduleId: e.scheduleId,
          accountId: e.accountId,
          accountNickname: acc?.nickname ?? "Unknown Account",
          accountPlatformCode: acc?.platformAccountCode ?? "",
          platform: e.platform as Platform,
          scheduleDateBj: e.scheduleDate,
          eventType: e.eventType as DailyScheduleEventType,
          oldTaskId: e.oldTaskId,
          oldTaskTitle: e.oldTaskId ? taskTitleMap.get(e.oldTaskId) ?? null : null,
          newTaskId: e.newTaskId,
          newTaskTitle: e.newTaskId ? taskTitleMap.get(e.newTaskId) ?? null : null,
          oldSourceType: e.oldSourceType as DailyScheduleSourceType | null,
          newSourceType: e.newSourceType as DailyScheduleSourceType | null,
          actorUserId: e.actorUserId,
          actorUsername,
          actorDeviceId: e.actorDeviceId,
          actorDeviceName: e.actorDeviceId ? deviceMap.get(e.actorDeviceId) ?? null : null,
          reason: e.reason,
          createdAt: e.createdAt.toISOString(),
        };
      }),
    };
  }
}
