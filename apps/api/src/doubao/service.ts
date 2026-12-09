import { randomBytes } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  referencePostRevisions,
  referencePosts,
  taskCopyDrafts,
  taskCopyVersions,
  tasks,
  templateAccountBindings,
  templateVersions,
  templates,
} from "@work-image/db";
import {
  type BatchAmbiguousDoubaoBlock,
  type BatchImportDoubaoItemResult,
  type BatchImportDoubaoRequest,
  type BatchMatchedDoubaoItem,
  type BatchMissingDoubaoTask,
  type BatchParseDoubaoRequest,
  type BatchPrepareDoubaoItem,
  type BatchPrepareDoubaoRequest,
  type CopyVersionKind,
  DEFAULT_WRITING_TEMPLATE_BODY,
  type DraftRevisionConflictError,
  type ImportDoubaoCopyRequest,
  type Platform,
  type PrepareDoubaoPromptRequest,
  TaskAccountProfileSnapshotSchema,
  type TaskCopyDraft,
  type TaskCopyVersion,
  type TaskWorkStatus,
} from "@work-image/shared";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { AppContractError, createDraftRevisionConflictError } from "../errors.js";
import { computeCopyContentHash } from "../tasks/service.js";
import { parseBatchDoubaoOutput, renderTemplateBody } from "./parser.js";

type DraftRow = typeof taskCopyDrafts.$inferSelect;
type VersionRow = typeof taskCopyVersions.$inferSelect;

function generateBatchToken(taskId: string): string {
  const prefix = taskId.replace(/-/g, "").slice(0, 6).toUpperCase();
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `WI-${prefix}-${suffix}`;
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

export class DoubaoHandoffService {
  constructor(private readonly db: AppDatabase) {}

  private async resolveWritingTemplateForAccount(
    ownerUserId: string,
    accountId: string,
    accountDefaultTemplateId: string | null,
    requestedTemplateId: string | null | undefined,
    requestedTemplateVersionId: string | null | undefined,
  ): Promise<{ templateVersionId: string | null; contentBody: string }> {
    const checkBinding = async (templateId: string, isGlobal: boolean): Promise<void> => {
      if (isGlobal) return;
      const bindingRows = await this.db
        .select({ accountId: templateAccountBindings.accountId })
        .from(templateAccountBindings)
        .where(
          and(
            eq(templateAccountBindings.ownerUserId, ownerUserId),
            eq(templateAccountBindings.templateId, templateId),
            eq(templateAccountBindings.accountId, accountId),
          ),
        )
        .limit(1);
      if (!bindingRows[0]) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Selected template is not applicable to this target account",
        );
      }
    };

    if (requestedTemplateVersionId) {
      const rows = await this.db
        .select({
          version: templateVersions,
          template: templates,
        })
        .from(templateVersions)
        .innerJoin(
          templates,
          and(
            eq(templates.id, templateVersions.templateId),
            eq(templates.ownerUserId, templateVersions.ownerUserId),
          ),
        )
        .where(
          and(
            eq(templateVersions.id, requestedTemplateVersionId),
            eq(templateVersions.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);

      const found = rows[0];
      if (!found) {
        throw new AppContractError(404, "NOT_FOUND", "Template version not found");
      }
      if (found.template.kind !== "writing") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Only writing templates can be used to prepare Doubao copy prompts",
        );
      }
      if (found.version.dependencyStatus !== "ready") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Selected template version has missing dependencies",
        );
      }
      await checkBinding(found.template.id, found.template.isGlobal);
      return { templateVersionId: found.version.id, contentBody: found.version.contentBody };
    }

    const effectiveTemplateId = requestedTemplateId ?? accountDefaultTemplateId;
    if (effectiveTemplateId) {
      const tplRows = await this.db
        .select()
        .from(templates)
        .where(and(eq(templates.id, effectiveTemplateId), eq(templates.ownerUserId, ownerUserId)))
        .limit(1);
      const tpl = tplRows[0];
      if (!tpl) {
        if (requestedTemplateId) {
          throw new AppContractError(404, "NOT_FOUND", "Template not found");
        }
        return { templateVersionId: null, contentBody: DEFAULT_WRITING_TEMPLATE_BODY };
      }

      if (tpl.kind !== "writing") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Only writing templates can be used to prepare Doubao copy prompts",
        );
      }

      await checkBinding(tpl.id, tpl.isGlobal);

      const verRows = await this.db
        .select()
        .from(templateVersions)
        .where(
          and(
            eq(templateVersions.templateId, tpl.id),
            eq(templateVersions.ownerUserId, ownerUserId),
          ),
        )
        .orderBy(desc(templateVersions.versionNo))
        .limit(1);

      const latest = verRows[0];
      if (!latest) {
        throw new AppContractError(500, "INTERNAL_ERROR", "Template has no versions");
      }
      if (latest.dependencyStatus !== "ready") {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          "Selected template latest version has missing dependencies",
        );
      }

      return { templateVersionId: latest.id, contentBody: latest.contentBody };
    }

    return { templateVersionId: null, contentBody: DEFAULT_WRITING_TEMPLATE_BODY };
  }

  private async buildVariablesForTask(
    ownerUserId: string,
    taskId: string,
    extraVars: Record<string, string>,
  ): Promise<{
    task: typeof tasks.$inferSelect;
    account: typeof accounts.$inferSelect;
    variables: Record<string, string>;
  }> {
    const joined = await this.db
      .select({
        task: tasks,
        account: accounts,
      })
      .from(tasks)
      .innerJoin(
        accounts,
        and(eq(accounts.id, tasks.accountId), eq(accounts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    const found = joined[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    let refTitle = "（无关联参考作品）";
    let refBody = "（无关联参考正文）";
    if (found.task.referencePostId) {
      const refRows = await this.db
        .select()
        .from(referencePosts)
        .where(
          and(
            eq(referencePosts.id, found.task.referencePostId),
            eq(referencePosts.ownerUserId, ownerUserId),
          ),
        )
        .limit(1);
      const refPost = refRows[0];
      if (refPost) {
        refTitle = refPost.title || refTitle;
        refBody = refPost.body || refBody;

        if (found.task.referencePostRevisionId) {
          const revRows = await this.db
            .select()
            .from(referencePostRevisions)
            .where(
              and(
                eq(referencePostRevisions.id, found.task.referencePostRevisionId),
                eq(referencePostRevisions.postId, refPost.id),
                eq(referencePostRevisions.ownerUserId, ownerUserId),
              ),
            )
            .limit(1);
          if (revRows[0]) {
            refTitle = revRows[0].title;
            refBody = revRows[0].body;
          }
        }
      }
    }

    const parsedSnap = TaskAccountProfileSnapshotSchema.safeParse(
      found.task.accountProfileSnapshot,
    );
    const snap = parsedSnap.success ? parsedSnap.data : null;

    const city = snap?.city ?? found.account.city ?? "本地";
    const tradeRole = snap?.tradeRole ?? found.account.tradeRole ?? "装修师傅";
    const publicTitle = snap?.publicTitle ?? found.account.publicTitle ?? found.account.nickname;
    const serviceArea = snap?.serviceArea ?? found.account.serviceArea ?? city;
    const defaultTone = snap?.defaultTone ?? found.account.defaultTone ?? "真诚、口语化、讲清现场做法";
    const teamAdvantages =
      (snap?.teamAdvantages ?? found.account.teamAdvantages ?? []).join("；") || "自有工人、透明施工";
    const confirmedFacts =
      toStringArray(found.task.confirmedFacts)
        .map((item, idx) => `${idx + 1}. ${item}`)
        .join("\n") || "（暂无额外事实，请勿编造数字或经历）";
    const mustKeepItems =
      toStringArray(found.task.mustKeepItems)
        .map((item, idx) => `${idx + 1}. ${item}`)
        .join("\n") || "（无指定必留项）";
    const selectedComments =
      toStringArray(found.task.selectedComments)
        .map((item, idx) => `${idx + 1}. ${item}`)
        .join("\n") || "（无指定评论）";

    const variables: Record<string, string> = {
      platform: found.task.platform,
      platform_label: found.task.platform === "xhs" ? "小红书" : "抖音",
      account_nickname: snap?.nickname ?? found.account.nickname,
      account_code: snap?.platformAccountCode ?? found.account.platformAccountCode,
      city,
      trade_role: tradeRole,
      public_title: publicTitle,
      service_area: serviceArea,
      default_tone: defaultTone,
      team_advantages: teamAdvantages,
      topic_angle: found.task.topicAngle ?? "（按参考作品与账号工种切入）",
      trade_focus: found.task.tradeFocus ?? tradeRole,
      opening_hook: found.task.openingHook ?? "（从业主常见痛点切入）",
      main_selling_point: found.task.mainSellingPoint ?? "（讲清施工做法与验收要点）",
      confirmed_facts: confirmedFacts,
      must_keep_items: mustKeepItems,
      selected_comments: selectedComments,
      reference_title: refTitle,
      reference_body: refBody,
      ...extraVars,
    };

    return {
      task: found.task,
      account: found.account,
      variables,
    };
  }

  async prepareSingle(
    ownerUserId: string,
    deviceId: string,
    taskId: string,
    input: PrepareDoubaoPromptRequest,
  ): Promise<{
    taskId: string;
    batchToken: string;
    templateVersionId: string | null;
    renderedPrompt: string;
    unresolvedVariables: string[];
    draft: TaskCopyDraft;
  }> {
    const { task, account, variables } = await this.buildVariablesForTask(
      ownerUserId,
      taskId,
      input.extraVars,
    );

    const resolvedTpl = await this.resolveWritingTemplateForAccount(
      ownerUserId,
      account.id,
      account.defaultWritingTemplateId,
      input.templateId,
      input.templateVersionId,
    );

    const batchToken = generateBatchToken(task.id);
    const { rendered, unresolvedVariables } = renderTemplateBody(
      resolvedTpl.contentBody,
      variables,
    );

    const renderedPrompt = [
      `[TASK_TOKEN: ${batchToken}]`,
      `（请在输出最开头原样保留上一行标识 [TASK_TOKEN: ${batchToken}]，不要修改或删除）`,
      "",
      rendered,
    ].join("\n");

    const now = new Date();
    const updatedDrafts = await this.db
      .update(taskCopyDrafts)
      .set({
        doubaoPromptRendered: renderedPrompt,
        templateVersionId: resolvedTpl.templateVersionId,
        batchToken,
        updatedByDeviceId: deviceId,
        updatedAt: now,
      })
      .where(and(eq(taskCopyDrafts.taskId, task.id), eq(taskCopyDrafts.ownerUserId, ownerUserId)))
      .returning();

    const draft = updatedDrafts[0];
    if (!draft) {
      throw new AppContractError(404, "NOT_FOUND", "Task draft not found");
    }

    return {
      taskId: task.id,
      batchToken,
      templateVersionId: resolvedTpl.templateVersionId,
      renderedPrompt,
      unresolvedVariables,
      draft: mapDraftRow(draft),
    };
  }

  async prepareBatch(
    ownerUserId: string,
    deviceId: string,
    input: BatchPrepareDoubaoRequest,
  ): Promise<{ combinedPrompt: string; items: BatchPrepareDoubaoItem[] }> {
    const uniqueTaskIds = Array.from(new Set(input.taskIds));
    const items: BatchPrepareDoubaoItem[] = [];

    for (const taskId of uniqueTaskIds) {
      const { task, account, variables } = await this.buildVariablesForTask(
        ownerUserId,
        taskId,
        {},
      );
      const resolvedTpl = await this.resolveWritingTemplateForAccount(
        ownerUserId,
        account.id,
        account.defaultWritingTemplateId,
        input.templateId,
        input.templateVersionId,
      );

      const batchToken = generateBatchToken(task.id);
      const { rendered, unresolvedVariables } = renderTemplateBody(
        resolvedTpl.contentBody,
        variables,
      );
      const renderedPrompt = [
        `[TASK_TOKEN: ${batchToken}]`,
        `目标账号：${account.nickname}（${account.platform === "xhs" ? "小红书" : "抖音"}号：${account.platformAccountCode}）`,
        rendered,
      ].join("\n");

      await this.db
        .update(taskCopyDrafts)
        .set({
          doubaoPromptRendered: renderedPrompt,
          templateVersionId: resolvedTpl.templateVersionId,
          batchToken,
          updatedByDeviceId: deviceId,
          updatedAt: new Date(),
        })
        .where(
          and(eq(taskCopyDrafts.taskId, task.id), eq(taskCopyDrafts.ownerUserId, ownerUserId)),
        );

      items.push({
        taskId: task.id,
        accountNickname: account.nickname,
        platformAccountCode: account.platformAccountCode,
        platform: account.platform as Platform,
        batchToken,
        templateVersionId: resolvedTpl.templateVersionId,
        renderedPrompt,
        unresolvedVariables,
      });
    }

    const header = [
      `以下共有 ${items.length} 篇独立账号的写稿任务，请逐篇分别写作。`,
      "【重要格式要求】每篇开头必须原样保留对应的 [TASK_TOKEN: xxx] 标识行，并使用「标题：」「正文：」「话题：」分段输出，篇与篇之间空一行。",
      "",
    ].join("\n");

    const combinedPrompt =
      header + items.map((item, idx) => `=== 第 ${idx + 1} 篇 ===\n${item.renderedPrompt}`).join("\n\n");

    return { combinedPrompt, items };
  }

  async importSingleCopy(
    ownerUserId: string,
    deviceId: string,
    taskId: string,
    input: ImportDoubaoCopyRequest,
  ): Promise<{
    taskWorkStatus: TaskWorkStatus;
    draft: TaskCopyDraft;
    version: TaskCopyVersion;
  }> {
    const outcome = await this.importSingleCopyInternal(ownerUserId, deviceId, taskId, input);
    if (outcome.status === "not_found") {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }
    if (outcome.status === "conflict") {
      throw createDraftRevisionConflictError(outcome.conflictPayload);
    }
    return {
      taskWorkStatus: outcome.taskWorkStatus,
      draft: outcome.draft,
      version: outcome.version,
    };
  }

  private async importSingleCopyInternal(
    ownerUserId: string,
    deviceId: string,
    taskId: string,
    input: ImportDoubaoCopyRequest,
  ): Promise<
    | {
        status: "imported";
        taskWorkStatus: TaskWorkStatus;
        draft: TaskCopyDraft;
        version: TaskCopyVersion;
      }
    | {
        status: "conflict";
        conflictPayload: Omit<DraftRevisionConflictError, "requestId">;
      }
    | { status: "not_found" }
  > {
    const now = new Date();
    const cleanedHashtags = input.hashtags.map((t) => t.trim()).filter(Boolean);
    const contentHash = computeCopyContentHash(input.title, input.body, cleanedHashtags);

    return this.db.transaction(async (tx) => {
      const taskRows = await tx
        .select()
        .from(tasks)
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
        .for("update")
        .limit(1);

      const taskRow = taskRows[0];
      if (!taskRow) {
        return { status: "not_found" as const };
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
        return { status: "not_found" as const };
      }

      if (input.expectedRevision > currentDraft.revision) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `expectedRevision (${input.expectedRevision}) exceeds current server revision (${currentDraft.revision})`,
        );
      }

      const maxRows = await tx
        .select({
          maxVer: sql<number>`COALESCE(MAX(${taskCopyVersions.versionNo}), 0)`,
        })
        .from(taskCopyVersions)
        .where(
          and(eq(taskCopyVersions.taskId, taskId), eq(taskCopyVersions.ownerUserId, ownerUserId)),
        );
      const nextVersionNo = Number(maxRows[0]?.maxVer ?? 0) + 1;

      if (input.expectedRevision < currentDraft.revision) {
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
            contentHash,
            doubaoPromptRendered: currentDraft.doubaoPromptRendered,
            templateVersionId: currentDraft.templateVersionId,
            createdByDeviceId: deviceId,
          })
          .returning({ id: taskCopyVersions.id });

        const backup = insertedBackup[0];
        if (!backup) {
          throw new Error("Failed to persist conflict backup during Doubao import");
        }

        return {
          status: "conflict" as const,
          conflictPayload: {
            code: "DRAFT_REVISION_CONFLICT" as const,
            message:
              "Draft was modified before Doubao import; imported text was preserved as conflict_backup",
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

      // Supersede previous is_current=true version
      await tx
        .update(taskCopyVersions)
        .set({ isCurrent: false, supersededAt: now })
        .where(
          and(
            eq(taskCopyVersions.taskId, taskId),
            eq(taskCopyVersions.ownerUserId, ownerUserId),
            eq(taskCopyVersions.isCurrent, true),
          ),
        );

      const updatedDrafts = await tx
        .update(taskCopyDrafts)
        .set({
          title: input.title,
          body: input.body,
          hashtags: cleanedHashtags,
          contentHash,
          revision: currentDraft.revision + 1,
          updatedByDeviceId: deviceId,
          updatedAt: now,
        })
        .where(and(eq(taskCopyDrafts.taskId, taskId), eq(taskCopyDrafts.ownerUserId, ownerUserId)))
        .returning();

      const updatedDraft = updatedDrafts[0];
      if (!updatedDraft) {
        throw new Error("Failed to update draft during Doubao import");
      }

      const insertedVersions = await tx
        .insert(taskCopyVersions)
        .values({
          taskId,
          ownerUserId,
          versionNo: nextVersionNo,
          versionKind: "doubao_import",
          isCurrent: true,
          title: input.title,
          body: input.body,
          hashtags: cleanedHashtags,
          contentHash,
          doubaoPromptRendered: currentDraft.doubaoPromptRendered,
          templateVersionId: currentDraft.templateVersionId,
          createdByDeviceId: deviceId,
        })
        .returning();

      const createdVersion = insertedVersions[0];
      if (!createdVersion) {
        throw new Error("Failed to create doubao_import version");
      }

      const nextWorkStatus: TaskWorkStatus =
        taskRow.workStatus === "pending_copy"
          ? "editing"
          : (taskRow.workStatus as TaskWorkStatus);

      await tx
        .update(tasks)
        .set({ workStatus: nextWorkStatus, updatedAt: now })
        .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId)));

      return {
        status: "imported" as const,
        taskWorkStatus: nextWorkStatus,
        draft: mapDraftRow(updatedDraft),
        version: mapVersionRow(createdVersion),
      };
    });
  }

  async parseBatchOutput(
    ownerUserId: string,
    input: BatchParseDoubaoRequest,
  ): Promise<{
    matched: BatchMatchedDoubaoItem[];
    missingTasks: BatchMissingDoubaoTask[];
    ambiguousBlocks: BatchAmbiguousDoubaoBlock[];
  }> {
    const uniqueTaskIds = Array.from(new Set(input.taskIds));
    const rows = await this.db
      .select({
        task: tasks,
        account: {
          nickname: accounts.nickname,
          platformAccountCode: accounts.platformAccountCode,
          platform: accounts.platform,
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
      .where(
        and(
          eq(tasks.ownerUserId, ownerUserId),
          isNull(tasks.deletedAt),
          inArray(tasks.id, uniqueTaskIds),
        ),
      );

    if (rows.length !== uniqueTaskIds.length) {
      throw new AppContractError(404, "NOT_FOUND", "One or more tasks not found");
    }

    const tokenToTask = new Map<string, (typeof rows)[number]>();
    for (const row of rows) {
      if (row.draft.batchToken) {
        tokenToTask.set(row.draft.batchToken, row);
      }
    }

    const blocks = parseBatchDoubaoOutput(input.rawOutput);
    const tokenCounts = new Map<string, number>();
    for (const block of blocks) {
      if (block.rawToken) {
        tokenCounts.set(block.rawToken, (tokenCounts.get(block.rawToken) ?? 0) + 1);
      }
    }

    const matched: BatchMatchedDoubaoItem[] = [];
    const matchedTaskIds = new Set<string>();
    const ambiguousBlocks: BatchAmbiguousDoubaoBlock[] = [];

    for (const block of blocks) {
      if (!block.rawToken) {
        ambiguousBlocks.push({ block, reason: "missing_token" });
        continue;
      }

      const target = tokenToTask.get(block.rawToken);
      if (!target) {
        ambiguousBlocks.push({ block, reason: "unknown_token" });
        continue;
      }

      if ((tokenCounts.get(block.rawToken) ?? 0) > 1) {
        ambiguousBlocks.push({ block, reason: "duplicate_token" });
        continue;
      }

      matchedTaskIds.add(target.task.id);
      matched.push({
        taskId: target.task.id,
        accountNickname: target.account.nickname,
        platformAccountCode: target.account.platformAccountCode,
        platform: target.account.platform as Platform,
        expectedRevision: target.draft.revision,
        batchToken: block.rawToken,
        title: block.title,
        body: block.body,
        hashtags: block.hashtags,
        blockIndex: block.index,
        alreadyPopulated: target.draft.body.trim().length > 0,
      });
    }

    const missingTasks: BatchMissingDoubaoTask[] = rows
      .filter((row) => !matchedTaskIds.has(row.task.id))
      .map((row) => ({
        taskId: row.task.id,
        accountNickname: row.account.nickname,
        platformAccountCode: row.account.platformAccountCode,
        platform: row.account.platform as Platform,
        expectedRevision: row.draft.revision,
        batchToken: row.draft.batchToken,
        currentDraftTitle: row.draft.title,
        alreadyPopulated: row.draft.body.trim().length > 0,
      }));

    return { matched, missingTasks, ambiguousBlocks };
  }

  async commitBatchImport(
    ownerUserId: string,
    deviceId: string,
    requestId: string,
    input: BatchImportDoubaoRequest,
  ): Promise<BatchImportDoubaoItemResult[]> {
    // Prevent accidental double-mapping of two blocks to the same target taskId
    const seenTaskIds = new Set<string>();
    for (const item of input.items) {
      if (seenTaskIds.has(item.taskId)) {
        throw new AppContractError(
          400,
          "VALIDATION_ERROR",
          `批量回填存在重复目标任务 ${item.taskId}，请先人工核对配对后再提交`,
        );
      }
      seenTaskIds.add(item.taskId);
    }

    const results: BatchImportDoubaoItemResult[] = [];
    for (const item of input.items) {
      if (input.skipAlreadyPopulated) {
        const existingDraftRows = await this.db
          .select({ body: taskCopyDrafts.body })
          .from(taskCopyDrafts)
          .where(
            and(
              eq(taskCopyDrafts.taskId, item.taskId),
              eq(taskCopyDrafts.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);
        if (existingDraftRows[0] && existingDraftRows[0].body.trim().length > 0) {
          results.push({
            taskId: item.taskId,
            status: "skipped_already_populated",
          });
          continue;
        }
      }

      const outcome = await this.importSingleCopyInternal(ownerUserId, deviceId, item.taskId, {
        expectedRevision: item.expectedRevision,
        title: item.title,
        body: item.body,
        hashtags: item.hashtags,
      });

      if (outcome.status === "imported") {
        results.push({
          taskId: item.taskId,
          status: "imported",
          taskWorkStatus: outcome.taskWorkStatus,
          draft: outcome.draft,
          version: outcome.version,
        });
      } else if (outcome.status === "conflict") {
        results.push({
          taskId: item.taskId,
          status: "conflict",
          conflict: {
            ...outcome.conflictPayload,
            requestId,
          },
        });
      } else {
        results.push({
          taskId: item.taskId,
          status: "not_found",
        });
      }
    }
    return results;
  }
}
