import { randomBytes } from "node:crypto";
import {
  type AppDatabase,
  accounts,
  buttonBindings,
  referencePostRevisions,
  referencePosts,
  taskCopyDrafts,
  tasks,
  templateAccountBindings,
  templateVersions,
  templates,
  toolConnections,
} from "@work-image/db";
import {
  type AppendSkillVersionRequest,
  type ButtonBindingItem,
  type ButtonBindingStatus,
  type ButtonBindingTargetType,
  type ButtonKey,
  ButtonKeySchema,
  type ImportSkillRequest,
  type RunTaskSkillRequest,
  type SkillDependencyDef,
  SkillDependencyDefSchema,
  type SkillDetail,
  type SkillDryRunRequest,
  type SkillMissingDependency,
  type SkillOutputType,
  SkillOutputTypeSchema,
  type SkillStepDef,
  SkillStepDefSchema,
  type SkillSummary,
  type SkillValidationReport,
  type SkillVariableDef,
  SkillVariableDefSchema,
  type SkillVersionItem,
  TaskAccountProfileSnapshotSchema,
  type TaskCopyDraft,
  type TemplateDependencyStatus,
  type UpsertSkillButtonBindingRequest,
  executeSkillTemplate,
  validateSkillDependencies,
} from "@work-image/shared";
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

function toStringRecord(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function generateSkillBatchToken(taskId: string): string {
  const shortTask = taskId.replace(/-/g, "").slice(0, 6).toUpperCase();
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `WI-${shortTask}-${suffix}`;
}

function mapDraftRow(row: typeof taskCopyDrafts.$inferSelect): TaskCopyDraft {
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

interface StoredSkillMetadata {
  applicableButton: ButtonKey;
  outputType: SkillOutputType;
  description: string;
  variables: SkillVariableDef[];
  steps: SkillStepDef[];
  dependencies: SkillDependencyDef[];
  missingDependencies: SkillMissingDependency[];
}

function parseStoredSkillVersion(row: typeof templateVersions.$inferSelect): StoredSkillMetadata {
  const inputRaw = row.inputSchema ?? {};
  const stepsRaw = row.stepsSpec ?? {};

  const parsedVars = z.array(SkillVariableDefSchema).safeParse(inputRaw.variables);
  const parsedSteps = z.array(SkillStepDefSchema).safeParse(stepsRaw.steps);
  const parsedDeps = z.array(SkillDependencyDefSchema).safeParse(stepsRaw.dependencies);
  const parsedButton = ButtonKeySchema.safeParse(stepsRaw.applicableButton);
  const parsedOutput = SkillOutputTypeSchema.safeParse(stepsRaw.outputType);
  const parsedMissing = z
    .array(
      z.object({
        code: z.enum(["UNSUPPORTED_STEP", "UNSUPPORTED_DEPENDENCY", "MISSING_TOOL_CONNECTION"]),
        name: z.string(),
        message: z.string(),
      }),
    )
    .safeParse(stepsRaw.missingDependencies);

  return {
    applicableButton: parsedButton.success ? parsedButton.data : "prepare_doubao",
    outputType: parsedOutput.success ? parsedOutput.data : "doubao_prompt",
    description: typeof stepsRaw.description === "string" ? stepsRaw.description : "",
    variables: parsedVars.success ? parsedVars.data : [],
    steps:
      parsedSteps.success && parsedSteps.data.length > 0
        ? parsedSteps.data
        : [
            { id: "fill", kind: "fill_fields", label: "读取任务字段" },
            { id: "render", kind: "render_prompt", label: "拼接输出指令" },
          ],
    dependencies: parsedDeps.success ? parsedDeps.data : [],
    missingDependencies: parsedMissing.success ? parsedMissing.data : [],
  };
}

function mapSkillVersion(row: typeof templateVersions.$inferSelect): SkillVersionItem {
  const meta = parseStoredSkillVersion(row);
  return {
    id: row.id,
    templateId: row.templateId,
    versionNo: row.versionNo,
    applicableButton: meta.applicableButton,
    outputType: meta.outputType,
    description: meta.description,
    contentBody: row.contentBody,
    variables: meta.variables,
    steps: meta.steps,
    dependencies: meta.dependencies,
    dependencyStatus: row.dependencyStatus as TemplateDependencyStatus,
    missingDependencies: meta.missingDependencies,
    createdAt: row.createdAt.toISOString(),
  };
}

export class SkillsService {
  constructor(
    private readonly db: AppDatabase,
    private readonly nowFn: () => Date = () => new Date(),
  ) {}

  private async getAvailableToolKinds(ownerUserId: string): Promise<string[]> {
    const rows = await this.db
      .select({ kind: toolConnections.kind })
      .from(toolConnections)
      .where(
        and(eq(toolConnections.ownerUserId, ownerUserId), eq(toolConnections.status, "active")),
      );
    return Array.from(new Set(rows.map((r) => r.kind)));
  }

  private async loadTaskContext(
    ownerUserId: string,
    taskId: string,
  ): Promise<{
    task: typeof tasks.$inferSelect;
    account: typeof accounts.$inferSelect;
    draft: typeof taskCopyDrafts.$inferSelect;
    taskContext: Record<string, string>;
  }> {
    const joined = await this.db
      .select({
        task: tasks,
        account: accounts,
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

    const city = snap?.city ?? found.account.city ?? "";
    const tradeRole = snap?.tradeRole ?? found.account.tradeRole ?? "";
    const publicTitle = snap?.publicTitle ?? found.account.publicTitle ?? found.account.nickname;
    const serviceArea = snap?.serviceArea ?? found.account.serviceArea ?? city;
    const defaultTone = snap?.defaultTone ?? found.account.defaultTone ?? "真诚、口语化、讲清现场做法";
    const teamAdvantages = (snap?.teamAdvantages ?? found.account.teamAdvantages ?? []).join("；");

    const taskContext: Record<string, string> = {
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
      topic_angle: found.task.topicAngle ?? "",
      trade_focus: found.task.tradeFocus ?? tradeRole,
      opening_hook: found.task.openingHook ?? "",
      main_selling_point: found.task.mainSellingPoint ?? "",
      image_mode: found.task.imageMode,
      confirmed_facts: toStringArray(found.task.confirmedFacts).join("\n"),
      must_keep_items: toStringArray(found.task.mustKeepItems).join("\n"),
      selected_comments: toStringArray(found.task.selectedComments).join("\n"),
      reference_title: refTitle,
      reference_body: refBody,
    };

    return {
      task: found.task,
      account: found.account,
      draft: found.draft,
      taskContext,
    };
  }

  async importSkill(
    ownerUserId: string,
    input: ImportSkillRequest,
  ): Promise<{ skill: SkillDetail; validation: SkillValidationReport }> {
    const now = this.nowFn();
    const availableToolKinds = await this.getAvailableToolKinds(ownerUserId);
    const validation = validateSkillDependencies({
      contentBody: input.contentBody,
      variables: input.variables,
      steps: input.steps,
      dependencies: input.dependencies,
      availableToolKinds,
    });

    const uniqueAccountIds = Array.from(new Set(input.boundAccountIds));

    const templateId = await this.db.transaction(async (tx) => {
      if (uniqueAccountIds.length > 0) {
        const owned = await tx
          .select({ id: accounts.id })
          .from(accounts)
          .where(and(eq(accounts.ownerUserId, ownerUserId), inArray(accounts.id, uniqueAccountIds)));
        if (owned.length !== uniqueAccountIds.length) {
          throw new AppContractError(404, "NOT_FOUND", "One or more bound accounts not found");
        }
      }

      const [createdTpl] = await tx
        .insert(templates)
        .values({
          ownerUserId,
          kind: "skill",
          name: input.name,
          isGlobal: input.isGlobal,
          createdAt: now,
          updatedAt: now,
        })
        .returning({ id: templates.id });

      const tplId = createdTpl!.id;

      await tx.insert(templateVersions).values({
        ownerUserId,
        templateId: tplId,
        versionNo: 1,
        contentBody: input.contentBody,
        inputSchema: { variables: input.variables },
        stepsSpec: {
          applicableButton: input.applicableButton,
          outputType: input.outputType,
          description: input.description,
          steps: input.steps,
          dependencies: input.dependencies,
          missingDependencies: validation.missingDependencies,
        },
        dependencyStatus: validation.dependencyStatus,
        createdAt: now,
      });

      if (uniqueAccountIds.length > 0) {
        await tx.insert(templateAccountBindings).values(
          uniqueAccountIds.map((accountId) => ({
            ownerUserId,
            templateId: tplId,
            accountId,
          })),
        );
      }

      return tplId;
    });

    const skill = await this.getSkillDetail(ownerUserId, templateId);
    return { skill, validation };
  }

  async listSkills(ownerUserId: string): Promise<SkillSummary[]> {
    const tplRows = await this.db
      .select()
      .from(templates)
      .where(and(eq(templates.ownerUserId, ownerUserId), eq(templates.kind, "skill")))
      .orderBy(desc(templates.updatedAt));

    if (tplRows.length === 0) return [];

    const tplIds = tplRows.map((t) => t.id);
    const [verRows, accBindRows, btnBindRows] = await Promise.all([
      this.db
        .select()
        .from(templateVersions)
        .where(
          and(
            eq(templateVersions.ownerUserId, ownerUserId),
            inArray(templateVersions.templateId, tplIds),
          ),
        )
        .orderBy(desc(templateVersions.versionNo)),
      this.db
        .select()
        .from(templateAccountBindings)
        .where(
          and(
            eq(templateAccountBindings.ownerUserId, ownerUserId),
            inArray(templateAccountBindings.templateId, tplIds),
          ),
        ),
      this.db
        .select()
        .from(buttonBindings)
        .where(
          and(
            eq(buttonBindings.ownerUserId, ownerUserId),
            eq(buttonBindings.targetType, "skill"),
            inArray(buttonBindings.targetTemplateId, tplIds),
          ),
        ),
    ]);

    const latestByTpl = new Map<string, typeof templateVersions.$inferSelect>();
    for (const v of verRows) {
      if (!latestByTpl.has(v.templateId)) {
        latestByTpl.set(v.templateId, v);
      }
    }

    const boundAccountsByTpl = new Map<string, string[]>();
    for (const b of accBindRows) {
      const list = boundAccountsByTpl.get(b.templateId) ?? [];
      list.push(b.accountId);
      boundAccountsByTpl.set(b.templateId, list);
    }

    const buttonStatusByTpl = new Map<string, ButtonBindingStatus>();
    for (const b of btnBindRows) {
      if (b.targetTemplateId) {
        buttonStatusByTpl.set(b.targetTemplateId, b.status as ButtonBindingStatus);
      }
    }

    return tplRows.map((tpl) => {
      const latest = latestByTpl.get(tpl.id)!;
      const meta = parseStoredSkillVersion(latest);
      return {
        id: tpl.id,
        name: tpl.name,
        isGlobal: tpl.isGlobal,
        boundAccountIds: boundAccountsByTpl.get(tpl.id) ?? [],
        latestVersionNo: latest.versionNo,
        latestVersionId: latest.id,
        applicableButton: meta.applicableButton,
        outputType: meta.outputType,
        dependencyStatus: latest.dependencyStatus as TemplateDependencyStatus,
        missingDependencies: meta.missingDependencies,
        boundButtonStatus: buttonStatusByTpl.get(tpl.id) ?? null,
        createdAt: tpl.createdAt.toISOString(),
        updatedAt: tpl.updatedAt.toISOString(),
      };
    });
  }

  async getSkillDetail(ownerUserId: string, skillId: string): Promise<SkillDetail> {
    const [tpl] = await this.db
      .select()
      .from(templates)
      .where(
        and(
          eq(templates.id, skillId),
          eq(templates.ownerUserId, ownerUserId),
          eq(templates.kind, "skill"),
        ),
      )
      .limit(1);

    if (!tpl) {
      throw new AppContractError(404, "NOT_FOUND", "Skill not found");
    }

    const [verRows, accBindRows, btnBindRows] = await Promise.all([
      this.db
        .select()
        .from(templateVersions)
        .where(
          and(eq(templateVersions.templateId, tpl.id), eq(templateVersions.ownerUserId, ownerUserId)),
        )
        .orderBy(desc(templateVersions.versionNo)),
      this.db
        .select({ accountId: templateAccountBindings.accountId })
        .from(templateAccountBindings)
        .where(
          and(
            eq(templateAccountBindings.templateId, tpl.id),
            eq(templateAccountBindings.ownerUserId, ownerUserId),
          ),
        ),
      this.db
        .select({ status: buttonBindings.status })
        .from(buttonBindings)
        .where(
          and(
            eq(buttonBindings.ownerUserId, ownerUserId),
            eq(buttonBindings.targetType, "skill"),
            eq(buttonBindings.targetTemplateId, tpl.id),
          ),
        )
        .limit(1),
    ]);

    const mappedVersions = verRows.map(mapSkillVersion);
    const latest = mappedVersions[0]!;

    return {
      id: tpl.id,
      name: tpl.name,
      isGlobal: tpl.isGlobal,
      boundAccountIds: accBindRows.map((b) => b.accountId),
      latestVersionNo: latest.versionNo,
      latestVersionId: latest.id,
      applicableButton: latest.applicableButton,
      outputType: latest.outputType,
      dependencyStatus: latest.dependencyStatus,
      missingDependencies: latest.missingDependencies,
      boundButtonStatus: (btnBindRows[0]?.status as ButtonBindingStatus | undefined) ?? null,
      createdAt: tpl.createdAt.toISOString(),
      updatedAt: tpl.updatedAt.toISOString(),
      versions: mappedVersions,
    };
  }

  /**
   * Append an immutable v(n+1) Skill version (old tasks keep their original template_version_id snapshot).
   * If the newly appended version has missing dependencies, any enabled button binding is auto-disabled.
   */
  async appendVersion(
    ownerUserId: string,
    skillId: string,
    input: AppendSkillVersionRequest,
  ): Promise<{ skill: SkillDetail; validation: SkillValidationReport }> {
    const now = this.nowFn();
    const availableToolKinds = await this.getAvailableToolKinds(ownerUserId);

    const validation = await this.db.transaction(async (tx) => {
      const [tpl] = await tx
        .select()
        .from(templates)
        .where(
          and(
            eq(templates.id, skillId),
            eq(templates.ownerUserId, ownerUserId),
            eq(templates.kind, "skill"),
          ),
        )
        .for("update")
        .limit(1);

      if (!tpl) {
        throw new AppContractError(404, "NOT_FOUND", "Skill not found");
      }

      const [latestVer] = await tx
        .select()
        .from(templateVersions)
        .where(
          and(eq(templateVersions.templateId, tpl.id), eq(templateVersions.ownerUserId, ownerUserId)),
        )
        .orderBy(desc(templateVersions.versionNo))
        .limit(1);

      if (!latestVer) {
        throw new AppContractError(500, "INTERNAL_ERROR", "Skill has no prior versions");
      }

      const prevMeta = parseStoredSkillVersion(latestVer);
      const nextVariables = input.variables ?? prevMeta.variables;
      const nextSteps = input.steps ?? prevMeta.steps;
      const nextDeps = input.dependencies ?? prevMeta.dependencies;
      const nextButton = input.applicableButton ?? prevMeta.applicableButton;
      const nextOutputType = input.outputType ?? prevMeta.outputType;

      const report = validateSkillDependencies({
        contentBody: input.contentBody,
        variables: nextVariables,
        steps: nextSteps,
        dependencies: nextDeps,
        availableToolKinds,
      });

      await tx.insert(templateVersions).values({
        ownerUserId,
        templateId: tpl.id,
        versionNo: latestVer.versionNo + 1,
        contentBody: input.contentBody,
        inputSchema: { variables: nextVariables },
        stepsSpec: {
          applicableButton: nextButton,
          outputType: nextOutputType,
          description: input.description || prevMeta.description,
          steps: nextSteps,
          dependencies: nextDeps,
          missingDependencies: report.missingDependencies,
        },
        dependencyStatus: report.dependencyStatus,
        createdAt: now,
      });

      await tx.update(templates).set({ updatedAt: now }).where(eq(templates.id, tpl.id));

      // Safety: if latest version is missing_dep, auto-disable any active button binding for this Skill!
      if (report.dependencyStatus === "missing_dep") {
        await tx
          .update(buttonBindings)
          .set({ status: "disabled", updatedAt: now })
          .where(
            and(
              eq(buttonBindings.ownerUserId, ownerUserId),
              eq(buttonBindings.targetType, "skill"),
              eq(buttonBindings.targetTemplateId, tpl.id),
              eq(buttonBindings.status, "enabled"),
            ),
          );
      }

      return report;
    });

    const skill = await this.getSkillDetail(ownerUserId, skillId);
    return { skill, validation };
  }

  /**
   * Dry-run a Skill against a real task WITHOUT mutating `task_copy_drafts` or `tasks` (PRD §7.3).
   */
  async dryRunSkill(
    ownerUserId: string,
    skillId: string,
    input: SkillDryRunRequest,
  ): Promise<{
    skillId: string;
    versionId: string;
    versionNo: number;
    taskId: string;
    ok: boolean;
    dependencyStatus: TemplateDependencyStatus;
    missingDependencies: SkillMissingDependency[];
    missingRequiredVariables: Array<{ key: string; label: string }>;
    unresolvedPlaceholders: string[];
    resolvedVariables: Record<string, string>;
    renderedOutput: string;
    stepTrace: ReturnType<typeof executeSkillTemplate>["stepTrace"];
  }> {
    const detail = await this.getSkillDetail(ownerUserId, skillId);
    const targetVer = input.versionId
      ? detail.versions.find((v) => v.id === input.versionId)
      : detail.versions[0];
    if (!targetVer) {
      throw new AppContractError(404, "NOT_FOUND", "Skill version not found");
    }

    const { taskContext } = await this.loadTaskContext(ownerUserId, input.taskId);
    const availableToolKinds = await this.getAvailableToolKinds(ownerUserId);

    const exec = executeSkillTemplate({
      contentBody: targetVer.contentBody,
      variables: targetVer.variables,
      steps: targetVer.steps,
      dependencies: targetVer.dependencies,
      availableToolKinds,
      taskContext,
      fieldMapping: input.fieldMapping,
      extraVars: input.extraVars,
    });

    return {
      skillId: detail.id,
      versionId: targetVer.id,
      versionNo: targetVer.versionNo,
      taskId: input.taskId,
      ok: exec.ok,
      dependencyStatus: exec.dependencyStatus,
      missingDependencies: exec.missingDependencies,
      missingRequiredVariables: exec.missingRequiredVariables,
      unresolvedPlaceholders: exec.unresolvedPlaceholders,
      resolvedVariables: exec.resolvedVariables,
      renderedOutput: exec.renderedOutput,
      stepTrace: exec.stepTrace,
    };
  }

  async listButtonBindings(ownerUserId: string): Promise<ButtonBindingItem[]> {
    const rows = await this.db
      .select()
      .from(buttonBindings)
      .where(eq(buttonBindings.ownerUserId, ownerUserId))
      .orderBy(desc(buttonBindings.updatedAt));

    if (rows.length === 0) return [];

    const tplIds = rows
      .map((r) => r.targetTemplateId)
      .filter((id): id is string => Boolean(id));

    const tplNameMap = new Map<string, string>();
    const tplDepMap = new Map<string, TemplateDependencyStatus>();
    if (tplIds.length > 0) {
      const [tplRows, verRows] = await Promise.all([
        this.db
          .select({ id: templates.id, name: templates.name })
          .from(templates)
          .where(and(eq(templates.ownerUserId, ownerUserId), inArray(templates.id, tplIds))),
        this.db
          .select({
            templateId: templateVersions.templateId,
            dependencyStatus: templateVersions.dependencyStatus,
          })
          .from(templateVersions)
          .where(
            and(
              eq(templateVersions.ownerUserId, ownerUserId),
              inArray(templateVersions.templateId, tplIds),
            ),
          )
          .orderBy(desc(templateVersions.versionNo)),
      ]);
      for (const t of tplRows) tplNameMap.set(t.id, t.name);
      for (const v of verRows) {
        if (!tplDepMap.has(v.templateId)) {
          tplDepMap.set(v.templateId, v.dependencyStatus as TemplateDependencyStatus);
        }
      }
    }

    return rows.map((r) => ({
      id: r.id,
      buttonKey: r.buttonKey as ButtonKey,
      targetType: r.targetType as ButtonBindingTargetType,
      targetTemplateId: r.targetTemplateId,
      targetTemplateName: r.targetTemplateId ? (tplNameMap.get(r.targetTemplateId) ?? null) : null,
      targetConnectionId: r.targetConnectionId,
      mcpToolName: r.mcpToolName,
      fieldMapping: toStringRecord(r.fieldMapping),
      status: r.status as ButtonBindingStatus,
      dependencyStatus: r.targetTemplateId ? (tplDepMap.get(r.targetTemplateId) ?? null) : null,
      updatedAt: r.updatedAt.toISOString(),
    }));
  }

  /**
   * Bind an imported Skill to a business button (`prepare_doubao` / `prepare_images` / `check_copy`).
   * Strictly rejects enabling (`status === "enabled"`) when `dependencyStatus === "missing_dep"` (PRD §7.3).
   */
  async upsertSkillButtonBinding(
    ownerUserId: string,
    buttonKey: ButtonKey,
    input: UpsertSkillButtonBindingRequest,
  ): Promise<ButtonBindingItem> {
    const now = this.nowFn();
    const skill = await this.getSkillDetail(ownerUserId, input.skillId);
    const latest = skill.versions[0]!;
    const availableToolKinds = await this.getAvailableToolKinds(ownerUserId);

    // Re-validate live dependencies against current active tool_connections
    const liveValidation = validateSkillDependencies({
      contentBody: latest.contentBody,
      variables: latest.variables,
      steps: latest.steps,
      dependencies: latest.dependencies,
      availableToolKinds,
    });

    if (input.status === "enabled" && liveValidation.dependencyStatus !== "ready") {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `Skill「${skill.name}」缺少必要依赖，禁止启用到业务按钮：${liveValidation.missingDependencies.map((d) => d.message).join("；")}`,
        {
          details: liveValidation.missingDependencies.map((d) => ({
            path: `dependencies.${d.name}`,
            message: d.message,
          })),
        },
      );
    }

    const bindingRow = await this.db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(buttonBindings)
        .where(
          and(
            eq(buttonBindings.ownerUserId, ownerUserId),
            eq(buttonBindings.buttonKey, buttonKey),
            eq(buttonBindings.targetType, "skill"),
          ),
        )
        .limit(1);

      const existing = existingRows[0];
      if (existing) {
        const [updated] = await tx
          .update(buttonBindings)
          .set({
            targetTemplateId: skill.id,
            fieldMapping: input.fieldMapping,
            status: input.status,
            updatedAt: now,
          })
          .where(eq(buttonBindings.id, existing.id))
          .returning();
        return updated!;
      }

      const [inserted] = await tx
        .insert(buttonBindings)
        .values({
          ownerUserId,
          buttonKey,
          targetType: "skill",
          targetTemplateId: skill.id,
          targetConnectionId: null,
          mcpToolName: null,
          contractHash: null,
          fieldMapping: input.fieldMapping,
          status: input.status,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      return inserted!;
    });

    return {
      id: bindingRow.id,
      buttonKey: bindingRow.buttonKey as ButtonKey,
      targetType: "skill",
      targetTemplateId: skill.id,
      targetTemplateName: skill.name,
      targetConnectionId: null,
      mcpToolName: null,
      fieldMapping: toStringRecord(bindingRow.fieldMapping),
      status: bindingRow.status as ButtonBindingStatus,
      dependencyStatus: liveValidation.dependencyStatus,
      updatedAt: bindingRow.updatedAt.toISOString(),
    };
  }

  /**
   * Execute a bound (or explicitly specified) Skill from a business button (`prepare_doubao` / `prepare_images`)
   * on a real task:
   * - Validates dependencies & required variables BEFORE any DB write.
   * - On failure, returns structured 400 error and NEVER clears existing copy draft, images, or checks!
   * - On success for `prepare_doubao`, writes rendered instruction + `templateVersionId` + `batchToken`
   *   to `task_copy_drafts` while preserving existing `title` / `body` / `hashtags`.
   */
  async runSkillOnTask(
    ownerUserId: string,
    deviceId: string,
    taskId: string,
    input: RunTaskSkillRequest,
  ): Promise<{
    taskId: string;
    buttonKey: ButtonKey;
    skillId: string;
    skillName: string;
    versionId: string;
    versionNo: number;
    outputType: SkillOutputType;
    batchToken: string | null;
    renderedOutput: string;
    resolvedVariables: Record<string, string>;
    unresolvedPlaceholders: string[];
    stepTrace: ReturnType<typeof executeSkillTemplate>["stepTrace"];
    draft: TaskCopyDraft | null;
  }> {
    let targetSkillId = input.skillId ?? null;
    let fieldMapping: Record<string, string> = {};

    if (!targetSkillId) {
      const [binding] = await this.db
        .select()
        .from(buttonBindings)
        .where(
          and(
            eq(buttonBindings.ownerUserId, ownerUserId),
            eq(buttonBindings.buttonKey, input.buttonKey),
            eq(buttonBindings.targetType, "skill"),
            eq(buttonBindings.status, "enabled"),
          ),
        )
        .limit(1);

      if (!binding || !binding.targetTemplateId) {
        throw new AppContractError(
          404,
          "NOT_FOUND",
          `业务按钮「${input.buttonKey}」尚未绑定已启用的 Skill`,
        );
      }
      targetSkillId = binding.targetTemplateId;
      fieldMapping = toStringRecord(binding.fieldMapping);
    }

    const skill = await this.getSkillDetail(ownerUserId, targetSkillId);
    const targetVer = input.versionId
      ? skill.versions.find((v) => v.id === input.versionId)
      : skill.versions[0];
    if (!targetVer) {
      throw new AppContractError(404, "NOT_FOUND", "Skill version not found");
    }

    const { task, taskContext } = await this.loadTaskContext(ownerUserId, taskId);

    // Respect account scope when Skill is not global
    if (!skill.isGlobal && !skill.boundAccountIds.includes(task.accountId)) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `Skill「${skill.name}」未授权给当前任务目标账号`,
      );
    }

    const availableToolKinds = await this.getAvailableToolKinds(ownerUserId);
    const exec = executeSkillTemplate({
      contentBody: targetVer.contentBody,
      variables: targetVer.variables,
      steps: targetVer.steps,
      dependencies: targetVer.dependencies,
      availableToolKinds,
      taskContext,
      fieldMapping,
      extraVars: input.extraVars,
    });

    if (exec.dependencyStatus !== "ready") {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `Skill「${skill.name}」v${targetVer.versionNo} 缺少依赖，已中止运行（原有任务内容已完整保留）：${exec.missingDependencies.map((d) => d.message).join("；")}`,
        {
          details: exec.missingDependencies.map((d) => ({
            path: `dependencies.${d.name}`,
            message: d.message,
          })),
        },
      );
    }

    if (exec.missingRequiredVariables.length > 0) {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        `缺少必需变量，请先补齐后再运行（原有任务内容已完整保留）：${exec.missingRequiredVariables.map((v) => `${v.label}(${v.key})`).join("、")}`,
        {
          details: exec.missingRequiredVariables.map((v) => ({
            path: `variables.${v.key}`,
            message: `缺少必需变量：${v.label}`,
          })),
        },
      );
    }

    // For prepare_doubao / doubao_prompt, persist rendered prompt + templateVersionId snapshot without touching copy body
    if (input.buttonKey === "prepare_doubao" || targetVer.outputType === "doubao_prompt") {
      const now = this.nowFn();
      const batchToken = generateSkillBatchToken(task.id);
      const renderedWithToken = [
        `[TASK_TOKEN: ${batchToken}]`,
        `（Skill：${skill.name} v${targetVer.versionNo} · 请在输出最开头原样保留上一行标识 [TASK_TOKEN: ${batchToken}]）`,
        "",
        exec.renderedOutput,
      ].join("\n");

      const [updatedDraft] = await this.db
        .update(taskCopyDrafts)
        .set({
          doubaoPromptRendered: renderedWithToken,
          templateVersionId: targetVer.id,
          batchToken,
          updatedByDeviceId: deviceId,
          updatedAt: now,
        })
        .where(and(eq(taskCopyDrafts.taskId, task.id), eq(taskCopyDrafts.ownerUserId, ownerUserId)))
        .returning();

      return {
        taskId: task.id,
        buttonKey: input.buttonKey,
        skillId: skill.id,
        skillName: skill.name,
        versionId: targetVer.id,
        versionNo: targetVer.versionNo,
        outputType: targetVer.outputType,
        batchToken,
        renderedOutput: renderedWithToken,
        resolvedVariables: exec.resolvedVariables,
        unresolvedPlaceholders: exec.unresolvedPlaceholders,
        stepTrace: exec.stepTrace,
        draft: updatedDraft ? mapDraftRow(updatedDraft) : null,
      };
    }

    return {
      taskId: task.id,
      buttonKey: input.buttonKey,
      skillId: skill.id,
      skillName: skill.name,
      versionId: targetVer.id,
      versionNo: targetVer.versionNo,
      outputType: targetVer.outputType,
      batchToken: null,
      renderedOutput: exec.renderedOutput,
      resolvedVariables: exec.resolvedVariables,
      unresolvedPlaceholders: exec.unresolvedPlaceholders,
      stepTrace: exec.stepTrace,
      draft: null,
    };
  }
}
