import { createHash, randomUUID } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  referencePostRevisions,
  referencePosts,
  taskCopyDrafts,
  taskCopyVersions,
  tasks,
} from "@work-image/db";
import {
  type BodyFetchStatus,
  type CloneTaskToAccountRequest,
  type CopyVersionKind,
  type CreateTaskCopyVersionRequest,
  type CreateTaskRequest,
  type ListTasksQuery,
  type Platform,
  type ReferencePostAccountSummary,
  type SaveTaskDraftRequest,
  type TaskAccountProfileSnapshot,
  TaskAccountProfileSnapshotSchema,
  type TaskCopyDraft,
  type TaskCopyVersion,
  type TaskDetail,
  type TaskImageMode,
  type TaskReferenceSummary,
  type TaskSummary,
  type TaskWorkStatus,
  type UpdateTaskBriefRequest,
} from "@work-image/shared";
import { and, count, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { AppContractError, createDraftRevisionConflictError } from "../errors.js";

type AccountRow = typeof accounts.$inferSelect;
type TaskRow = typeof tasks.$inferSelect;
type DraftRow = typeof taskCopyDrafts.$inferSelect;
type VersionRow = typeof taskCopyVersions.$inferSelect;

/**
 * Deterministic copy content hash per technical spec §2.4:
 * `sha256(title | body | sorted_hashtags)`.
 */
export function computeCopyContentHash(title: string, body: string, hashtags: string[]): string {
  const sortedTags = [...hashtags]
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
    .sort();
  return createHash("sha256")
    .update(`${title}\n---\n${body}\n---\n${sortedTags.join("|")}`, "utf8")
    .digest("hex");
}

function buildAccountProfileSnapshot(account: AccountRow, now: Date): TaskAccountProfileSnapshot {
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

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function mapDraftRow(row: DraftRow): TaskCopyDraft {
  return {
    taskId: row.taskId,
    title: row.title,
    body: row.body,
    hashtags: Array.isArray(row.hashtags) ? row.hashtags : [],
    contentHash: row.contentHash.trim(),
    doubaoPromptRendered: row.doubaoPromptRendered,
    templateVersionId: row.templateVersionId,
    batchToken: row.batchToken,
    quoteVerifiedVersion: row.quoteVerifiedVersion,
    revision: row.revision,
    updatedByDeviceId: row.updatedByDeviceId,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapVersionRow(row: VersionRow): TaskCopyVersion {
  return {
    id: row.id,
    taskId: row.taskId,
    versionNo: row.versionNo,
    versionKind: row.versionKind as CopyVersionKind,
    isCurrent: row.isCurrent,
    title: row.title,
    body: row.body,
    hashtags: Array.isArray(row.hashtags) ? row.hashtags : [],
    contentHash: row.contentHash.trim(),
    doubaoPromptRendered: row.doubaoPromptRendered,
    templateVersionId: row.templateVersionId,
    createdByDeviceId: row.createdByDeviceId,
    submittedAt: row.submittedAt ? row.submittedAt.toISOString() : null,
    supersededAt: row.supersededAt ? row.supersededAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapTaskSummary(
  task: TaskRow,
  account: ReferencePostAccountSummary,
  draft: DraftRow,
): TaskSummary {
  return {
    id: task.id,
    platform: task.platform as Platform,
    accountId: task.accountId,
    account,
    referencePostId: task.referencePostId,
    referencePostRevisionId: task.referencePostRevisionId,
    topicGroupId: task.topicGroupId,
    workStatus: task.workStatus as TaskWorkStatus,
    topicAngle: task.topicAngle,
    tradeFocus: task.tradeFocus,
    openingHook: task.openingHook,
    mainSellingPoint: task.mainSellingPoint,
    imageMode: task.imageMode as TaskImageMode,
    quoteVersion: task.quoteVersion,
    hasPrice: task.hasPrice,
    draftTitle: draft.title,
    draftRevision: draft.revision,
    draftUpdatedAt: draft.updatedAt.toISOString(),
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

export class TasksService {
  constructor(private readonly db: AppDatabase) {}

  private async loadReferenceSummary(
    ownerUserId: string,
    referencePostId: string | null,
    referencePostRevisionId: string | null,
  ): Promise<TaskReferenceSummary | null> {
    if (!referencePostId) return null;

    const refRows = await this.db
      .select({
        post: referencePosts,
        account: {
          id: accounts.id,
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
      .where(
        and(eq(referencePosts.id, referencePostId), eq(referencePosts.ownerUserId, ownerUserId)),
      )
      .limit(1);

    const ref = refRows[0];
    if (!ref) return null;

    let lockedRev: typeof referencePostRevisions.$inferSelect | null = null;
    if (referencePostRevisionId) {
      const revRows = await this.db
        .select()
        .from(referencePostRevisions)
        .where(
          and(
            eq(referencePostRevisions.id, referencePostRevisionId),
            eq(referencePostRevisions.postId, ref.post.id),
            eq(referencePostRevisions.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      lockedRev = revRows[0] ?? null;
    }

    return {
      postId: ref.post.id,
      platform: ref.post.platform as Platform,
      accountId: ref.account.id,
      accountNickname: ref.account.nickname,
      accountCode: ref.account.platformAccountCode,
      title: ref.post.title,
      url: ref.post.url,
      bodyFetchStatus: ref.post.bodyFetchStatus as BodyFetchStatus,
      lockedRevisionId: lockedRev?.id ?? null,
      lockedRevisionNo: lockedRev?.revisionNo ?? null,
      lockedTitle: lockedRev?.title ?? null,
      lockedBody: lockedRev?.body ?? null,
      lockedContentHash: lockedRev ? lockedRev.contentHash.trim() : null,
    };
  }

  async list(
    ownerUserId: string,
    query: ListTasksQuery,
  ): Promise<{ items: TaskSummary[]; total: number }> {
    const conditions: SQL[] = [eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)];

    if (query.platform) {
      conditions.push(eq(tasks.platform, query.platform));
    }
    if (query.accountId) {
      conditions.push(eq(tasks.accountId, query.accountId));
    }
    if (query.workStatus) {
      conditions.push(eq(tasks.workStatus, query.workStatus));
    }
    if (query.referencePostId) {
      conditions.push(eq(tasks.referencePostId, query.referencePostId));
    }
    if (query.topicGroupId) {
      conditions.push(eq(tasks.topicGroupId, query.topicGroupId));
    }
    if (query.q && query.q.length > 0) {
      const pattern = `%${query.q}%`;
      const searchCond = or(
        ilike(tasks.topicAngle, pattern),
        ilike(tasks.tradeFocus, pattern),
        ilike(tasks.openingHook, pattern),
        ilike(tasks.mainSellingPoint, pattern),
        ilike(taskCopyDrafts.title, pattern),
        ilike(taskCopyDrafts.body, pattern),
        ilike(accounts.nickname, pattern),
        ilike(accounts.platformAccountCode, pattern),
      );
      if (searchCond) {
        conditions.push(searchCond);
      }
    }

    const whereClause = and(...conditions);
    const offset = (query.page - 1) * query.pageSize;

    const [totalRows, rows] = await Promise.all([
      this.db
        .select({ total: count() })
        .from(tasks)
        .innerJoin(
          accounts,
          and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
        )
        .innerJoin(
          taskCopyDrafts,
          and(
            eq(taskCopyDrafts.taskId, tasks.id),
            eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId),
          ),
        )
        .where(whereClause),
      this.db
        .select({
          task: tasks,
          account: {
            id: accounts.id,
            platform: accounts.platform,
            nickname: accounts.nickname,
            platformAccountCode: accounts.platformAccountCode,
          },
          draft: taskCopyDrafts,
        })
        .from(tasks)
        .innerJoin(
          accounts,
          and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
        )
        .innerJoin(
          taskCopyDrafts,
          and(
            eq(taskCopyDrafts.taskId, tasks.id),
            eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId),
          ),
        )
        .where(whereClause)
        .orderBy(desc(tasks.updatedAt), desc(tasks.createdAt))
        .limit(query.pageSize)
        .offset(offset),
    ]);

    const items = rows.map((row) =>
      mapTaskSummary(
        row.task,
        {
          id: row.account.id,
          platform: row.account.platform as Platform,
          nickname: row.account.nickname,
          platformAccountCode: row.account.platformAccountCode,
        },
        row.draft,
      ),
    );

    return {
      items,
      total: Number(totalRows[0]?.total ?? 0),
    };
  }

  async getDetail(ownerUserId: string, taskId: string): Promise<TaskDetail> {
    const joined = await this.db
      .select({
        task: tasks,
        account: {
          id: accounts.id,
          platform: accounts.platform,
          nickname: accounts.nickname,
          platformAccountCode: accounts.platformAccountCode,
        },
        draft: taskCopyDrafts,
      })
      .from(tasks)
      .innerJoin(
        accounts,
        and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
      )
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    const found = joined[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    const [versionRows, reference] = await Promise.all([
      this.db
        .select()
        .from(taskCopyVersions)
        .where(
          and(eq(taskCopyVersions.taskId, found.task.id), eq(taskCopyVersions.ownerUserId, ownerUserId)),
        )
        .orderBy(desc(taskCopyVersions.versionNo)),
      this.loadReferenceSummary(
        ownerUserId,
        found.task.referencePostId,
        found.task.referencePostRevisionId,
      ),
    ]);

    const parsedSnapshot = TaskAccountProfileSnapshotSchema.safeParse(
      found.task.accountProfileSnapshot,
    );

    const accountSummary: ReferencePostAccountSummary = {
      id: found.account.id,
      platform: found.account.platform as Platform,
      nickname: found.account.nickname,
      platformAccountCode: found.account.platformAccountCode,
    };

    return {
      ...mapTaskSummary(found.task, accountSummary, found.draft),
      accountProfileSnapshot: parsedSnapshot.success ? parsedSnapshot.data : null,
      confirmedFacts: toStringArray(found.task.confirmedFacts),
      mustKeepItems: toStringArray(found.task.mustKeepItems),
      selectedComments: toStringArray(found.task.selectedComments),
      sharedSceneVars: found.task.sharedSceneVars ?? {},
      reference,
      draft: mapDraftRow(found.draft),
      versions: versionRows.map(mapVersionRow),
    };
  }

  async create(
    ownerUserId: string,
    deviceId: string,
    input: CreateTaskRequest,
  ): Promise<TaskDetail> {
    const now = new Date();
    const taskId = await this.db.transaction(async (tx) => {
      const accountRows = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, input.accountId), eq(accounts.ownerUserId, ownerUserId)))
        .limit(1);

      const account = accountRows[0];
      if (!account) {
        throw new AppContractError(404, "NOT_FOUND", "Target account not found");
      }

      let resolvedRefPostId: string | null = null;
      let resolvedRefRevId: string | null = null;

      if (input.referencePostId) {
        // Cross-account & cross-platform reuse allowed within same owner_user_id
        const refRows = await tx
          .select()
          .from(referencePosts)
          .where(
            and(
              eq(referencePosts.id, input.referencePostId),
              eq(referencePosts.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);

        const refPost = refRows[0];
        if (!refPost) {
          throw new AppContractError(404, "NOT_FOUND", "Reference post not found");
        }
        resolvedRefPostId = refPost.id;

        if (input.referencePostRevisionId) {
          const revRows = await tx
            .select()
            .from(referencePostRevisions)
            .where(
              and(
                eq(referencePostRevisions.id, input.referencePostRevisionId),
                eq(referencePostRevisions.postId, refPost.id),
                eq(referencePostRevisions.ownerUserId, ownerUserId),
              ),
            )
            .limit(1);
          if (!revRows[0]) {
            throw new AppContractError(
              404,
              "NOT_FOUND",
              "Reference post revision not found for this reference post",
            );
          }
          resolvedRefRevId = revRows[0].id;
        } else {
          resolvedRefRevId = refPost.currentRevisionId ?? null;
        }
      }

      const snapshot = buildAccountProfileSnapshot(account, now);
      const topicGroupId = input.topicGroupId ?? randomUUID();

      const insertedTasks = await tx
        .insert(tasks)
        .values({
          ownerUserId,
          platform: account.platform,
          accountId: account.id,
          referencePostId: resolvedRefPostId,
          referencePostRevisionId: resolvedRefRevId,
          topicGroupId,
          workStatus: "pending_copy",
          accountProfileSnapshot: snapshot as unknown as Record<string, unknown>,
          topicAngle: input.topicAngle ?? null,
          tradeFocus: input.tradeFocus ?? account.tradeRole ?? null,
          openingHook: input.openingHook ?? null,
          mainSellingPoint: input.mainSellingPoint ?? null,
          confirmedFacts: input.confirmedFacts,
          mustKeepItems: input.mustKeepItems,
          selectedComments: input.selectedComments,
          imageMode: input.imageMode,
          sharedSceneVars: input.sharedSceneVars,
          quoteVersion: 1,
          hasPrice: false,
        })
        .returning({ id: tasks.id });

      const createdTask = insertedTasks[0];
      if (!createdTask) {
        throw new Error("Failed to insert task");
      }

      await tx.insert(taskCopyDrafts).values({
        taskId: createdTask.id,
        ownerUserId,
        title: "",
        body: "",
        hashtags: [],
        contentHash: computeCopyContentHash("", "", []),
        revision: 1,
        updatedByDeviceId: deviceId,
        updatedAt: now,
      });

      return createdTask.id;
    });

    return this.getDetail(ownerUserId, taskId);
  }

  async updateBrief(
    ownerUserId: string,
    taskId: string,
    patch: UpdateTaskBriefRequest,
  ): Promise<TaskDetail> {
    const now = new Date();
    await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      const updateValues: Partial<typeof tasks.$inferInsert> = {
        updatedAt: now,
      };

      if (patch.topicAngle !== undefined) updateValues.topicAngle = patch.topicAngle;
      if (patch.tradeFocus !== undefined) updateValues.tradeFocus = patch.tradeFocus;
      if (patch.openingHook !== undefined) updateValues.openingHook = patch.openingHook;
      if (patch.mainSellingPoint !== undefined) {
        updateValues.mainSellingPoint = patch.mainSellingPoint;
      }
      if (patch.confirmedFacts !== undefined) updateValues.confirmedFacts = patch.confirmedFacts;
      if (patch.mustKeepItems !== undefined) updateValues.mustKeepItems = patch.mustKeepItems;
      if (patch.selectedComments !== undefined) {
        updateValues.selectedComments = patch.selectedComments;
      }
      if (patch.imageMode !== undefined) updateValues.imageMode = patch.imageMode;
      if (patch.sharedSceneVars !== undefined) updateValues.sharedSceneVars = patch.sharedSceneVars;

      if (patch.refreshAccountSnapshot) {
        const accountRows = await tx
          .select()
          .from(accounts)
          .where(and(eq(accounts.id, existing.accountId), eq(accounts.ownerUserId, ownerUserId)))
          .limit(1);
        const account = accountRows[0];
        if (account) {
          updateValues.accountProfileSnapshot = buildAccountProfileSnapshot(
            account,
            now,
          ) as unknown as Record<string, unknown>;
        }
      }

      await tx
        .update(tasks)
        .set(updateValues)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId)));
    });

    return this.getDetail(ownerUserId, taskId);
  }

  async saveDraft(
    ownerUserId: string,
    deviceId: string,
    taskId: string,
    input: SaveTaskDraftRequest,
  ): Promise<{ taskWorkStatus: TaskWorkStatus; draft: TaskCopyDraft }> {
    const now = new Date();
    const cleanedHashtags = input.hashtags.map((t) => t.trim()).filter(Boolean);
    const incomingHash = computeCopyContentHash(input.title, input.body, cleanedHashtags);

    const txResult = await this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      const taskRow = taskRows[0];
      if (!taskRow) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      const draftRows = await tx
        .select()
        .from(taskCopyDrafts)
        .where(
          and(eq(taskCopyDrafts.taskId, taskId), eq(taskCopyDrafts.ownerUserId, ownerUserId)),
        )
        .for("update")
        .limit(1);

      const currentDraft = draftRows[0];
      if (!currentDraft) {
        throw new AppContractError(404, "NOT_FOUND", "Task draft not found");
      }

      if (input.expectedRevision > currentDraft.revision) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `expectedRevision (${input.expectedRevision}) exceeds current server revision (${currentDraft.revision})`,
        );
      }

      if (input.expectedRevision < currentDraft.revision) {
        // Persist the rejected client draft as an immutable conflict_backup version BEFORE returning 409!
        const maxRows = await tx
          .select({
            maxVer: sql<number>`COALESCE(MAX(${taskCopyVersions.versionNo}), 0)`,
          })
          .from(taskCopyVersions)
          .where(
            and(
              eq(taskCopyVersions.taskId, taskId),
              eq(taskCopyVersions.ownerUserId, ownerUserId),
            ),
          );
        const nextVersionNo = Number(maxRows[0]?.maxVer ?? 0) + 1;

        const insertedBackup = await tx
          .insert(taskCopyVersions)
          .values({
            taskId,
            ownerUserId,
            versionNo: nextVersionNo,
            versionKind: "conflict_backup",
            isCurrent: false,
            title: input.title,
            body: input.body,
            hashtags: cleanedHashtags,
            contentHash: incomingHash,
            doubaoPromptRendered: currentDraft.doubaoPromptRendered,
            templateVersionId: currentDraft.templateVersionId,
            createdByDeviceId: deviceId,
          })
          .returning({ id: taskCopyVersions.id });

        const backup = insertedBackup[0];
        if (!backup) {
          throw new Error("Failed to persist conflict backup version");
        }

        // Return normally so the transaction COMMITS the conflict_backup row
        return {
          conflict: true as const,
          conflictPayload: {
            code: "DRAFT_REVISION_CONFLICT" as const,
            message:
              "Draft was modified by another session or device; your unsaved copy was preserved as a conflict backup version",
            taskId,
            clientRevision: input.expectedRevision,
            serverRevision: currentDraft.revision,
            serverDraft: {
              title: currentDraft.title,
              body: currentDraft.body,
              hashtags: Array.isArray(currentDraft.hashtags) ? currentDraft.hashtags : [],
              contentHash: currentDraft.contentHash.trim(),
              updatedAt: currentDraft.updatedAt.toISOString(),
              updatedByDeviceId: currentDraft.updatedByDeviceId,
            },
            conflictBackupVersionId: backup.id,
          },
        };
      }

      const nextRevision = currentDraft.revision + 1;
      const updatedDrafts = await tx
        .update(taskCopyDrafts)
        .set({
          title: input.title,
          body: input.body,
          hashtags: cleanedHashtags,
          contentHash: incomingHash,
          revision: nextRevision,
          updatedByDeviceId: deviceId,
          updatedAt: now,
        })
        .where(
          and(eq(taskCopyDrafts.taskId, taskId), eq(taskCopyDrafts.ownerUserId, ownerUserId)),
        )
        .returning();

      const updatedDraft = updatedDrafts[0];
      if (!updatedDraft) {
        throw new Error("Failed to update task copy draft");
      }

      let nextWorkStatus = taskRow.workStatus as TaskWorkStatus;
      if (
        nextWorkStatus === "pending_copy" &&
        (input.title.trim().length > 0 || input.body.trim().length > 0)
      ) {
        nextWorkStatus = "editing";
      }

      await tx
        .update(tasks)
        .set({
          workStatus: nextWorkStatus,
          updatedAt: now,
        })
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId)));

      return {
        conflict: false as const,
        taskWorkStatus: nextWorkStatus,
        draft: mapDraftRow(updatedDraft),
      };
    });

    if (txResult.conflict) {
      throw createDraftRevisionConflictError(txResult.conflictPayload);
    }

    return {
      taskWorkStatus: txResult.taskWorkStatus,
      draft: txResult.draft,
    };
  }

  async createCopyVersion(
    ownerUserId: string,
    deviceId: string,
    taskId: string,
    input: CreateTaskCopyVersionRequest,
  ): Promise<{ version: TaskCopyVersion; versions: TaskCopyVersion[] }> {
    const now = new Date();
    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      if (!taskRows[0]) {
        throw new AppContractError(404, "NOT_FOUND", "Task not found");
      }

      const draftRows = await tx
        .select()
        .from(taskCopyDrafts)
        .where(
          and(eq(taskCopyDrafts.taskId, taskId), eq(taskCopyDrafts.ownerUserId, ownerUserId)),
        )
        .limit(1);

      const draft = draftRows[0];
      if (!draft) {
        throw new AppContractError(404, "NOT_FOUND", "Task draft not found");
      }

      // Supersede previous current version before inserting new is_current=true row (unique partial index)
      await tx
        .update(taskCopyVersions)
        .set({
          isCurrent: false,
          supersededAt: now,
        })
        .where(
          and(
            eq(taskCopyVersions.taskId, taskId),
            eq(taskCopyVersions.ownerUserId, ownerUserId),
            eq(taskCopyVersions.isCurrent, true),
          ),
        );

      const maxRows = await tx
        .select({
          maxVer: sql<number>`COALESCE(MAX(${taskCopyVersions.versionNo}), 0)`,
        })
        .from(taskCopyVersions)
        .where(
          and(eq(taskCopyVersions.taskId, taskId), eq(taskCopyVersions.ownerUserId, ownerUserId)),
        );
      const nextVersionNo = Number(maxRows[0]?.maxVer ?? 0) + 1;

      const inserted = await tx
        .insert(taskCopyVersions)
        .values({
          taskId,
          ownerUserId,
          versionNo: nextVersionNo,
          versionKind: input.versionKind,
          isCurrent: true,
          title: draft.title,
          body: draft.body,
          hashtags: Array.isArray(draft.hashtags) ? draft.hashtags : [],
          contentHash: draft.contentHash.trim(),
          doubaoPromptRendered: draft.doubaoPromptRendered,
          templateVersionId: draft.templateVersionId,
          createdByDeviceId: deviceId,
        })
        .returning();

      const created = inserted[0];
      if (!created) {
        throw new Error("Failed to insert task copy version");
      }

      const allVersions = await tx
        .select()
        .from(taskCopyVersions)
        .where(
          and(eq(taskCopyVersions.taskId, taskId), eq(taskCopyVersions.ownerUserId, ownerUserId)),
        )
        .orderBy(desc(taskCopyVersions.versionNo));

      return {
        version: mapVersionRow(created),
        versions: allVersions.map(mapVersionRow),
      };
    });
  }

  async cloneToAccount(
    ownerUserId: string,
    deviceId: string,
    sourceTaskId: string,
    input: CloneTaskToAccountRequest,
  ): Promise<TaskDetail> {
    const now = new Date();
    const newTaskId = await this.db.transaction(async (tx) => {
      const sourceRows = await tx
        .select()
        .from(tasks)
        .where(
          and(
            eq(tasks.id, sourceTaskId),
            eq(tasks.ownerUserId, ownerUserId),
            isNull(tasks.deletedAt),
          ),
        )
        .limit(1);

      const sourceTask = sourceRows[0];
      if (!sourceTask) {
        throw new AppContractError(404, "NOT_FOUND", "Source task not found");
      }

      const targetAccRows = await tx
        .select()
        .from(accounts)
        .where(and(eq(accounts.id, input.targetAccountId), eq(accounts.ownerUserId, ownerUserId)))
        .limit(1);

      const targetAccount = targetAccRows[0];
      if (!targetAccount) {
        throw new AppContractError(404, "NOT_FOUND", "Target account not found");
      }

      const topicGroupId = sourceTask.topicGroupId ?? randomUUID();
      if (!sourceTask.topicGroupId) {
        await tx
          .update(tasks)
          .set({ topicGroupId, updatedAt: now })
          .where(and(eq(tasks.id, sourceTask.id), eq(tasks.ownerUserId, ownerUserId)));
      }

      const snapshot = buildAccountProfileSnapshot(targetAccount, now);

      const inserted = await tx
        .insert(tasks)
        .values({
          ownerUserId,
          platform: targetAccount.platform,
          accountId: targetAccount.id,
          referencePostId: sourceTask.referencePostId,
          referencePostRevisionId: sourceTask.referencePostRevisionId,
          topicGroupId,
          workStatus: "pending_copy",
          accountProfileSnapshot: snapshot as unknown as Record<string, unknown>,
          topicAngle: input.topicAngle !== undefined ? input.topicAngle : sourceTask.topicAngle,
          tradeFocus:
            input.tradeFocus !== undefined
              ? input.tradeFocus
              : (targetAccount.tradeRole ?? sourceTask.tradeFocus),
          openingHook: input.openingHook !== undefined ? input.openingHook : sourceTask.openingHook,
          mainSellingPoint:
            input.mainSellingPoint !== undefined
              ? input.mainSellingPoint
              : sourceTask.mainSellingPoint,
          confirmedFacts: sourceTask.confirmedFacts,
          mustKeepItems: sourceTask.mustKeepItems,
          selectedComments: sourceTask.selectedComments,
          imageMode: sourceTask.imageMode,
          sharedSceneVars: sourceTask.sharedSceneVars,
          quoteVersion: 1,
          hasPrice: false,
        })
        .returning({ id: tasks.id });

      const created = inserted[0];
      if (!created) {
        throw new Error("Failed to clone task");
      }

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

      return created.id;
    });

    return this.getDetail(ownerUserId, newTaskId);
  }

  async softDelete(ownerUserId: string, taskId: string): Promise<{ taskId: string; deletedAt: string }> {
    const now = new Date();
    const updated = await this.db
      .update(tasks)
      .set({
        deletedAt: now,
        updatedAt: now,
      })
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .returning({ id: tasks.id, deletedAt: tasks.deletedAt });

    const row = updated[0];
    if (!row || !row.deletedAt) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    return {
      taskId: row.id,
      deletedAt: row.deletedAt.toISOString(),
    };
  }
}
