import {
  type AppDatabase,
  checkRuns,
  referencePostRevisions,
  referencePosts,
  riskWordRuleVersions,
  taskCopyDrafts,
  taskCopyVersions,
  tasks,
} from "@work-image/db";
import {
  type CheckRun,
  type CheckRunStatus,
  CheckRunSummaryMetaSchema,
  type CheckRunType,
  type CreateRiskWordRuleVersionRequest,
  DupMatchSchema,
  PlaceholderHitSchema,
  type RecordLingkeManualCheckRequest,
  ReviewerOverrideEntrySchema,
  RiskHitSchema,
  RiskWordRuleItemSchema,
  type RiskWordRuleVersion,
  type RunBuiltinCheckRequest,
  type UpdateCheckOverridesRequest,
} from "@work-image/shared";
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { AppContractError } from "../errors.js";
import { type DupCorpusDocument, evaluateBuiltinCopyCheck } from "./engine.js";

type RiskRuleRow = typeof riskWordRuleVersions.$inferSelect;
type CheckRunRow = typeof checkRuns.$inferSelect;

function mapRiskRuleRow(row: RiskRuleRow): RiskWordRuleVersion {
  const parsed = z.array(RiskWordRuleItemSchema).safeParse(row.items);
  return {
    id: row.id,
    versionNo: row.versionNo,
    items: parsed.success ? parsed.data : [],
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapCheckRunRow(row: CheckRunRow, currentContentHash: string): CheckRun {
  const parsedPlaceholders = z.array(PlaceholderHitSchema).safeParse(row.placeholderHits);
  const parsedRisks = z.array(RiskHitSchema).safeParse(row.riskHits);
  const parsedDups = z.array(DupMatchSchema).safeParse(row.dupMatches);
  const parsedSummary = CheckRunSummaryMetaSchema.safeParse(row.sanitizedResult);
  const parsedOverrides = z
    .record(z.string(), ReviewerOverrideEntrySchema)
    .safeParse(row.reviewerOverrides);
  const storedHash = row.contentHash.trim();

  return {
    id: row.id,
    taskId: row.taskId,
    copyVersionId: row.copyVersionId,
    contentHash: storedHash,
    isStale: storedHash !== currentContentHash,
    checkType: row.checkType as CheckRunType,
    ruleVersionId: row.ruleVersionId,
    toolConnectionId: row.toolConnectionId,
    status: row.status as CheckRunStatus,
    charCount: row.charCount,
    placeholderHits: parsedPlaceholders.success ? parsedPlaceholders.data : [],
    riskHits: parsedRisks.success ? parsedRisks.data : [],
    dupNumerator: row.dupNumerator,
    dupDenominator: row.dupDenominator,
    dupRatio: row.dupRatio !== null ? Number(row.dupRatio) : null,
    dupMatches: parsedDups.success ? parsedDups.data : [],
    sanitizedResult: parsedSummary.success ? parsedSummary.data : {},
    reviewerOverrides: parsedOverrides.success ? parsedOverrides.data : {},
    createdAt: row.createdAt.toISOString(),
  };
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string");
}

export class CopyChecksService {
  constructor(private readonly db: AppDatabase) {}

  async listRiskWordRuleVersions(ownerUserId: string): Promise<{
    activeVersion: RiskWordRuleVersion | null;
    versions: RiskWordRuleVersion[];
  }> {
    const rows = await this.db
      .select()
      .from(riskWordRuleVersions)
      .where(eq(riskWordRuleVersions.ownerUserId, ownerUserId))
      .orderBy(desc(riskWordRuleVersions.versionNo));

    const versions = rows.map(mapRiskRuleRow);
    const activeVersion = versions.find((v) => v.isActive) ?? null;
    return { activeVersion, versions };
  }

  async createRiskWordRuleVersion(
    ownerUserId: string,
    input: CreateRiskWordRuleVersionRequest,
  ): Promise<RiskWordRuleVersion> {
    return this.db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(riskWordRuleVersions)
        .where(eq(riskWordRuleVersions.ownerUserId, ownerUserId))
        .orderBy(desc(riskWordRuleVersions.versionNo))
        .for("update");

      const nextVersionNo = (existing[0]?.versionNo ?? 0) + 1;

      await tx
        .update(riskWordRuleVersions)
        .set({ isActive: false })
        .where(
          and(
            eq(riskWordRuleVersions.ownerUserId, ownerUserId),
            eq(riskWordRuleVersions.isActive, true),
          ),
        );

      const inserted = await tx
        .insert(riskWordRuleVersions)
        .values({
          ownerUserId,
          versionNo: nextVersionNo,
          items: input.items,
          isActive: true,
        })
        .returning();

      const row = inserted[0];
      if (!row) {
        throw new Error("Failed to insert risk word rule version");
      }
      return mapRiskRuleRow(row);
    });
  }

  async listTaskCheckRuns(
    ownerUserId: string,
    taskId: string,
  ): Promise<{ currentContentHash: string; items: CheckRun[] }> {
    const taskAndDraft = await this.db
      .select({
        task: tasks,
        draft: taskCopyDrafts,
      })
      .from(tasks)
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    const found = taskAndDraft[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    const currentContentHash = found.draft.contentHash.trim();
    const runs = await this.db
      .select()
      .from(checkRuns)
      .where(and(eq(checkRuns.taskId, taskId), eq(checkRuns.ownerUserId, ownerUserId)))
      .orderBy(desc(checkRuns.createdAt));

    return {
      currentContentHash,
      items: runs.map((row) => mapCheckRunRow(row, currentContentHash)),
    };
  }

  async runBuiltinCheck(
    ownerUserId: string,
    taskId: string,
    input: RunBuiltinCheckRequest,
  ): Promise<CheckRun> {
    const taskAndDraft = await this.db
      .select({
        task: tasks,
        draft: taskCopyDrafts,
      })
      .from(tasks)
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    const found = taskAndDraft[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    const currentContentHash = found.draft.contentHash.trim();

    // Load active personal risk-word rule version (empty lexicon by default)
    const activeRuleRows = await this.db
      .select()
      .from(riskWordRuleVersions)
      .where(
        and(
          eq(riskWordRuleVersions.ownerUserId, ownerUserId),
          eq(riskWordRuleVersions.isActive, true),
        ),
      )
      .limit(1);
    const activeRule = activeRuleRows[0] ? mapRiskRuleRow(activeRuleRows[0]) : null;

    // Optional link to current copy version if its contentHash matches current draft
    const matchingVerRows = await this.db
      .select({ id: taskCopyVersions.id })
      .from(taskCopyVersions)
      .where(
        and(
          eq(taskCopyVersions.taskId, taskId),
          eq(taskCopyVersions.ownerUserId, ownerUserId),
          eq(taskCopyVersions.isCurrent, true),
          eq(taskCopyVersions.contentHash, currentContentHash),
        ),
      )
      .limit(1);
    const matchingCopyVersionId = matchingVerRows[0]?.id ?? null;

    // Build deduplication corpus (strictly excluding current taskId's own draft and own copy versions!)
    const corpus: DupCorpusDocument[] = [];
    let referenceCount = 0;

    // 1. Task's linked reference post locked revision (if any)
    if (found.task.referencePostId) {
      let lockedText: string | null = null;
      let lockedTitle = "当前任务参考作品";

      if (found.task.referencePostRevisionId) {
        const revRows = await this.db
          .select()
          .from(referencePostRevisions)
          .where(
            and(
              eq(referencePostRevisions.id, found.task.referencePostRevisionId),
              eq(referencePostRevisions.postId, found.task.referencePostId),
              eq(referencePostRevisions.ownerUserId, ownerUserId),
            ),
          )
          .limit(1);
        if (revRows[0]) {
          lockedText = revRows[0].body;
          lockedTitle = revRows[0].title || lockedTitle;
        }
      }

      if (lockedText) {
        corpus.push({
          sourceType: "task_reference",
          sourceId: found.task.referencePostId,
          sourceTitle: lockedTitle,
          text: lockedText,
        });
        referenceCount += 1;
      }
    }

    // 2. All other reference posts owned by operator with non-empty body
    const otherRefRows = await this.db
      .select({
        id: referencePosts.id,
        title: referencePosts.title,
        body: referencePosts.body,
      })
      .from(referencePosts)
      .where(eq(referencePosts.ownerUserId, ownerUserId));

    for (const ref of otherRefRows) {
      if (!ref.body || ref.body.trim().length === 0) continue;
      if (ref.id === found.task.referencePostId && corpus.some((c) => c.sourceId === ref.id)) {
        continue;
      }
      corpus.push({
        sourceType: ref.id === found.task.referencePostId ? "task_reference" : "reference_post",
        sourceId: ref.id,
        sourceTitle: ref.title || "参考作品",
        text: ref.body,
      });
      referenceCount += 1;
    }

    // 3. All other active tasks' drafts owned by operator (strictly excluding current taskId!)
    const otherTaskDrafts = await this.db
      .select({
        taskId: tasks.id,
        title: taskCopyDrafts.title,
        body: taskCopyDrafts.body,
        topicAngle: tasks.topicAngle,
      })
      .from(tasks)
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .where(
        and(
          eq(tasks.ownerUserId, ownerUserId),
          isNull(tasks.deletedAt),
          ne(tasks.id, taskId),
        ),
      );

    let otherTaskCount = 0;
    for (const other of otherTaskDrafts) {
      if (!other.body || other.body.trim().length === 0) continue;
      corpus.push({
        sourceType: "other_task_draft",
        sourceId: other.taskId,
        sourceTitle: other.title || other.topicAngle || "其他任务草稿",
        text: other.body,
      });
      otherTaskCount += 1;
    }

    const evaluation = evaluateBuiltinCopyCheck({
      title: found.draft.title,
      body: found.draft.body,
      hashtags: Array.isArray(found.draft.hashtags) ? found.draft.hashtags : [],
      mustKeepItems: toStringArray(found.task.mustKeepItems),
      riskRules: activeRule?.items ?? [],
      corpus,
      charLimit: input.charLimit,
      lexiconScope: activeRule
        ? `个人词表 v${activeRule.versionNo}（${activeRule.items.length} 条；平台最终审核以实际发布为准）`
        : "个人词表尚未添加词条（空表起步；平台最终审核以实际发布为准）",
      sampleScope: {
        referenceCount,
        otherTaskCount,
      },
    });

    const inserted = await this.db
      .insert(checkRuns)
      .values({
        ownerUserId,
        taskId,
        copyVersionId: matchingCopyVersionId,
        contentHash: currentContentHash,
        checkType: "builtin",
        ruleVersionId: activeRule?.id ?? null,
        toolConnectionId: null,
        status: evaluation.status,
        charCount: evaluation.charCount,
        placeholderHits: evaluation.placeholderHits,
        riskHits: evaluation.riskHits,
        dupNumerator: evaluation.dupNumerator,
        dupDenominator: evaluation.dupDenominator,
        dupRatio: String(evaluation.dupRatio),
        dupMatches: evaluation.dupMatches,
        sanitizedResult: evaluation.sanitizedResult as unknown as Record<string, unknown>,
        reviewerOverrides: {},
      })
      .returning();

    const created = inserted[0];
    if (!created) {
      throw new Error("Failed to insert builtin check run");
    }

    return mapCheckRunRow(created, currentContentHash);
  }

  async recordLingkeManualCheck(
    ownerUserId: string,
    taskId: string,
    input: RecordLingkeManualCheckRequest,
  ): Promise<CheckRun> {
    const taskAndDraft = await this.db
      .select({
        task: tasks,
        draft: taskCopyDrafts,
      })
      .from(tasks)
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    const found = taskAndDraft[0];
    if (!found) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    const currentContentHash = found.draft.contentHash.trim();
    const matchingVerRows = await this.db
      .select({ id: taskCopyVersions.id })
      .from(taskCopyVersions)
      .where(
        and(
          eq(taskCopyVersions.taskId, taskId),
          eq(taskCopyVersions.ownerUserId, ownerUserId),
          eq(taskCopyVersions.isCurrent, true),
          eq(taskCopyVersions.contentHash, currentContentHash),
        ),
      )
      .limit(1);

    const inserted = await this.db
      .insert(checkRuns)
      .values({
        ownerUserId,
        taskId,
        copyVersionId: matchingVerRows[0]?.id ?? null,
        contentHash: currentContentHash,
        checkType: "lingke_manual",
        ruleVersionId: null,
        toolConnectionId: null,
        status: input.status,
        charCount: null,
        placeholderHits: [],
        riskHits: [],
        dupNumerator: null,
        dupDenominator: null,
        dupRatio: null,
        dupMatches: [],
        sanitizedResult: {
          manualNote: input.note,
          lexiconScope: "零客人工复查确认（ADR-0001 手动降级路径）",
        },
        reviewerOverrides: {},
      })
      .returning();

    const created = inserted[0];
    if (!created) {
      throw new Error("Failed to insert lingke manual check run");
    }

    return mapCheckRunRow(created, currentContentHash);
  }

  async updateReviewerOverrides(
    ownerUserId: string,
    taskId: string,
    checkRunId: string,
    input: UpdateCheckOverridesRequest,
  ): Promise<CheckRun> {
    const taskAndDraft = await this.db
      .select({ draft: taskCopyDrafts })
      .from(tasks)
      .innerJoin(
        taskCopyDrafts,
        and(eq(taskCopyDrafts.taskId, tasks.id), eq(taskCopyDrafts.ownerUserId, tasks.ownerUserId)),
      )
      .where(and(eq(tasks.id, taskId), eq(tasks.ownerUserId, ownerUserId), isNull(tasks.deletedAt)))
      .limit(1);

    const foundDraft = taskAndDraft[0]?.draft;
    if (!foundDraft) {
      throw new AppContractError(404, "NOT_FOUND", "Task not found");
    }

    const currentContentHash = foundDraft.contentHash.trim();

    const runRows = await this.db
      .select()
      .from(checkRuns)
      .where(
        and(
          eq(checkRuns.id, checkRunId),
          eq(checkRuns.taskId, taskId),
          eq(checkRuns.ownerUserId, ownerUserId),
        ),
      )
      .limit(1);

    const existing = runRows[0];
    if (!existing) {
      throw new AppContractError(404, "NOT_FOUND", "Check run not found");
    }

    if (existing.status === "blocked") {
      throw new AppContractError(
        400,
        "VALIDATION_ERROR",
        "Blocked check runs (placeholders or must_fix risk words) cannot be overridden; fix copy and re-run check",
      );
    }

    const nowIso = new Date().toISOString();
    const existingOverridesParsed = z
      .record(z.string(), ReviewerOverrideEntrySchema)
      .safeParse(existing.reviewerOverrides);
    const merged: Record<string, { confirmed: true; reason: string; confirmedAt: string }> = {
      ...(existingOverridesParsed.success ? existingOverridesParsed.data : {}),
    };

    for (const [key, value] of Object.entries(input.overrides)) {
      merged[key] = {
        confirmed: true,
        reason: value.reason,
        confirmedAt: nowIso,
      };
    }

    const updated = await this.db
      .update(checkRuns)
      .set({
        reviewerOverrides: merged as unknown as Record<string, unknown>,
      })
      .where(and(eq(checkRuns.id, checkRunId), eq(checkRuns.ownerUserId, ownerUserId)))
      .returning();

    const row = updated[0];
    if (!row) {
      throw new Error("Failed to update reviewer overrides");
    }

    return mapCheckRunRow(row, currentContentHash);
  }
}
