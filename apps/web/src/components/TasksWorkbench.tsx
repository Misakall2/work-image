"use client";

import {
  type Account,
  AccountListResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  type CheckRun,
  CheckRunListResponseSchema,
  CheckRunResponseSchema,
  type CopyVersionKind,
  CreateTaskCopyVersionResponseSchema,
  type DraftRevisionConflictError,
  DraftRevisionConflictErrorSchema,
  GenericApiErrorSchema,
  ImportDoubaoCopyResponseSchema,
  type Platform,
  PrepareDoubaoPromptResponseSchema,
  type ReferencePost,
  ReferencePostListResponseSchema,
  SaveTaskDraftResponseSchema,
  type TaskDetail,
  TaskDetailResponseSchema,
  type TaskImageMode,
  TaskListResponseSchema,
  type TaskQuoteState,
  TaskQuoteStateResponseSchema,
  type TaskSummary,
  type TaskWorkStatus,
  TemplateListResponseSchema,
  type TemplateSummary,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";

interface CreateTaskFormState {
  accountId: string;
  referencePostId: string;
  imageMode: TaskImageMode;
  topicAngle: string;
  tradeFocus: string;
  openingHook: string;
  mainSellingPoint: string;
  confirmedFactsText: string;
  mustKeepItemsText: string;
}

interface DraftEditorState {
  title: string;
  body: string;
  hashtagsText: string;
}

const EMPTY_CREATE_FORM: CreateTaskFormState = {
  accountId: "",
  referencePostId: "",
  imageMode: "before_after",
  topicAngle: "",
  tradeFocus: "",
  openingHook: "",
  mainSellingPoint: "",
  confirmedFactsText: "",
  mustKeepItemsText: "",
};

function splitLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseHashtags(text: string): string[] {
  return text
    .split(/[\s,，#]+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

function formatWorkStatus(status: TaskWorkStatus): { label: string; cls: string } {
  switch (status) {
    case "pending_copy":
      return { label: "待写稿", cls: "bg-slate-100 text-slate-700" };
    case "editing":
      return { label: "编辑中", cls: "bg-sky-50 text-sky-800 border-sky-200" };
    case "pending_review":
      return { label: "待审核", cls: "bg-amber-50 text-amber-800 border-amber-200" };
    case "ready_to_publish":
      return { label: "待发布", cls: "bg-emerald-50 text-emerald-800 border-emerald-200" };
    case "completed":
      return { label: "已完成", cls: "bg-emerald-100 text-emerald-900 border-emerald-300" };
  }
}

function formatVersionKind(kind: CopyVersionKind): string {
  switch (kind) {
    case "manual_checkpoint":
      return "手动快照";
    case "conflict_backup":
      return "并发冲突备份";
    case "doubao_import":
      return "豆包回填";
    case "submitted_review":
      return "送审版本";
    case "released":
      return "已定稿";
  }
}

export function TasksWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [refPosts, setRefPosts] = useState<ReferencePost[]>([]);
  const [writingTemplates, setWritingTemplates] = useState<TemplateSummary[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState<"" | Platform>("");
  const [accountFilter, setAccountFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | TaskWorkStatus>("");

  const [selectedTask, setSelectedTask] = useState<TaskDetail | null>(null);
  const [checkRuns, setCheckRuns] = useState<CheckRun[]>([]);
  const [quoteState, setQuoteState] = useState<TaskQuoteState | null>(null);
  const [newQuoteName, setNewQuoteName] = useState("");
  const [newQuoteUnit, setNewQuoteUnit] = useState("元/平");
  const [newQuoteAmount, setNewQuoteAmount] = useState("");
  const [newQuoteScope, setNewQuoteScope] = useState("");
  const [editingAmounts, setEditingAmounts] = useState<Record<string, string>>({});
  const [detailLoading, setDetailLoading] = useState(false);

  const [createForm, setCreateForm] = useState<CreateTaskFormState>(EMPTY_CREATE_FORM);
  const [draftForm, setDraftForm] = useState<DraftEditorState>({
    title: "",
    body: "",
    hashtagsText: "",
  });
  const [cloneTargetAccountId, setCloneTargetAccountId] = useState("");
  const [conflictState, setConflictState] = useState<DraftRevisionConflictError | null>(null);

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadReferenceData = useCallback(async () => {
    const [accRes, refRes, tplRes] = await Promise.all([
      fetch("/api/accounts?page=1&pageSize=100", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/reference-posts?page=1&pageSize=100", {
        credentials: "same-origin",
        cache: "no-store",
      }),
      fetch("/api/templates?kind=writing&page=1&pageSize=100", {
        credentials: "same-origin",
        cache: "no-store",
      }),
    ]);

    if (accRes.ok) {
      const parsed = AccountListResponseSchema.safeParse(await accRes.json());
      if (parsed.success) {
        setAccounts(parsed.data.items);
        setCreateForm((prev) =>
          prev.accountId || parsed.data.items.length === 0
            ? prev
            : { ...prev, accountId: parsed.data.items[0]?.id ?? "" },
        );
      }
    }
    if (refRes.ok) {
      const parsed = ReferencePostListResponseSchema.safeParse(await refRes.json());
      if (parsed.success) {
        setRefPosts(parsed.data.items);
      }
    }
    if (tplRes.ok) {
      const parsed = TemplateListResponseSchema.safeParse(await tplRes.json());
      if (parsed.success) {
        setWritingTemplates(parsed.data.items);
      }
    }
  }, []);

  const loadTasks = useCallback(async () => {
    setListLoading(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "50" });
      if (platformFilter) params.set("platform", platformFilter);
      if (accountFilter) params.set("accountId", accountFilter);
      if (statusFilter) params.set("workStatus", statusFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());

      const res = await fetch(`/api/tasks?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const parsed = TaskListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setTasks(parsed.data.items);
        setTotal(parsed.data.pagination.total);
      }
    } finally {
      setListLoading(false);
    }
  }, [platformFilter, accountFilter, statusFilter, searchQuery]);

  const loadCheckRuns = useCallback(async (taskId: string) => {
    const res = await fetch(`/api/tasks/${taskId}/checks`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = CheckRunListResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setCheckRuns(parsed.data.items);
    }
  }, []);

  const loadQuoteState = useCallback(async (taskId: string) => {
    const res = await fetch(`/api/tasks/${taskId}/quotes`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = TaskQuoteStateResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setQuoteState(parsed.data.quoteState);
      const map: Record<string, string> = {};
      for (const item of parsed.data.quoteState.items) {
        map[item.id] = item.amount ?? "";
      }
      setEditingAmounts(map);
    }
  }, []);

  const openTaskDetail = useCallback(async (taskId: string) => {
    setDetailLoading(true);
    setConflictState(null);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${taskId}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const parsed = TaskDetailResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        const detail = parsed.data.task;
        setSelectedTask(detail);
        setDraftForm({
          title: detail.draft.title,
          body: detail.draft.body,
          hashtagsText: detail.draft.hashtags.join(" "),
        });
        await Promise.all([loadCheckRuns(detail.id), loadQuoteState(detail.id)]);
      }
    } finally {
      setDetailLoading(false);
    }
  }, [loadCheckRuns, loadQuoteState]);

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
      void loadReferenceData();
      void loadTasks();
    }
  }, [session, loadReferenceData, loadTasks]);

  function startCreateMode() {
    setSelectedTask(null);
    setConflictState(null);
    setFeedback(null);
    setCreateForm((prev) => ({
      ...EMPTY_CREATE_FORM,
      accountId: prev.accountId || accounts[0]?.id || "",
    }));
  }

  async function handleCreateTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken) return;
    setSaving(true);
    setFeedback(null);

    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          accountId: createForm.accountId,
          referencePostId: createForm.referencePostId || null,
          imageMode: createForm.imageMode,
          topicAngle: createForm.topicAngle.trim() || null,
          tradeFocus: createForm.tradeFocus.trim() || null,
          openingHook: createForm.openingHook.trim() || null,
          mainSellingPoint: createForm.mainSellingPoint.trim() || null,
          confirmedFacts: splitLines(createForm.confirmedFactsText),
          mustKeepItems: splitLines(createForm.mustKeepItemsText),
        }),
      });

      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "创建任务失败" });
        return;
      }

      const created = TaskDetailResponseSchema.parse(body).task;
      setSelectedTask(created);
      setDraftForm({
        title: created.draft.title,
        body: created.draft.body,
        hashtagsText: created.draft.hashtags.join(" "),
      });
      setFeedback({
        kind: "ok",
        text: `已为「${created.account.nickname}」创建任务并快照当前账号默认资料（草稿 rev 1）`,
      });
      await loadTasks();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，创建任务失败" });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveDraft(overrideRevision?: number) {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);

    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/draft`, {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          expectedRevision: overrideRevision ?? selectedTask.draft.revision,
          title: draftForm.title,
          body: draftForm.body,
          hashtags: parseHashtags(draftForm.hashtagsText),
        }),
      });

      const body: unknown = await res.json();
      if (res.status === 409) {
        const parsedConflict = DraftRevisionConflictErrorSchema.safeParse(body);
        if (parsedConflict.success) {
          setConflictState(parsedConflict.data);
          setFeedback({
            kind: "err",
            text: `检测到多端并发冲突（本地 rev ${parsedConflict.data.clientRevision} < 服务端 rev ${parsedConflict.data.serverRevision}）：您刚写的内容已自动存为冲突备份，请在下方比对处理。`,
          });
          await openTaskDetail(selectedTask.id);
          return;
        }
      }

      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "保存草稿失败" });
        return;
      }

      const saved = SaveTaskDraftResponseSchema.parse(body);
      setConflictState(null);
      setSelectedTask((prev) =>
        prev
          ? {
              ...prev,
              workStatus: saved.taskWorkStatus,
              draft: saved.draft,
              draftTitle: saved.draft.title,
              draftRevision: saved.draft.revision,
              draftUpdatedAt: saved.draft.updatedAt,
            }
          : prev,
      );
      setFeedback({
        kind: "ok",
        text: `草稿已保存（rev ${saved.draft.revision} · SHA-256 ${saved.draft.contentHash.slice(0, 10)}...）`,
      });
      await Promise.all([loadTasks(), loadCheckRuns(selectedTask.id)]);
    } catch {
      setFeedback({ kind: "err", text: "网络异常，保存草稿失败" });
    } finally {
      setSaving(false);
    }
  }

  async function handlePrepareDoubaoPrompt() {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/doubao/prepare`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          templateId: selectedTemplateId || null,
        }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "生成豆包指令失败" });
        return;
      }
      const prepared = PrepareDoubaoPromptResponseSchema.parse(body);
      setSelectedTask((prev) => (prev ? { ...prev, draft: prepared.draft } : prev));
      setFeedback({
        kind: "ok",
        text: `已生成并持久化豆包指令（标识 ${prepared.batchToken}），可复制去豆包写稿，刷新页面自动保留。`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleImportDoubaoCopy() {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/doubao/import`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          expectedRevision: selectedTask.draft.revision,
          title: draftForm.title.trim(),
          body: draftForm.body.trim(),
          hashtags: parseHashtags(draftForm.hashtagsText),
        }),
      });
      const body: unknown = await res.json();
      if (res.status === 409) {
        const parsedConflict = DraftRevisionConflictErrorSchema.safeParse(body);
        if (parsedConflict.success) {
          setConflictState(parsedConflict.data);
          setFeedback({
            kind: "err",
            text: `回填时检测到多端冲突（rev ${parsedConflict.data.clientRevision} < ${parsedConflict.data.serverRevision}），回填内容已存为 conflict_backup。`,
          });
          await openTaskDetail(selectedTask.id);
          return;
        }
      }
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "回填豆包成稿失败" });
        return;
      }
      const imported = ImportDoubaoCopyResponseSchema.parse(body);
      setConflictState(null);
      await openTaskDetail(selectedTask.id);
      setFeedback({
        kind: "ok",
        text: `已回填豆包成稿并生成不可变快照 v${imported.version.versionNo}（doubao_import）`,
      });
      await loadTasks();
    } finally {
      setSaving(false);
    }
  }

  async function handleRunBuiltinCheck() {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/checks/builtin`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ charLimit: 900 }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "运行内置检查失败" });
        return;
      }
      const run = CheckRunResponseSchema.parse(body).checkRun;
      await loadCheckRuns(selectedTask.id);
      setFeedback({
        kind: run.status === "blocked" ? "err" : "ok",
        text: `内置检查完成（状态：${run.status}，正文 ${run.charCount ?? 0} 字，重复率 ${((run.dupRatio ?? 0) * 100).toFixed(1)}%）`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleRecordLingkeManual() {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/checks/lingke-manual`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          status: "passed",
          note: "已复制正文至零客手动复查通过（ADR-0001 降级路径）",
        }),
      });
      if (!res.ok) return;
      await loadCheckRuns(selectedTask.id);
      setFeedback({
        kind: "ok",
        text: "已记录本版零客手动复查通过（强绑定当前正文 content_hash，后续改字自动失效）",
      });
    } finally {
      setSaving(false);
    }
  }

  function syncQuoteResponse(next: TaskQuoteState) {
    setQuoteState(next);
    const map: Record<string, string> = {};
    for (const item of next.items) {
      map[item.id] = item.amount ?? "";
    }
    setEditingAmounts(map);
  }

  async function handleImportQuotePresets() {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/quotes/import-presets`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({}),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "导入预设失败" });
        return;
      }
      const next = TaskQuoteStateResponseSchema.parse(body).quoteState;
      syncQuoteResponse(next);
      setFeedback({
        kind: "ok",
        text: `已导入账号报价预设（金额强制为空，报价版本升至 v${next.quoteVersion}）`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleAddQuoteItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/quotes/items`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          itemName: newQuoteName.trim(),
          unit: newQuoteUnit.trim(),
          amount: newQuoteAmount.trim() || null,
          scopeNote: newQuoteScope.trim() || null,
        }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "新增报价项失败" });
        return;
      }
      const next = TaskQuoteStateResponseSchema.parse(body).quoteState;
      syncQuoteResponse(next);
      setNewQuoteName("");
      setNewQuoteAmount("");
      setNewQuoteScope("");
      setFeedback({ kind: "ok", text: `已新增报价项，报价版本递增至 v${next.quoteVersion}` });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveQuoteItemAmount(itemId: string) {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const rawAmount = (editingAmounts[itemId] ?? "").trim();
      const res = await fetch(`/api/tasks/${selectedTask.id}/quotes/items/${itemId}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ amount: rawAmount || null }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "更新报价金额失败" });
        return;
      }
      const next = TaskQuoteStateResponseSchema.parse(body).quoteState;
      syncQuoteResponse(next);
      setFeedback({
        kind: "ok",
        text: `已更新金额，报价版本递增至 v${next.quoteVersion}（既有核价与涉价图已自动标为待复核）`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteQuoteItem(itemId: string) {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/quotes/items/${itemId}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "x-csrf-token": csrfToken },
      });
      if (!res.ok) return;
      const next = TaskQuoteStateResponseSchema.parse(await res.json()).quoteState;
      syncQuoteResponse(next);
      setFeedback({ kind: "ok", text: `已删除报价项，报价版本递增至 v${next.quoteVersion}` });
    } finally {
      setSaving(false);
    }
  }

  async function handleVerifyCopyQuotes() {
    if (!csrfToken || !selectedTask || !quoteState) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/quotes/verify-copy`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ expectedQuoteVersion: quoteState.quoteVersion }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "核价确认失败" });
        return;
      }
      const next = TaskQuoteStateResponseSchema.parse(body).quoteState;
      syncQuoteResponse(next);
      setFeedback({ kind: "ok", text: `已确认本篇正文与报价版本 v${next.quoteVersion} 一致` });
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateCheckpoint() {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/versions`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ versionKind: "manual_checkpoint" }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "保存版本快照失败" });
        return;
      }
      const created = CreateTaskCopyVersionResponseSchema.parse(body);
      setSelectedTask((prev) => (prev ? { ...prev, versions: created.versions } : prev));
      setFeedback({
        kind: "ok",
        text: `已保存不可变手动快照 v${created.version.versionNo}（SHA-256 ${created.version.contentHash.slice(0, 10)}...）`,
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleCloneTask() {
    if (!csrfToken || !selectedTask || !cloneTargetAccountId) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}/clone`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ targetAccountId: cloneTargetAccountId }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "复制选题失败" });
        return;
      }
      const cloned = TaskDetailResponseSchema.parse(body).task;
      setSelectedTask(cloned);
      setDraftForm({
        title: cloned.draft.title,
        body: cloned.draft.body,
        hashtagsText: cloned.draft.hashtags.join(" "),
      });
      setCloneTargetAccountId("");
      setFeedback({
        kind: "ok",
        text: `已将选题复制到「${cloned.account.nickname}」（共享 topicGroupId，已按新账号重拍资料快照并重置空白草稿）`,
      });
      await loadTasks();
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteTask() {
    if (!csrfToken || !selectedTask) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTask.id}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "x-csrf-token": csrfToken },
      });
      if (!res.ok) return;
      setSelectedTask(null);
      setFeedback({ kind: "ok", text: "任务已软删除（30 天保留期内可审计）" });
      await loadTasks();
    } finally {
      setSaving(false);
    }
  }

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在校验登录会话...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        <p className="font-medium">请先登录私人工作台后再管理图文任务与草稿。</p>
        <Link
          href="/login"
          className="mt-4 inline-block rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          前往登录页
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <section className="space-y-4 lg:col-span-5">
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white p-3.5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="按选题 / 草稿标题 / 账号筛选"
            className="min-w-40 flex-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
          />
          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value as "" | Platform)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-xs"
          >
            <option value="">全部平台</option>
            <option value="xhs">小红书</option>
            <option value="douyin">抖音</option>
          </select>
          <select
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="max-w-40 rounded-md border border-slate-300 px-2 py-1.5 text-xs"
          >
            <option value="">全部账号</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.nickname} ({acc.platformAccountCode})
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "" | TaskWorkStatus)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-xs"
          >
            <option value="">全部状态</option>
            <option value="pending_copy">待写稿</option>
            <option value="editing">编辑中</option>
            <option value="pending_review">待审核</option>
            <option value="ready_to_publish">待发布</option>
            <option value="completed">已完成</option>
          </select>
          <button
            type="button"
            onClick={startCreateMode}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            + 新建任务
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 text-xs text-slate-500">
            <span>进行中任务（共 {total} 篇）</span>
            <span>设备：{session.device.deviceName}</span>
          </div>
          {listLoading ? (
            <p className="p-6 text-sm text-slate-500">加载中...</p>
          ) : tasks.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">
              暂无任务。请在右侧选择目标账号（可选关联任意自有参考作品）创建首篇图文任务。
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {tasks.map((task) => {
                const badge = formatWorkStatus(task.workStatus);
                const isSelected = selectedTask?.id === task.id;
                return (
                  <li
                    key={task.id}
                    className={`px-4 py-3.5 ${isSelected ? "bg-slate-50" : "hover:bg-slate-50/60"}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                            {task.platform === "xhs" ? "小红书" : "抖音"}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                            rev {task.draftRevision}
                          </span>
                        </div>
                        <p className="truncate font-medium text-slate-900">
                          {task.draftTitle || task.topicAngle || "（未命名草稿）"}
                        </p>
                        <p className="text-xs text-slate-600">
                          目标号：{task.account.nickname}
                          <span className="ml-1 font-mono text-[11px] text-slate-500">
                            ({task.account.platformAccountCode})
                          </span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void openTaskDetail(task.id)}
                        className="shrink-0 rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-white"
                      >
                        打开编辑
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
        {detailLoading ? (
          <p className="text-sm text-slate-500">正在加载任务与双层草稿...</p>
        ) : selectedTask ? (
          <div className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-medium text-white">
                    {selectedTask.platform === "xhs" ? "小红书" : "抖音"}
                  </span>
                  <h2 className="text-base font-semibold text-slate-900">
                    {selectedTask.account.nickname}
                  </h2>
                  <span className="font-mono text-xs text-slate-500">
                    号: {selectedTask.account.platformAccountCode}
                  </span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                    rev {selectedTask.draft.revision}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-500">
                  选题角度：{selectedTask.topicAngle || "未填写"} · 最后保存：
                  {new Date(selectedTask.draft.updatedAt).toLocaleString("zh-CN")}
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={startCreateMode}
                  className="rounded border border-slate-300 px-2.5 py-1 text-slate-700 hover:bg-slate-50"
                >
                  新建任务
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleDeleteTask()}
                  className="rounded border border-rose-200 px-2.5 py-1 text-rose-700 hover:bg-rose-50"
                >
                  软删除
                </button>
              </div>
            </div>

            {selectedTask.reference ? (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3.5 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-800">
                    参考作品原文（跨账号/跨平台可复用 · 来源：{selectedTask.reference.accountNickname}{" "}
                    / {selectedTask.reference.accountCode}）
                  </span>
                  {selectedTask.reference.lockedRevisionNo ? (
                    <span className="rounded bg-slate-200 px-1.5 py-0.5 font-mono text-[11px] text-slate-700">
                      锁定修订 v{selectedTask.reference.lockedRevisionNo}
                    </span>
                  ) : (
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800">
                      参考文暂无正文
                    </span>
                  )}
                </div>
                <p className="mt-1.5 font-medium text-slate-900">
                  {selectedTask.reference.lockedTitle ?? selectedTask.reference.title}
                </p>
                {selectedTask.reference.lockedBody ? (
                  <p className="mt-1 whitespace-pre-wrap text-slate-600">
                    {selectedTask.reference.lockedBody}
                  </p>
                ) : null}
              </div>
            ) : null}

            {selectedTask.accountProfileSnapshot ? (
              <div className="rounded-md border border-slate-100 bg-slate-50/50 p-3 text-xs text-slate-600">
                <span className="font-medium text-slate-700">建任务时账号资料快照：</span>
                {[
                  selectedTask.accountProfileSnapshot.city,
                  selectedTask.accountProfileSnapshot.tradeRole,
                  selectedTask.accountProfileSnapshot.defaultTone,
                ]
                  .filter(Boolean)
                  .join(" · ") || "仅基础昵称与平台号"}
              </div>
            ) : null}

            <div className="space-y-2.5 rounded-md border border-indigo-200 bg-indigo-50/30 p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-slate-900">豆包写稿指令交接（P1B-04）</span>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={selectedTemplateId}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                  >
                    <option value="">默认写稿模板（账号默认 / 内置 PRD 5.1）</option>
                    {writingTemplates
                      .filter(
                        (t) => t.isGlobal || t.boundAccountIds.includes(selectedTask.accountId),
                      )
                      .map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name} (v{tpl.latestVersionNo})
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handlePrepareDoubaoPrompt()}
                    className="rounded bg-indigo-700 px-3 py-1 font-medium text-white hover:bg-indigo-800 disabled:opacity-50"
                  >
                    准备豆包指令
                  </button>
                  {selectedTask.draft.doubaoPromptRendered ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedTask.draft.doubaoPromptRendered) {
                          void navigator.clipboard?.writeText(
                            selectedTask.draft.doubaoPromptRendered,
                          );
                          setFeedback({
                            kind: "ok",
                            text: "已复制豆包指令到剪贴板，可前往豆包写稿后粘贴回下方编辑框。",
                          });
                        }
                      }}
                      className="rounded border border-indigo-300 bg-white px-2.5 py-1 font-medium text-indigo-800 hover:bg-indigo-50"
                    >
                      复制指令
                    </button>
                  ) : null}
                </div>
              </div>
              {selectedTask.draft.doubaoPromptRendered ? (
                <div className="space-y-1">
                  {selectedTask.draft.batchToken ? (
                    <p className="font-mono text-[11px] text-indigo-800">
                      任务标识：{selectedTask.draft.batchToken}
                    </p>
                  ) : null}
                  <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-indigo-100 bg-white p-2.5 font-mono text-[11px] text-slate-700">
                    {selectedTask.draft.doubaoPromptRendered}
                  </pre>
                </div>
              ) : (
                <p className="text-slate-500">
                  点击「准备豆包指令」将按账号快照、本篇事实与锁定参考文渲染完整指令并持久化保存。
                </p>
              )}
            </div>

            {conflictState ? (
              <div className="space-y-2 rounded-md border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-900">
                <p className="font-semibold">
                  检测到双端乐观锁冲突（409 DRAFT_REVISION_CONFLICT · 服务端 rev{" "}
                  {conflictState.serverRevision}）
                </p>
                <p>
                  您刚才提交的正文已自动保存为冲突备份版本（ID：
                  <span className="font-mono">{conflictState.conflictBackupVersionId}</span>
                  ），不会丢失。
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setDraftForm({
                        title: conflictState.serverDraft.title,
                        body: conflictState.serverDraft.body,
                        hashtagsText: conflictState.serverDraft.hashtags.join(" "),
                      });
                      setConflictState(null);
                    }}
                    className="rounded bg-white px-2.5 py-1 font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50"
                  >
                    采用服务端最新 rev {conflictState.serverRevision}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveDraft(conflictState.serverRevision)}
                    className="rounded bg-rose-700 px-2.5 py-1 font-medium text-white hover:bg-rose-800"
                  >
                    仍以当前编辑框内容保存为 rev {conflictState.serverRevision + 1}
                  </button>
                </div>
              </div>
            ) : null}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">成稿标题</label>
                <input
                  type="text"
                  value={draftForm.title}
                  onChange={(e) => setDraftForm({ ...draftForm, title: e.target.value })}
                  placeholder="输入或粘回笔记标题"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">成稿正文</label>
                <textarea
                  rows={8}
                  value={draftForm.body}
                  onChange={(e) => setDraftForm({ ...draftForm, body: e.target.value })}
                  placeholder="在此编写或粘回豆包成稿，保存时自动计算 SHA-256 内容哈希并校验乐观锁 revision..."
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  话题标签（空格或逗号分隔）
                </label>
                <input
                  type="text"
                  value={draftForm.hashtagsText}
                  onChange={(e) => setDraftForm({ ...draftForm, hashtagsText: e.target.value })}
                  placeholder="如：贵阳装修 老房卫生间改造 瓦工贴砖"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>

              {feedback ? (
                <p
                  className={`rounded border px-3 py-2 text-xs ${
                    feedback.kind === "ok"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-rose-200 bg-rose-50 text-rose-800"
                  }`}
                >
                  {feedback.text}
                </p>
              ) : null}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveDraft()}
                  className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {saving ? "保存中..." : `保存草稿（基于 rev ${selectedTask.draft.revision}）`}
                </button>
                <button
                  type="button"
                  disabled={saving || !draftForm.title.trim() || !draftForm.body.trim()}
                  onClick={() => void handleImportDoubaoCopy()}
                  className="rounded-md bg-indigo-700 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-800 disabled:opacity-40"
                >
                  回填为豆包成稿快照
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleCreateCheckpoint()}
                  className="rounded-md border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
                >
                  生成不可变版本快照
                </button>
              </div>
            </div>

            <div className="space-y-3 border-t border-slate-100 pt-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-slate-900">
                  内置文案检查与零客复查（P1C-01 · 强绑定 content_hash）
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleRunBuiltinCheck()}
                    className="rounded bg-emerald-700 px-3 py-1 font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                  >
                    运行内置检查
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      void navigator.clipboard?.writeText(selectedTask.draft.body);
                      void handleRecordLingkeManual();
                    }}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    复制正文并记零客手动通过
                  </button>
                  <Link href="/rules" className="text-slate-500 underline hover:text-slate-900">
                    维护风险词表
                  </Link>
                </div>
              </div>
              {checkRuns.length === 0 ? (
                <p className="text-slate-500">
                  尚无检查记录。保存草稿后点击「运行内置检查」查看字数、待填、风险词与 5% 查重报告。
                </p>
              ) : (
                <ul className="space-y-2">
                  {checkRuns.slice(0, 5).map((run) => (
                    <li
                      key={run.id}
                      className={`rounded border p-3 ${
                        run.isStale
                          ? "border-slate-200 bg-slate-50/70 opacity-75"
                          : run.status === "blocked"
                            ? "border-rose-300 bg-rose-50/40"
                            : run.status === "warn"
                              ? "border-amber-300 bg-amber-50/40"
                              : "border-emerald-300 bg-emerald-50/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-white">
                            {run.checkType === "builtin" ? "内置检查" : "零客手动复查"}
                          </span>
                          <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] ring-1 ring-slate-200">
                            {run.status}
                          </span>
                          {run.isStale ? (
                            <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[11px] font-medium text-rose-800">
                              已过期（正文已改动，需重查）
                            </span>
                          ) : (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">
                              匹配当前版本
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-400">
                          {new Date(run.createdAt).toLocaleString("zh-CN")}
                        </span>
                      </div>
                      {run.checkType === "builtin" ? (
                        <div className="mt-2 space-y-1 text-slate-700">
                          <p>
                            正文可见字数：<strong>{run.charCount ?? 0}</strong> /{" "}
                            {run.sanitizedResult.charLimit ?? 900} · 待填命中：
                            <strong>{run.placeholderHits.length}</strong> · 风险词命中：
                            <strong>{run.riskHits.length}</strong> · 内部并集重复率：
                            <strong>
                              {run.dupNumerator ?? 0}/{run.dupDenominator ?? 0}（
                              {((run.dupRatio ?? 0) * 100).toFixed(1)}%）
                            </strong>
                          </p>
                          {run.placeholderHits.length > 0 ? (
                            <p className="text-rose-700">
                              待填定位：{run.placeholderHits.map((h) => h.sentence).join("；")}
                            </p>
                          ) : null}
                          {run.riskHits.length > 0 ? (
                            <p className="text-rose-700">
                              风险词：
                              {run.riskHits
                                .map(
                                  (h) =>
                                    `[${h.severity === "must_fix" ? "必改" : "语境"}] ${h.word}（${h.reason}）`,
                                )
                                .join("；")}
                            </p>
                          ) : null}
                          {run.dupMatches.length > 0 ? (
                            <p className="text-amber-800">
                              重合片段：
                              {run.dupMatches
                                .slice(0, 3)
                                .map((m) => `「${m.matchedText}」← ${m.sourceTitle}`)
                                .join("；")}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <p className="mt-1.5 text-slate-600">
                          {run.sanitizedResult.manualNote || "零客手动复查已登记"}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {quoteState ? (
              <div className="space-y-3 border-t border-slate-100 pt-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="text-sm font-medium text-slate-900">
                      本篇报价明细与版本联动（P1C-02）
                    </h3>
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-white">
                      quote v{quoteState.quoteVersion}
                    </span>
                    {quoteState.isCopyQuoteStale ? (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                        正文待核价
                      </span>
                    ) : quoteState.items.length > 0 ? (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">
                        正文已核价 v{quoteState.quoteVerifiedVersion}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {quoteState.accountPresets.length > 0 ? (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleImportQuotePresets()}
                        className="rounded border border-slate-300 bg-white px-2.5 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                      >
                        导入账号预设（空金额起步）
                      </button>
                    ) : null}
                    {quoteState.items.length > 0 ? (
                      <button
                        type="button"
                        disabled={saving || quoteState.unfilledAmountCount > 0}
                        onClick={() => void handleVerifyCopyQuotes()}
                        className="rounded bg-slate-900 px-2.5 py-1 font-medium text-white hover:bg-slate-800 disabled:opacity-40"
                      >
                        确认正文与 v{quoteState.quoteVersion} 一致
                      </button>
                    ) : null}
                  </div>
                </div>

                {quoteState.staleQuoteSlots.length > 0 ? (
                  <p className="rounded border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900">
                    检测到 {quoteState.staleQuoteSlots.length}{" "}
                    张涉价图片落后于当前报价版本 v{quoteState.quoteVersion}
                    ，已自动标记需复核（未涉价空间底图不受影响）。
                  </p>
                ) : null}

                {quoteState.items.length > 0 ? (
                  <ul className="divide-y divide-slate-100 rounded border border-slate-200">
                    {quoteState.items.map((item) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900">{item.itemName}</span>
                          <span className="ml-1.5 text-slate-500">({item.unit})</span>
                          {item.scopeNote ? (
                            <span className="ml-1.5 text-slate-400">· {item.scopeNote}</span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={editingAmounts[item.id] ?? ""}
                            onChange={(e) =>
                              setEditingAmounts({ ...editingAmounts, [item.id]: e.target.value })
                            }
                            placeholder="待填金额"
                            className="w-24 rounded border border-slate-300 px-2 py-1 font-mono text-xs"
                          />
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleSaveQuoteItemAmount(item.id)}
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50"
                          >
                            保存
                          </button>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleDeleteQuoteItem(item.id)}
                            className="text-rose-600 hover:underline"
                          >
                            删
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-slate-500">
                    当前无报价项（无价稿）。如需报价，可导入账号预设（金额为空）或在下方新增项目。
                  </p>
                )}

                <form
                  onSubmit={(e) => void handleAddQuoteItem(e)}
                  className="grid grid-cols-12 gap-2 rounded bg-slate-50 p-2.5"
                >
                  <input
                    type="text"
                    required
                    value={newQuoteName}
                    onChange={(e) => setNewQuoteName(e.target.value)}
                    placeholder="项目名（如卫生间贴砖）"
                    className="col-span-4 rounded border border-slate-300 bg-white px-2 py-1"
                  />
                  <input
                    type="text"
                    value={newQuoteAmount}
                    onChange={(e) => setNewQuoteAmount(e.target.value)}
                    placeholder="金额（可空）"
                    className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                  />
                  <input
                    type="text"
                    required
                    value={newQuoteUnit}
                    onChange={(e) => setNewQuoteUnit(e.target.value)}
                    placeholder="单位"
                    className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1"
                  />
                  <input
                    type="text"
                    value={newQuoteScope}
                    onChange={(e) => setNewQuoteScope(e.target.value)}
                    placeholder="范围说明"
                    className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1"
                  />
                  <button
                    type="submit"
                    disabled={saving}
                    className="col-span-2 rounded bg-slate-800 px-2 py-1 font-medium text-white hover:bg-slate-700"
                  >
                    + 新增
                  </button>
                </form>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-4 text-xs">
              <span className="font-medium text-slate-700">换账号复用同一选题：</span>
              <select
                value={cloneTargetAccountId}
                onChange={(e) => setCloneTargetAccountId(e.target.value)}
                className="rounded border border-slate-300 px-2 py-1 text-xs"
              >
                <option value="">选择目标账号（可跨平台）</option>
                {accounts
                  .filter((a) => a.id !== selectedTask.accountId)
                  .map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      [{acc.platform === "xhs" ? "小红书" : "抖音"}] {acc.nickname} (
                      {acc.platformAccountCode})
                    </option>
                  ))}
              </select>
              <button
                type="button"
                disabled={saving || !cloneTargetAccountId}
                onClick={() => void handleCloneTask()}
                className="rounded bg-slate-800 px-3 py-1 font-medium text-white hover:bg-slate-700 disabled:opacity-40"
              >
                复制到该账号
              </button>
            </div>

            <div className="space-y-2 border-t border-slate-100 pt-4">
              <h3 className="text-sm font-medium text-slate-900">
                不可变文案版本快照与冲突备份（共 {selectedTask.versions.length} 版）
              </h3>
              {selectedTask.versions.length === 0 ? (
                <p className="text-xs text-slate-500">
                  尚无版本快照。高频保存仅更新草稿表；需要里程碑留档时点击「生成不可变版本快照」。
                </p>
              ) : (
                <ul className="space-y-2">
                  {selectedTask.versions.map((ver) => (
                    <li
                      key={ver.id}
                      className={`rounded border p-3 text-xs ${
                        ver.versionKind === "conflict_backup"
                          ? "border-amber-200 bg-amber-50/40"
                          : ver.isCurrent
                            ? "border-emerald-300 bg-emerald-50/40"
                            : "border-slate-200 bg-slate-50/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-white">
                            v{ver.versionNo}
                          </span>
                          <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[11px] text-slate-700">
                            {formatVersionKind(ver.versionKind)}
                          </span>
                          {ver.isCurrent ? (
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">
                              当前基准版
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setDraftForm({
                              title: ver.title,
                              body: ver.body,
                              hashtagsText: ver.hashtags.join(" "),
                            })
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50"
                        >
                          载入到编辑框
                        </button>
                      </div>
                      <p className="mt-1.5 font-medium text-slate-800">
                        {ver.title || "（无标题）"}
                      </p>
                      <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-slate-600">
                        {ver.body}
                      </p>
                      <p className="mt-1.5 font-mono text-[10px] text-slate-400">
                        SHA-256: {ver.contentHash}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="text-base font-medium text-slate-900">创建新图文任务</h2>
              <p className="mt-1 text-xs text-slate-500">
                为目标账号创建任务并快照当前账号默认资料；支持复用同一运营者下跨账号、跨平台的参考作品。
              </p>
            </div>

            {accounts.length === 0 ? (
              <div className="rounded border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                请先在{" "}
                <Link href="/accounts" className="font-medium underline">
                  账号资料卡
                </Link>{" "}
                创建至少一个目标发帖账号。
              </div>
            ) : (
              <form onSubmit={(e) => void handleCreateTask(e)} className="space-y-3 text-sm">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">目标发帖账号 *</label>
                    <select
                      required
                      value={createForm.accountId}
                      onChange={(e) => setCreateForm({ ...createForm, accountId: e.target.value })}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                    >
                      <option value="">请选择目标账号</option>
                      {accounts.map((acc) => (
                        <option key={acc.id} value={acc.id}>
                          [{acc.platform === "xhs" ? "小红书" : "抖音"}] {acc.nickname} (
                          {acc.platformAccountCode})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">配图模式</label>
                    <select
                      value={createForm.imageMode}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, imageMode: e.target.value as TaskImageMode })
                      }
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                    >
                      <option value="before_after">前后对比图 (before_after)</option>
                      <option value="standalone">独立工地/细节图 (standalone)</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    关联参考作品（可选；支持跨账号/跨平台复用，自动锁定当前正文修订版）
                  </label>
                  <select
                    value={createForm.referencePostId}
                    onChange={(e) =>
                      setCreateForm({ ...createForm, referencePostId: e.target.value })
                    }
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                  >
                    <option value="">不关联参考作品（原创选题）</option>
                    {refPosts.map((post) => (
                      <option key={post.id} value={post.id}>
                        [{post.platform === "xhs" ? "小红书" : "抖音"}] {post.title} —{" "}
                        {post.account.nickname} (v{post.revisionCount})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">选题角度</label>
                  <input
                    type="text"
                    value={createForm.topicAngle}
                    onChange={(e) => setCreateForm({ ...createForm, topicAngle: e.target.value })}
                    placeholder="如：从工长视角拆解老房卫生间砸墙贴砖避坑"
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">开头切入点</label>
                    <input
                      type="text"
                      value={createForm.openingHook}
                      onChange={(e) => setCreateForm({ ...createForm, openingHook: e.target.value })}
                      placeholder="如：别只问贴砖多少钱一平..."
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">核心卖点</label>
                    <input
                      type="text"
                      value={createForm.mainSellingPoint}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, mainSellingPoint: e.target.value })
                      }
                      placeholder="如：基层拉毛验收 + 48小时闭水"
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      本篇已确认事实（每行一条）
                    </label>
                    <textarea
                      rows={3}
                      value={createForm.confirmedFactsText}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, confirmedFactsText: e.target.value })
                      }
                      placeholder={"原始墙面空鼓已铲到红砖层\n闭水试验48小时"}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      必须保留信息（每行一条）
                    </label>
                    <textarea
                      rows={3}
                      value={createForm.mustKeepItemsText}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, mustKeepItemsText: e.target.value })
                      }
                      placeholder={"贴砖前先敲墙验收基层\n不转包自有固定瓦工"}
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>

                {feedback ? (
                  <p
                    className={`rounded border px-3 py-2 text-xs ${
                      feedback.kind === "ok"
                        ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                        : "border-rose-200 bg-rose-50 text-rose-800"
                    }`}
                  >
                    {feedback.text}
                  </p>
                ) : null}

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {saving ? "创建中..." : "创建图文任务并初始化草稿"}
                </button>
              </form>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
