"use client";

import {
  type Account,
  AccountListResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  BatchCreateTopicGroupResponseSchema,
  BatchImportDoubaoResponseSchema,
  type BatchParseDoubaoResponse,
  BatchParseDoubaoResponseSchema,
  type BatchPrepareDoubaoResponse,
  BatchPrepareDoubaoResponseSchema,
  GenericApiErrorSchema,
  type ReferencePost,
  ReferencePostListResponseSchema,
  TaskReleaseActionResponseSchema,
  type TaskWorkStatus,
  TemplateListResponseSchema,
  type TemplateSummary,
  type TopicGroupDetail,
  TopicGroupDetailResponseSchema,
  TopicGroupListResponseSchema,
  type TopicGroupSummary,
} from "@work-image/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

const STATUS_BADGE: Record<TaskWorkStatus, { label: string; cls: string }> = {
  pending_copy: { label: "待写稿", cls: "bg-slate-100 text-slate-700" },
  editing: { label: "编辑中", cls: "bg-sky-50 text-sky-800 border-sky-200" },
  pending_review: { label: "待审核", cls: "bg-amber-50 text-amber-800 border-amber-200" },
  ready_to_publish: { label: "待发布", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  completed: { label: "已完成", cls: "bg-emerald-100 text-emerald-900 border-emerald-300" },
};

interface TargetAngleDraft {
  tradeFocus: string;
  openingHook: string;
  mainSellingPoint: string;
}

export function TopicBatchWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [refPosts, setRefPosts] = useState<ReferencePost[]>([]);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [groups, setGroups] = useState<TopicGroupSummary[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [groupDetail, setGroupDetail] = useState<TopicGroupDetail | null>(null);

  // Create batch group state
  const [createRefPostId, setCreateRefPostId] = useState("");
  const [createAccountIds, setCreateAccountIds] = useState<string[]>([]);
  const [angleDraftByAccount, setAngleDraftByAccount] = useState<Record<string, TargetAngleDraft>>(
    {},
  );

  // Batch Doubao workflow state
  const [selectedBatchTaskIds, setSelectedBatchTaskIds] = useState<string[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [preparedBatch, setPreparedBatch] = useState<BatchPrepareDoubaoResponse | null>(null);
  const [rawBatchOutput, setRawBatchOutput] = useState("");
  const [parsePreview, setParsePreview] = useState<BatchParseDoubaoResponse | null>(null);
  const [manualPairByBlockIndex, setManualPairByBlockIndex] = useState<Record<number, string>>({});
  const [skipAlreadyPopulated, setSkipAlreadyPopulated] = useState(true);

  // Single-sibling rejection state
  const [rejectReasonByTask, setRejectReasonByTask] = useState<Record<string, string>>({});

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadGroupDetail = useCallback(async (topicGroupId: string) => {
    const res = await fetch(`/api/topic-groups/${encodeURIComponent(topicGroupId)}`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = TopicGroupDetailResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setGroupDetail(parsed.data.group);
      setSelectedBatchTaskIds(parsed.data.group.siblings.map((s) => s.taskId));
    }
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    const [groupsRes, accRes, refRes, tplRes] = await Promise.all([
      fetch("/api/topic-groups", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/accounts?page=1&pageSize=100", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/reference-posts?page=1&pageSize=100", {
        credentials: "same-origin",
        cache: "no-store",
      }),
      fetch("/api/templates?kind=writing", { credentials: "same-origin", cache: "no-store" }),
    ]);

    if (groupsRes.ok) {
      const parsed = TopicGroupListResponseSchema.safeParse(await groupsRes.json());
      if (parsed.success) {
        setGroups(parsed.data.items);
        setSelectedGroupId((prev) => {
          if (prev && parsed.data.items.some((g) => g.topicGroupId === prev)) return prev;
          return parsed.data.items[0]?.topicGroupId ?? null;
        });
      }
    }
    if (accRes.ok) {
      const parsed = AccountListResponseSchema.safeParse(await accRes.json());
      if (parsed.success) setAccounts(parsed.data.items);
    }
    if (refRes.ok) {
      const parsed = ReferencePostListResponseSchema.safeParse(await refRes.json());
      if (parsed.success) {
        setRefPosts(parsed.data.items);
        setCreateRefPostId((prev) => prev || parsed.data.items[0]?.id || "");
      }
    }
    if (tplRes.ok) {
      const parsed = TemplateListResponseSchema.safeParse(await tplRes.json());
      if (parsed.success) setTemplates(parsed.data.items);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function initAuth() {
      try {
        const res = await fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
        if (!active) return;
        if (res.ok) {
          const parsed = AuthSessionResponseSchema.safeParse(await res.json());
          if (parsed.success) {
            setSession(parsed.data);
            setCsrfToken(parsed.data.csrfToken);
          }
        }
      } finally {
        if (active) setAuthLoading(false);
      }
    }
    void initAuth();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (session) {
      void loadWorkspaceData();
    }
  }, [session, loadWorkspaceData]);

  useEffect(() => {
    if (session && selectedGroupId) {
      setPreparedBatch(null);
      setParsePreview(null);
      setManualPairByBlockIndex({});
      void loadGroupDetail(selectedGroupId);
    }
  }, [session, selectedGroupId, loadGroupDetail]);

  const toggleCreateAccount = (acc: Account) => {
    setCreateAccountIds((prev) => {
      const exists = prev.includes(acc.id);
      if (exists) return prev.filter((id) => id !== acc.id);
      return [...prev, acc.id];
    });
    setAngleDraftByAccount((prev) => {
      if (prev[acc.id]) return prev;
      return {
        ...prev,
        [acc.id]: {
          tradeFocus: acc.tradeRole ?? "",
          openingHook: "",
          mainSellingPoint: "",
        },
      };
    });
  };

  const handleBatchCreateGroup = async () => {
    if (!csrfToken || !createRefPostId || createAccountIds.length === 0) {
      setFeedback({ kind: "err", text: "请选择 1 篇参考作品并至少勾选 1 个目标账号。" });
      return;
    }
    setBusyKey("batch-create");
    setFeedback(null);
    try {
      const res = await fetch("/api/topic-groups/batch-create", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          referencePostId: createRefPostId,
          targets: createAccountIds.map((accountId) => {
            const draft = angleDraftByAccount[accountId];
            return {
              accountId,
              tradeFocus: draft?.tradeFocus || null,
              openingHook: draft?.openingHook || null,
              mainSellingPoint: draft?.mainSellingPoint || null,
            };
          }),
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "创建同源批量组失败。" });
        return;
      }
      const parsed = BatchCreateTopicGroupResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setCreateAccountIds([]);
        setSelectedGroupId(parsed.data.group.topicGroupId);
        setGroupDetail(parsed.data.group);
        setSelectedBatchTaskIds(parsed.data.group.siblings.map((s) => s.taskId));
        setFeedback({
          kind: "ok",
          text: `已创建同源批量组（共 ${parsed.data.group.siblings.length} 个独立账号任务）。`,
        });
        await loadWorkspaceData();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatchPrepare = async () => {
    if (!csrfToken || selectedBatchTaskIds.length === 0) return;
    setBusyKey("batch-prepare");
    setFeedback(null);
    try {
      const res = await fetch("/api/tasks/doubao/batch-prepare", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          taskIds: selectedBatchTaskIds,
          templateId: selectedTemplateId || null,
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "生成批量指令失败。" });
        return;
      }
      const parsed = BatchPrepareDoubaoResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setPreparedBatch(parsed.data);
        setFeedback({
          kind: "ok",
          text: `已为 ${parsed.data.items.length} 篇同源任务生成带唯一 TASK_TOKEN 的批量豆包指令。`,
        });
        if (selectedGroupId) await loadGroupDetail(selectedGroupId);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopyPrompt = async () => {
    if (!preparedBatch) return;
    try {
      await navigator.clipboard.writeText(preparedBatch.combinedPrompt);
      setFeedback({ kind: "ok", text: "已复制批量豆包指令，请粘贴到豆包生成后粘回下方解析。" });
    } catch {
      setFeedback({ kind: "err", text: "浏览器剪贴板受限，请手动全选复制上方指令文本。" });
    }
  };

  const handleBatchParse = async () => {
    if (!csrfToken || !groupDetail || !rawBatchOutput.trim()) return;
    setBusyKey("batch-parse");
    setFeedback(null);
    try {
      const res = await fetch("/api/tasks/doubao/batch-parse", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          taskIds: groupDetail.siblings.map((s) => s.taskId),
          rawOutput: rawBatchOutput,
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "批量解析失败。" });
        return;
      }
      const parsed = BatchParseDoubaoResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setParsePreview(parsed.data);
        setManualPairByBlockIndex({});
        setFeedback({
          kind: "ok",
          text: `解析完成：按标识自动匹配 ${parsed.data.matched.length} 篇、缺篇保留 ${parsed.data.missingTasks.length} 篇、待人工配对块 ${parsed.data.ambiguousBlocks.length} 个。`,
        });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleCommitBatchImport = async () => {
    if (!csrfToken || !parsePreview || !groupDetail) return;

    const siblingById = new Map(groupDetail.siblings.map((s) => [s.taskId, s]));
    const itemsToCommit: Array<{
      taskId: string;
      expectedRevision: number;
      title: string;
      body: string;
      hashtags: string[];
    }> = parsePreview.matched.map((m) => ({
      taskId: m.taskId,
      expectedRevision: m.expectedRevision,
      title: m.title,
      body: m.body,
      hashtags: m.hashtags,
    }));

    for (const amb of parsePreview.ambiguousBlocks) {
      const assignedTaskId = manualPairByBlockIndex[amb.block.index];
      if (!assignedTaskId) continue;
      const targetSibling = siblingById.get(assignedTaskId);
      if (!targetSibling) continue;
      itemsToCommit.push({
        taskId: assignedTaskId,
        expectedRevision: targetSibling.draftRevision,
        title: amb.block.title || "(待补标题)",
        body: amb.block.body || amb.block.rawExcerpt,
        hashtags: amb.block.hashtags,
      });
    }

    if (itemsToCommit.length === 0) {
      setFeedback({ kind: "err", text: "当前没有可提交的已匹配或已人工配对稿件。" });
      return;
    }

    setBusyKey("batch-import");
    setFeedback(null);
    try {
      const res = await fetch("/api/tasks/doubao/batch-import", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          items: itemsToCommit,
          skipAlreadyPopulated,
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "批量回填失败。" });
        return;
      }
      const parsed = BatchImportDoubaoResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        const imported = parsed.data.results.filter((r) => r.status === "imported").length;
        const skipped = parsed.data.results.filter(
          (r) => r.status === "skipped_already_populated",
        ).length;
        const conflicts = parsed.data.results.filter((r) => r.status === "conflict").length;
        setFeedback({
          kind: "ok",
          text: `批量回填完成：成功入库 ${imported} 篇，保护跳过已有正文 ${skipped} 篇，并发冲突 ${conflicts} 篇。`,
        });
        setParsePreview(null);
        setRawBatchOutput("");
        if (selectedGroupId) {
          await Promise.all([loadGroupDetail(selectedGroupId), loadWorkspaceData()]);
        }
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleRejectSingleSibling = async (taskId: string, nickname: string) => {
    if (!csrfToken) return;
    const reason =
      (rejectReasonByTask[taskId] ?? "").trim() ||
      "同源稿件开头或主卖点较相似，请按该账号工种单独改写";
    setBusyKey(`reject-${taskId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/review/reject`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ reason }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : `单篇退回「${nickname}」失败。`,
        });
        return;
      }
      const parsed = TaskReleaseActionResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setFeedback({
          kind: "ok",
          text: `已仅打回「${nickname}」至编辑中（同组其余稿件不受影响，可继续审核）。`,
        });
        if (selectedGroupId) {
          await Promise.all([loadGroupDetail(selectedGroupId), loadWorkspaceData()]);
        }
      }
    } finally {
      setBusyKey(null);
    }
  };

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在加载同源批量工作台...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <p className="text-sm text-slate-700">请先登录后使用同源批量写稿与并排对照功能。</p>
        <Link
          href="/login"
          className="mt-3 inline-block rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white"
        >
          前往登录
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          className={`rounded-md border px-4 py-2.5 text-xs ${
            feedback.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* 1. Create New Shared-Source Batch Group */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-slate-900">新建同源批量任务组</h2>
        <p className="mt-1 text-xs text-slate-500">
          选 1 篇参考作品与多个目标账号（同工种至少替换开头或主卖点；跨工种按各自职责切入），自动生成共享选题组。
        </p>

        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <label className="block text-xs font-medium text-slate-700">
              <span>1. 选择参考作品</span>
              <select
                value={createRefPostId}
                onChange={(e) => setCreateRefPostId(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
              >
                <option value="">请选择参考作品</option>
                {refPosts.map((rp) => (
                  <option key={rp.id} value={rp.id}>
                    {rp.title || rp.platformPostId}（{rp.account.nickname}）
                  </option>
                ))}
              </select>
            </label>

            <div className="mt-3">
              <p className="text-xs font-medium text-slate-700">2. 勾选目标账号（已选 {createAccountIds.length}）</p>
              <div className="mt-1.5 max-h-44 space-y-1 overflow-y-auto rounded border border-slate-200 p-2">
                {accounts.map((acc) => (
                  <label
                    key={acc.id}
                    className="flex cursor-pointer items-center justify-between rounded px-2 py-1 text-xs hover:bg-slate-50"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={createAccountIds.includes(acc.id)}
                        onChange={() => toggleCreateAccount(acc)}
                      />
                      <span className="font-medium text-slate-900">{acc.nickname}</span>
                      <span className="font-mono text-slate-500">{acc.platformAccountCode}</span>
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {[acc.city, acc.tradeRole].filter(Boolean).join(" · ")}
                    </span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-2.5">
            <p className="text-xs font-medium text-slate-700">3. 设定各号工种 / 开头 / 主卖点</p>
            {createAccountIds.length === 0 ? (
              <p className="rounded border border-dashed border-slate-200 p-4 text-xs text-slate-400">
                勾选目标账号后，可在此分别设定开头切入点与主卖点，避免同工种撞车。
              </p>
            ) : (
              <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                {createAccountIds.map((accId) => {
                  const acc = accounts.find((a) => a.id === accId);
                  const draft = angleDraftByAccount[accId] ?? {
                    tradeFocus: acc?.tradeRole ?? "",
                    openingHook: "",
                    mainSellingPoint: "",
                  };
                  return (
                    <div key={accId} className="rounded border border-slate-200 bg-slate-50 p-2.5">
                      <p className="text-xs font-medium text-slate-900">
                        {acc?.nickname}（{acc?.city ?? "未填城市"}）
                      </p>
                      <div className="mt-1.5 grid gap-1.5 sm:grid-cols-3">
                        <input
                          type="text"
                          placeholder="工种侧重"
                          value={draft.tradeFocus}
                          onChange={(e) =>
                            setAngleDraftByAccount((prev) => ({
                              ...prev,
                              [accId]: { ...draft, tradeFocus: e.target.value },
                            }))
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        />
                        <input
                          type="text"
                          placeholder="开头切入点"
                          value={draft.openingHook}
                          onChange={(e) =>
                            setAngleDraftByAccount((prev) => ({
                              ...prev,
                              [accId]: { ...draft, openingHook: e.target.value },
                            }))
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        />
                        <input
                          type="text"
                          placeholder="主卖点"
                          value={draft.mainSellingPoint}
                          onChange={(e) =>
                            setAngleDraftByAccount((prev) => ({
                              ...prev,
                              [accId]: { ...draft, mainSellingPoint: e.target.value },
                            }))
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <button
              type="button"
              disabled={busyKey === "batch-create" || !createRefPostId || createAccountIds.length === 0}
              onClick={() => void handleBatchCreateGroup()}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busyKey === "batch-create" ? "创建中..." : "创建同源批量任务组"}
            </button>
          </div>
        </div>
      </section>

      {/* 2. Topic Groups Selector + Active Group Workspace */}
      <div className="grid gap-6 lg:grid-cols-12">
        <aside className="space-y-2 lg:col-span-3">
          <h3 className="text-xs font-semibold tracking-wide text-slate-600 uppercase">
            同源选题组（{groups.length}）
          </h3>
          {groups.length === 0 ? (
            <p className="rounded border border-slate-200 bg-white p-3 text-xs text-slate-500">
              暂无同源选题组。可从上方新建，或在首页候选详情中多选账号生成。
            </p>
          ) : (
            <div className="space-y-2">
              {groups.map((g) => {
                const active = g.topicGroupId === selectedGroupId;
                return (
                  <button
                    key={g.topicGroupId}
                    type="button"
                    onClick={() => setSelectedGroupId(g.topicGroupId)}
                    className={`w-full rounded-lg border p-3 text-left text-xs transition ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-800 hover:bg-slate-50"
                    }`}
                  >
                    <p className="font-medium">
                      {g.referencePost?.title || `同源组 ${g.topicGroupId.slice(0, 8)}`}
                    </p>
                    <p className={`mt-1 text-[11px] ${active ? "text-slate-300" : "text-slate-500"}`}>
                      {g.totalTasks} 篇：{g.accountNicknames.join("、")}
                    </p>
                    <p className={`mt-1 text-[11px] ${active ? "text-slate-300" : "text-slate-500"}`}>
                      待写 {g.statusCounts.pendingCopy} · 编辑 {g.statusCounts.editing} · 待审{" "}
                      {g.statusCounts.pendingReview} · 待发 {g.statusCounts.readyToPublish}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        <div className="space-y-6 lg:col-span-9">
          {!groupDetail ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
              请从左侧选择一个同源选题组。
            </div>
          ) : (
            <>
              {/* Sibling Warnings & Side-by-Side Comparison */}
              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      同源稿件并排对照（{groupDetail.siblings.length} 篇）
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500">
                      共用参考文：{groupDetail.referencePost?.title || "（无关联参考作品）"}
                    </p>
                  </div>
                  <Link
                    href="/review"
                    className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    前往审核定稿页 →
                  </Link>
                </div>

                {groupDetail.siblingWarnings.length > 0 && (
                  <div className="mt-3 space-y-1.5 rounded-md border border-amber-200 bg-amber-50 p-3">
                    <p className="text-xs font-semibold text-amber-900">同源差异化提醒：</p>
                    {groupDetail.siblingWarnings.map((w, idx) => (
                      <p key={idx} className="text-xs text-amber-950">
                        • {w.message}
                      </p>
                    ))}
                  </div>
                )}

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  {groupDetail.siblings.map((sib) => {
                    const badge = STATUS_BADGE[sib.workStatus];
                    return (
                      <article
                        key={sib.taskId}
                        className="flex flex-col justify-between rounded-md border border-slate-200 p-3.5 text-xs"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold text-slate-900">
                              {sib.accountNickname}（{sib.city ?? "—"} · {sib.tradeFocus ?? sib.tradeRole ?? "未填工种"}）
                            </span>
                            <span className={`rounded border px-2 py-0.5 text-[11px] ${badge.cls}`}>
                              {badge.label}
                            </span>
                          </div>

                          <div className="mt-2 space-y-1 rounded bg-slate-50 p-2 text-[11px] text-slate-700">
                            <p>
                              <strong>开头切入：</strong>
                              {sib.openingHook || "（未填）"}
                            </p>
                            <p>
                              <strong>主卖点：</strong>
                              {sib.mainSellingPoint || "（未填）"}
                            </p>
                            {sib.draftBatchToken && (
                              <p className="font-mono text-slate-500">
                                TASK_TOKEN: {sib.draftBatchToken}
                              </p>
                            )}
                          </div>

                          <div className="mt-2.5">
                            <p className="font-medium text-slate-900">
                              {sib.draftTitle || "（尚未回填标题）"}
                            </p>
                            <p className="mt-1 line-clamp-4 whitespace-pre-wrap text-slate-600">
                              {sib.draftBody || "（等待豆包批量回填或单篇写稿）"}
                            </p>
                          </div>

                          {sib.latestBuiltinCheck && (
                            <p className="mt-2 text-[11px] text-slate-500">
                              最近内置检查：{sib.latestBuiltinCheck.status}
                              {sib.latestBuiltinCheck.dupRatio !== null
                                ? ` · 内部重复率 ${(sib.latestBuiltinCheck.dupRatio * 100).toFixed(1)}%`
                                : ""}
                              {!sib.latestBuiltinCheck.isFresh ? "（草稿已改动，需复检）" : ""}
                            </p>
                          )}
                        </div>

                        <div className="mt-3 space-y-2 border-t border-slate-100 pt-2.5">
                          {sib.workStatus === "pending_review" && (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                placeholder="单篇打回理由（如：同工种开头相似，按工种重写）"
                                value={rejectReasonByTask[sib.taskId] ?? ""}
                                onChange={(e) =>
                                  setRejectReasonByTask((prev) => ({
                                    ...prev,
                                    [sib.taskId]: e.target.value,
                                  }))
                                }
                                className="flex-1 rounded border border-slate-300 px-2 py-1 text-xs"
                              />
                              <button
                                type="button"
                                disabled={busyKey === `reject-${sib.taskId}`}
                                onClick={() =>
                                  void handleRejectSingleSibling(sib.taskId, sib.accountNickname)
                                }
                                className="shrink-0 rounded bg-rose-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-rose-800 disabled:opacity-50"
                              >
                                单篇打回
                              </button>
                            </div>
                          )}
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="text-slate-400">rev {sib.draftRevision}</span>
                            <Link href="/tasks" className="font-medium text-sky-700 hover:underline">
                              单篇编辑 →
                            </Link>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </section>

              {/* Batch Doubao Prepare */}
              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
                <h3 className="text-sm font-semibold text-slate-900">
                  批量生成豆包指令（每篇唯一 TASK_TOKEN）
                </h3>
                <div className="mt-3 flex flex-wrap items-center gap-3 text-xs">
                  <select
                    value={selectedTemplateId}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="">使用各账号默认写作模板</option>
                    {templates.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busyKey === "batch-prepare" || selectedBatchTaskIds.length === 0}
                    onClick={() => void handleBatchPrepare()}
                    className="rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {busyKey === "batch-prepare"
                      ? "生成中..."
                      : `生成批量指令（${selectedBatchTaskIds.length} 篇）`}
                  </button>
                  {preparedBatch && (
                    <button
                      type="button"
                      onClick={() => void handleCopyPrompt()}
                      className="rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      一键复制批量指令
                    </button>
                  )}
                </div>

                {preparedBatch && (
                  <textarea
                    readOnly
                    rows={8}
                    value={preparedBatch.combinedPrompt}
                    className="mt-3 w-full rounded border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-800"
                  />
                )}
              </section>

              {/* Batch Doubao Output Parse (Out-of-Order + Missing + Manual Pair) & Safe Commit */}
              <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
                <h3 className="text-sm font-semibold text-slate-900">
                  批量粘贴回填（按 TASK_TOKEN 乱序匹配 · 缺篇保留 · 防覆盖）
                </h3>
                <textarea
                  rows={7}
                  value={rawBatchOutput}
                  onChange={(e) => setRawBatchOutput(e.target.value)}
                  placeholder="粘贴豆包一次返回的多篇文案（即使乱序或漏掉某篇，也会严格按 [TASK_TOKEN: xxx] 精准匹配，缺篇保留为待回填）"
                  className="mt-3 w-full rounded border border-slate-300 p-3 font-mono text-xs text-slate-800"
                />
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    disabled={busyKey === "batch-parse" || !rawBatchOutput.trim()}
                    onClick={() => void handleBatchParse()}
                    className="rounded-md border border-slate-900 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {busyKey === "batch-parse" ? "解析中..." : "按标识解析预览"}
                  </button>

                  <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={skipAlreadyPopulated}
                      onChange={(e) => setSkipAlreadyPopulated(e.target.checked)}
                    />
                    <span>跳过已回填成功的任务（缺篇补回填时不覆盖原稿）</span>
                  </label>
                </div>

                {parsePreview && (
                  <div className="mt-4 space-y-4 border-t border-slate-200 pt-4 text-xs">
                    {/* Matched */}
                    <div>
                      <p className="font-semibold text-emerald-800">
                        已按 TASK_TOKEN 匹配（{parsePreview.matched.length} 篇）：
                      </p>
                      <ul className="mt-1.5 space-y-1.5">
                        {parsePreview.matched.map((m) => (
                          <li
                            key={m.taskId}
                            className="rounded border border-emerald-200 bg-emerald-50/60 p-2.5"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-slate-900">
                                第 {m.blockIndex + 1} 块 → {m.accountNickname}（{m.batchToken}）
                              </span>
                              {m.alreadyPopulated && (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-900">
                                  已有正文（勾选保护将跳过）
                                </span>
                              )}
                            </div>
                            <p className="mt-1 text-slate-700">标题：{m.title || "（空）"}</p>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {/* Missing Tasks */}
                    {parsePreview.missingTasks.length > 0 && (
                      <div>
                        <p className="font-semibold text-amber-800">
                          缺篇保留为待回填（{parsePreview.missingTasks.length} 篇，不会误覆盖）：
                        </p>
                        <ul className="mt-1.5 space-y-1">
                          {parsePreview.missingTasks.map((mt) => (
                            <li
                              key={mt.taskId}
                              className="rounded border border-amber-200 bg-amber-50/60 px-3 py-2 text-slate-700"
                            >
                              {mt.accountNickname}（{mt.batchToken || "无令牌"}）
                              {mt.alreadyPopulated ? " · 已有草稿不受影响" : " · 保持待写稿"}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Ambiguous Blocks Manual Pairing */}
                    {parsePreview.ambiguousBlocks.length > 0 && (
                      <div>
                        <p className="font-semibold text-rose-800">
                          无标识 / 冲突输出块（{parsePreview.ambiguousBlocks.length} 块，请人工配对）：
                        </p>
                        <div className="mt-1.5 space-y-2">
                          {parsePreview.ambiguousBlocks.map((amb) => (
                            <div
                              key={amb.block.index}
                              className="rounded border border-rose-200 bg-rose-50/60 p-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-medium text-rose-900">
                                  第 {amb.block.index + 1} 块（原因：{amb.reason}）—{" "}
                                  {amb.block.title || "无标题"}
                                </span>
                                <select
                                  value={manualPairByBlockIndex[amb.block.index] ?? ""}
                                  onChange={(e) =>
                                    setManualPairByBlockIndex((prev) => ({
                                      ...prev,
                                      [amb.block.index]: e.target.value,
                                    }))
                                  }
                                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                                >
                                  <option value="">不导入此块</option>
                                  {groupDetail.siblings.map((sib) => (
                                    <option key={sib.taskId} value={sib.taskId}>
                                      配对给：{sib.accountNickname}（{sib.accountPlatformCode}）
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <p className="mt-1 text-slate-600">{amb.block.rawExcerpt}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={busyKey === "batch-import"}
                      onClick={() => void handleCommitBatchImport()}
                      className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {busyKey === "batch-import" ? "回填中..." : "确认批量回填到对应任务"}
                    </button>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
