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
  ImageSlotListResponseSchema,
  ImportDoubaoCopyResponseSchema,
  type Platform,
  PrepareDoubaoPromptResponseSchema,
  type ReferencePost,
  ReferencePostListResponseSchema,
  SaveTaskDraftResponseSchema,
  type TaskDetail,
  TaskDetailResponseSchema,
  type TaskImageMode,
  type TaskImageSlot,
  TaskListResponseSchema,
  type TaskQuoteState,
  TaskQuoteStateResponseSchema,
  type TaskSummary,
  type TaskWorkStatus,
  TemplateListResponseSchema,
  type TemplateSummary,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import {
  StudioDrawer,
  StudioLightbox,
  StudioPill,
  StudioSegmentTabs,
  type StudioTone,
} from "./StudioPrimitives";
import { XiaohongshuPhonePreview } from "./XiaohongshuPhonePreview";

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

type EditorTab = "copy" | "media" | "quotes" | "versions";

const SLOT_TYPE_LABEL: Record<string, string> = {
  before: "改造前实拍",
  after: "改造后效果",
  collage_cover: "前后对比封面",
  standalone: "实拍案例图",
  quote_generated: "结构化报价卡",
  quote_edited: "精修报价图",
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

function formatWorkStatus(status: TaskWorkStatus): { label: string; tone: StudioTone } {
  switch (status) {
    case "pending_copy":
      return { label: "待写稿", tone: "stone" };
    case "editing":
      return { label: "创作中", tone: "amber" };
    case "pending_review":
      return { label: "待审核", tone: "coral" };
    case "ready_to_publish":
      return { label: "待发布", tone: "emerald" };
    case "completed":
      return { label: "已完成", tone: "ink" };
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

  const [createDrawerOpen, setCreateDrawerOpen] = useState(false);
  const [editorTab, setEditorTab] = useState<EditorTab>("copy");
  const [doubaoOpen, setDoubaoOpen] = useState(false);
  const [refExpanded, setRefExpanded] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; caption: string } | null>(null);

  const [selectedTask, setSelectedTask] = useState<TaskDetail | null>(null);
  const [imageSlots, setImageSlots] = useState<TaskImageSlot[]>([]);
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

  const loadImageSlots = useCallback(async (taskId: string) => {
    const res = await fetch(`/api/tasks/${taskId}/image-slots`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) {
      setImageSlots([]);
      return;
    }
    const parsed = ImageSlotListResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setImageSlots(parsed.data.items);
    }
  }, []);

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

  const openTaskDetail = useCallback(
    async (taskId: string) => {
      setDetailLoading(true);
      setImageSlots([]);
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
          await Promise.all([
            loadCheckRuns(detail.id),
            loadQuoteState(detail.id),
            loadImageSlots(detail.id),
          ]);
        }
      } finally {
        setDetailLoading(false);
      }
    },
    [loadCheckRuns, loadQuoteState, loadImageSlots],
  );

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
        if (parsed.data.items.length > 0) {
          setSelectedTask((current) => {
            if (!current && parsed.data.items[0]) {
              void openTaskDetail(parsed.data.items[0].id);
            }
            return current;
          });
        }
      }
    } finally {
      setListLoading(false);
    }
  }, [platformFilter, accountFilter, statusFilter, searchQuery, openTaskDetail]);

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

  function openCreateDrawer() {
    setConflictState(null);
    setFeedback(null);
    setCreateForm((prev) => ({
      ...EMPTY_CREATE_FORM,
      accountId: prev.accountId || accounts[0]?.id || "",
    }));
    setCreateDrawerOpen(true);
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
      setCreateDrawerOpen(false);
      setSelectedTask(created);
      setImageSlots([]);
      setDraftForm({
        title: created.draft.title,
        body: created.draft.body,
        hashtagsText: created.draft.hashtags.join(" "),
      });
      setEditorTab("copy");
      setFeedback({
        kind: "ok",
        text: `已为「${created.account.nickname}」新建图文笔记，开始创作吧`,
      });
      await Promise.all([loadTasks(), loadCheckRuns(created.id), loadQuoteState(created.id)]);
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
            text: `检测到多端并发修改（本地 rev ${parsedConflict.data.clientRevision} < 服务端 rev ${parsedConflict.data.serverRevision}），内容已自动备份。`,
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
        text: `草稿已保存（rev ${saved.draft.revision}）`,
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
      setDoubaoOpen(true);
      setFeedback({
        kind: "ok",
        text: `已生成豆包指令（${prepared.batchToken}），可复制去豆包生成文案后回填`,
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
        text: `已回填豆包成稿并存为不可变快照 v${imported.version.versionNo}`,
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
        text: `文案检查完成：正文 ${run.charCount ?? 0} 字，内部重复率 ${((run.dupRatio ?? 0) * 100).toFixed(1)}%`,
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
          note: "已复制正文至零客手动复查通过",
        }),
      });
      if (!res.ok) return;
      await loadCheckRuns(selectedTask.id);
      setFeedback({
        kind: "ok",
        text: "已登记本版零客手动复查通过",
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
        text: `已导入账号报价预设（报价版本 v${next.quoteVersion}）`,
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
      setFeedback({ kind: "ok", text: `已新增报价项（报价版本 v${next.quoteVersion}）` });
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
        text: `已更新金额，报价版本递增至 v${next.quoteVersion}`,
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
      setFeedback({ kind: "ok", text: `已删除报价项（报价版本 v${next.quoteVersion}）` });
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
      setFeedback({ kind: "ok", text: `已确认正文与报价版本 v${next.quoteVersion} 一致` });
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
        text: `已保存版本快照 v${created.version.versionNo}`,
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
      setImageSlots([]);
      setDraftForm({
        title: cloned.draft.title,
        body: cloned.draft.body,
        hashtagsText: cloned.draft.hashtags.join(" "),
      });
      setCloneTargetAccountId("");
      setFeedback({
        kind: "ok",
        text: `已将选题复制到「${cloned.account.nickname}」并重拍账号资料快照`,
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
      setImageSlots([]);
      setFeedback({ kind: "ok", text: "任务已软删除（30 天保留期内可审计）" });
      await loadTasks();
    } finally {
      setSaving(false);
    }
  }

  const previewSlides = useMemo(() => {
    if (!selectedTask) return [];
    const slides: { id: string; src: string; label?: string; isCover?: boolean }[] = [];
    const sorted = [...imageSlots].sort((a, b) => a.sortOrder - b.sortOrder);
    for (const slot of sorted) {
      const assetId = slot.selectedAssetId ?? slot.assets[0]?.id;
      if (assetId) {
        slides.push({
          id: slot.id,
          src: `/api/tasks/${selectedTask.id}/media/${assetId}/content`,
          label: SLOT_TYPE_LABEL[slot.slotType] ?? slot.slotType,
          isCover: slot.isCover,
        });
      }
    }
    return slides;
  }, [selectedTask, imageSlots]);

  const parsedHashtags = useMemo(
    () => parseHashtags(draftForm.hashtagsText),
    [draftForm.hashtagsText],
  );

  if (authLoading) {
    return <div className="studio-card p-8 text-sm text-[#7d7267]">正在加载笔记创作台...</div>;
  }

  if (!session) {
    return (
      <div className="studio-card p-8 text-center">
        <p className="text-sm font-medium text-[#231f1c]">请先登录工作台后再进入笔记创作台</p>
        <Link href="/login" className="studio-btn-primary mt-4 inline-block px-5 py-2 text-xs">
          前往登录
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Top Studio Bar */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索标题、选题角度或账号..."
            className="w-56 border px-3.5 py-2 text-xs"
          />
          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value as "" | Platform)}
            className="border px-3 py-2 text-xs"
          >
            <option value="">全部平台</option>
            <option value="xhs">小红书</option>
            <option value="douyin">抖音</option>
          </select>
          <select
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="max-w-44 border px-3 py-2 text-xs"
          >
            <option value="">全部目标账号</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.nickname}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "" | TaskWorkStatus)}
            className="border px-3 py-2 text-xs"
          >
            <option value="">全部状态</option>
            <option value="pending_copy">待写稿</option>
            <option value="editing">创作中</option>
            <option value="pending_review">待审核</option>
            <option value="ready_to_publish">待发布</option>
            <option value="completed">已完成</option>
          </select>
        </div>

        <div className="flex items-center gap-2.5">
          <Link href="/review" className="studio-btn-secondary px-3.5 py-2 text-xs">
            去审稿定稿台
          </Link>
          <button
            type="button"
            onClick={openCreateDrawer}
            className="studio-btn-primary px-4 py-2 text-xs"
          >
            + 新建图文笔记
          </button>
        </div>
      </div>

      {/* 3-Pane Creator Studio: Left Rail + Center Tabbed Editor + Right Live Xiaohongshu Phone */}
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
        {/* Left Task Rail */}
        <aside className="studio-card p-3.5 xl:col-span-3">
          <div className="mb-3 flex items-center justify-between px-1.5">
            <span className="text-xs font-semibold text-[#574d44]">笔记列表（{total}）</span>
            <button
              type="button"
              onClick={() => void loadTasks()}
              className="text-[11px] text-[#8d8176] hover:text-[#231f1c]"
            >
              刷新
            </button>
          </div>

          {listLoading ? (
            <div className="space-y-2.5 p-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-2xl bg-[#f1ebe2]" />
              ))}
            </div>
          ) : tasks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#dfd5c8] p-6 text-center">
              <p className="text-xs font-medium text-[#49413a]">暂无创作中的笔记</p>
              <p className="mt-1 text-[11px] text-[#8d8176]">点击右上角按钮创建第一篇图文</p>
              <button
                type="button"
                onClick={openCreateDrawer}
                className="studio-btn-primary mt-3 px-4 py-1.5 text-xs"
              >
                + 新建图文笔记
              </button>
            </div>
          ) : (
            <ul className="max-h-[760px] space-y-2 overflow-y-auto pr-0.5">
              {tasks.map((task) => {
                const badge = formatWorkStatus(task.workStatus);
                const isSelected = selectedTask?.id === task.id;
                return (
                  <li key={task.id}>
                    <button
                      type="button"
                      onClick={() => void openTaskDetail(task.id)}
                      className={`w-full rounded-2xl border p-3.5 text-left transition ${
                        isSelected
                          ? "border-[#e0533c] bg-[#fff5f2] ring-1 ring-[#e0533c]/25"
                          : "border-[#ece4d9] bg-[#fcfaf7] hover:border-[#dcd1c3] hover:bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <StudioPill tone={badge.tone}>{badge.label}</StudioPill>
                        <span className="font-mono text-[10.5px] text-[#92867a]">
                          r{task.draftRevision}
                        </span>
                      </div>
                      <p className="mt-2 line-clamp-2 text-[13px] font-semibold text-[#231f1c]">
                        {task.draftTitle || task.topicAngle || "未命名图文草稿"}
                      </p>
                      <div className="mt-2 flex items-center justify-between text-[11px] text-[#756a5f]">
                        <span className="truncate">{task.account.nickname}</span>
                        <span className="shrink-0">
                          {task.platform === "xhs" ? "小红书" : "抖音"}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Center Tabbed Studio Workspace */}
        <section className="studio-card p-5 xl:col-span-5">
          {detailLoading ? (
            <div className="py-16 text-center text-sm text-[#7d7267]">正在加载笔记与配图...</div>
          ) : !selectedTask ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <div className="flex gap-2">
                <img
                  src="/demo/living-cream.webp"
                  alt="样板封面"
                  className="h-24 w-18 rounded-xl object-cover shadow-xs"
                />
                <img
                  src="/demo/kitchen-wood.webp"
                  alt="样板封面"
                  className="-mt-2 h-28 w-20 rounded-xl object-cover shadow-sm"
                />
              </div>
              <h3 className="mt-5 text-base font-semibold text-[#231f1c]">
                从左侧选一篇笔记，或开启新创作
              </h3>
              <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#756a5f]">
                左侧撰写标题、正文、话题与报价清单，右侧手机屏将实时呈现小红书 3:4 真实展示效果。
              </p>
              <button
                type="button"
                onClick={openCreateDrawer}
                className="studio-btn-primary mt-5 px-5 py-2.5 text-xs"
              >
                + 新建图文笔记
              </button>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Active Task Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#efe8de] pb-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <StudioPill tone={formatWorkStatus(selectedTask.workStatus).tone}>
                      {formatWorkStatus(selectedTask.workStatus).label}
                    </StudioPill>
                    <span className="text-sm font-semibold text-[#231f1c]">
                      {selectedTask.account.nickname}
                    </span>
                    <span className="font-mono text-[11px] text-[#8d8176]">
                      rev {selectedTask.draft.revision}
                    </span>
                  </div>
                  <p className="mt-1 truncate text-xs text-[#756a5f]">
                    {selectedTask.topicAngle || "自由创作选题"} · 更新于{" "}
                    {new Date(selectedTask.draft.updatedAt).toLocaleTimeString("zh-CN", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleDeleteTask()}
                  className="rounded-xl border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50"
                >
                  删除
                </button>
              </div>

              {/* Clean Segmented Studio Tabs */}
              <StudioSegmentTabs
                items={[
                  { id: "copy", label: "文案" },
                  { id: "media", label: "配图", count: previewSlides.length },
                  { id: "quotes", label: "报价与核验", count: quoteState?.items.length ?? 0 },
                  { id: "versions", label: "版本", count: selectedTask.versions.length },
                ]}
                active={editorTab}
                onChange={setEditorTab}
                className="w-full"
              />

              {feedback ? (
                <div
                  className={`rounded-2xl border px-4 py-2.5 text-xs font-medium ${
                    feedback.kind === "ok"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                      : "border-rose-200 bg-rose-50 text-rose-900"
                  }`}
                >
                  {feedback.text}
                </div>
              ) : null}

              {conflictState ? (
                <div className="space-y-2 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-900">
                  <p className="font-semibold">
                    检测到多端并发保存冲突（服务端 rev {conflictState.serverRevision}），已自动备份
                  </p>
                  <div className="flex flex-wrap gap-2">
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
                      className="studio-btn-secondary px-3 py-1.5 text-xs"
                    >
                      采用服务端最新
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveDraft(conflictState.serverRevision)}
                      className="rounded-xl bg-rose-700 px-3 py-1.5 text-xs font-medium text-white"
                    >
                      用当前内容覆盖保存
                    </button>
                  </div>
                </div>
              ) : null}

              {/* TAB 1: Copywriting & Doubao Handoff */}
              {editorTab === "copy" ? (
                <div className="space-y-4">
                  {/* Collapsible Reference & Doubao Quick Strips */}
                  <div className="flex flex-wrap gap-2">
                    {selectedTask.reference ? (
                      <button
                        type="button"
                        onClick={() => setRefExpanded((v) => !v)}
                        className="rounded-xl border border-[#e6ddd0] bg-[#faf7f2] px-3 py-1.5 text-xs font-medium text-[#574d44] hover:bg-[#f2ece3]"
                      >
                        {refExpanded ? "收起参考原文 ▲" : `对照参考原文：${selectedTask.reference.title.slice(0, 14)}... ▼`}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setDoubaoOpen((v) => !v)}
                      className="rounded-xl border border-[#f2d3cb] bg-[#fdf2ef] px-3 py-1.5 text-xs font-medium text-[#c44530] hover:bg-[#fbe7e1]"
                    >
                      {doubaoOpen ? "收起豆包写稿助手 ▲" : "✨ 豆包写稿指令助手 ▼"}
                    </button>
                  </div>

                  {refExpanded && selectedTask.reference ? (
                    <div className="rounded-2xl border border-[#e8dfd3] bg-[#fcfaf7] p-4 text-xs">
                      <p className="font-semibold text-[#231f1c]">
                        {selectedTask.reference.lockedTitle ?? selectedTask.reference.title}
                      </p>
                      <p className="mt-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap leading-relaxed text-[#6b6158]">
                        {selectedTask.reference.lockedBody ?? "（参考作品暂无正文）"}
                      </p>
                    </div>
                  ) : null}

                  {doubaoOpen ? (
                    <div className="space-y-3 rounded-2xl border border-[#f2d3cb] bg-[#fff8f6] p-4 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={selectedTemplateId}
                          onChange={(e) => setSelectedTemplateId(e.target.value)}
                          className="min-w-44 flex-1 border bg-white px-2.5 py-1.5 text-xs"
                        >
                          <option value="">默认写稿模板</option>
                          {writingTemplates
                            .filter(
                              (t) =>
                                t.isGlobal || t.boundAccountIds.includes(selectedTask.accountId),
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
                          className="studio-btn-primary px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          生成指令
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
                                  text: "已复制豆包指令，去豆包生成后粘贴回下方正文框即可",
                                });
                              }
                            }}
                            className="studio-btn-secondary px-3 py-1.5 text-xs"
                          >
                            复制指令
                          </button>
                        ) : null}
                      </div>
                      {selectedTask.draft.doubaoPromptRendered ? (
                        <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-xl border border-[#f0dfd4] bg-white p-3 font-mono text-[11px] text-[#574d44]">
                          {selectedTask.draft.doubaoPromptRendered}
                        </pre>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Main Copy Form */}
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-[#4f463e]">笔记标题</label>
                      <span className="font-mono text-[11px] text-[#92867a]">
                        {draftForm.title.length}/20 建议字数
                      </span>
                    </div>
                    <input
                      type="text"
                      value={draftForm.title}
                      onChange={(e) => setDraftForm({ ...draftForm, title: e.target.value })}
                      placeholder="写一个有点击欲的装修标题，如：108平奶油风客厅实拍，全包清单透明分享"
                      className="mt-1.5 w-full border px-3.5 py-2.5 text-sm font-medium text-[#231f1c]"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-medium text-[#4f463e]">笔记正文</label>
                      <span className="font-mono text-[11px] text-[#92867a]">
                        {draftForm.body.length} 字
                      </span>
                    </div>
                    <textarea
                      rows={10}
                      value={draftForm.body}
                      onChange={(e) => setDraftForm({ ...draftForm, body: e.target.value })}
                      placeholder="分段记录装修亮点、避坑经验和工艺细节，右侧手机屏会同步预览排版效果..."
                      className="mt-1.5 w-full border px-3.5 py-3 text-sm leading-relaxed text-[#231f1c]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#4f463e]">
                      话题标签（空格或逗号分隔）
                    </label>
                    <input
                      type="text"
                      value={draftForm.hashtagsText}
                      onChange={(e) => setDraftForm({ ...draftForm, hashtagsText: e.target.value })}
                      placeholder="奶油风装修 全屋定制 装修避坑 客厅设计"
                      className="mt-1.5 w-full border px-3.5 py-2 text-sm"
                    />
                    {parsedHashtags.length > 0 ? (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {parsedHashtags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full bg-[#f0f4fa] px-2.5 py-0.5 text-[11px] font-medium text-[#2f5b96]"
                          >
                            #{tag.replace(/^#+/, "")}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 border-t border-[#efe8de] pt-4">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSaveDraft()}
                      className="studio-btn-primary px-5 py-2.5 text-xs disabled:opacity-50"
                    >
                      {saving ? "保存中..." : "保存草稿"}
                    </button>
                    <button
                      type="button"
                      disabled={saving || !draftForm.title.trim() || !draftForm.body.trim()}
                      onClick={() => void handleImportDoubaoCopy()}
                      className="studio-btn-secondary px-3.5 py-2.5 text-xs disabled:opacity-40"
                    >
                      标记为豆包成稿
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleCreateCheckpoint()}
                      className="studio-btn-secondary px-3.5 py-2.5 text-xs disabled:opacity-50"
                    >
                      存里程碑快照
                    </button>
                  </div>
                </div>
              ) : null}

              {/* TAB 2: 3:4 Media Gallery */}
              {editorTab === "media" ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-[#6b6158]">
                      当前按序配图 <strong>{previewSlides.length}</strong> 张，右侧手机屏同步轮播预览
                    </p>
                    <button
                      type="button"
                      onClick={() => void loadImageSlots(selectedTask.id)}
                      className="studio-btn-secondary px-3 py-1.5 text-xs"
                    >
                      刷新图位
                    </button>
                  </div>

                  {imageSlots.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[#ded5c8] bg-[#fcfaf7] p-8 text-center text-xs text-[#756a5f]">
                      当前任务还没有配置图位或实拍/生图素材。
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3.5">
                      {[...imageSlots]
                        .sort((a, b) => a.sortOrder - b.sortOrder)
                        .map((slot, idx) => {
                          const assetId = slot.selectedAssetId ?? slot.assets[0]?.id;
                          const imgUrl = assetId
                            ? `/api/tasks/${selectedTask.id}/media/${assetId}/content`
                            : null;
                          return (
                            <div
                              key={slot.id}
                              className="overflow-hidden rounded-2xl border border-[#e6ddd0] bg-[#fcfaf7]"
                            >
                              {imgUrl ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightboxImage({
                                      src: imgUrl,
                                      caption: `第 ${idx + 1} 张 · ${SLOT_TYPE_LABEL[slot.slotType] ?? slot.slotType}`,
                                    })
                                  }
                                  className="group relative block aspect-[3/4] w-full overflow-hidden bg-[#efe8de]"
                                >
                                  <img
                                    src={imgUrl}
                                    alt={slot.slotType}
                                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                                  />
                                  <span className="absolute top-2 left-2 rounded-full bg-black/55 px-2 py-0.5 font-mono text-[10px] text-white">
                                    #{idx + 1}
                                  </span>
                                  {slot.isCover ? (
                                    <span className="absolute top-2 right-2 rounded-full bg-[#e0533c] px-2 py-0.5 text-[10px] font-medium text-white">
                                      封面
                                    </span>
                                  ) : null}
                                </button>
                              ) : (
                                <div className="flex aspect-[3/4] items-center justify-center bg-[#f3ede5] text-xs text-[#92867a]">
                                  待选图位 #{idx + 1}
                                </div>
                              )}
                              <div className="flex items-center justify-between px-3 py-2 text-[11px]">
                                <span className="font-medium text-[#3d352e]">
                                  {SLOT_TYPE_LABEL[slot.slotType] ?? slot.slotType}
                                </span>
                                {slot.needsRecheck ? (
                                  <StudioPill tone="rose">待核对</StudioPill>
                                ) : (
                                  <span className="text-[#8d8176]">已就绪</span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}
                </div>
              ) : null}

              {/* TAB 3: Quotes & Copy Compliance Checks */}
              {editorTab === "quotes" ? (
                <div className="space-y-5 text-xs">
                  {/* Built-in & Lingke Check */}
                  <div className="space-y-3 rounded-2xl border border-[#e8dfd3] bg-[#fcfaf7] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-semibold text-[#231f1c]">
                        文案合规与查重检查
                      </h4>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleRunBuiltinCheck()}
                          className="rounded-xl bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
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
                          className="studio-btn-secondary px-3 py-1.5 text-xs disabled:opacity-50"
                        >
                          复制并记零客通过
                        </button>
                      </div>
                    </div>

                    {checkRuns.length === 0 ? (
                      <p className="text-[#7d7267]">
                        保存草稿后点击「运行内置检查」，自动核验字数、风险词与内部重复率。
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {checkRuns.slice(0, 4).map((run) => (
                          <li
                            key={run.id}
                            className="rounded-xl border border-[#e6ddd0] bg-white p-3"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <StudioPill tone="ink">
                                  {run.checkType === "builtin" ? "内置检查" : "零客复查"}
                                </StudioPill>
                                <StudioPill
                                  tone={
                                    run.isStale
                                      ? "stone"
                                      : run.status === "blocked"
                                        ? "rose"
                                        : run.status === "warn"
                                          ? "amber"
                                          : "emerald"
                                  }
                                >
                                  {run.isStale ? "已过期" : run.status}
                                </StudioPill>
                              </div>
                              <span className="font-mono text-[10.5px] text-[#92867a]">
                                {new Date(run.createdAt).toLocaleTimeString("zh-CN")}
                              </span>
                            </div>
                            {run.checkType === "builtin" ? (
                              <p className="mt-2 text-[#49413a]">
                                正文 <strong>{run.charCount ?? 0}</strong> 字 · 风险词{" "}
                                <strong>{run.riskHits.length}</strong> · 重复率{" "}
                                <strong>{((run.dupRatio ?? 0) * 100).toFixed(1)}%</strong>
                              </p>
                            ) : (
                              <p className="mt-1.5 text-[#574d44]">
                                {run.sanitizedResult.manualNote || "已通过零客手动复查"}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  {/* Quote Sheet */}
                  {quoteState ? (
                    <div className="space-y-3 rounded-2xl border border-[#e8dfd3] bg-[#fcfaf7] p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h4 className="text-xs font-semibold text-[#231f1c]">
                            本篇报价明细（V{quoteState.quoteVersion}）
                          </h4>
                          {quoteState.isCopyQuoteStale ? (
                            <StudioPill tone="amber">待核价</StudioPill>
                          ) : quoteState.items.length > 0 ? (
                            <StudioPill tone="emerald">已核价</StudioPill>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {quoteState.accountPresets.length > 0 ? (
                            <button
                              type="button"
                              disabled={saving}
                              onClick={() => void handleImportQuotePresets()}
                              className="studio-btn-secondary px-2.5 py-1 text-[11px]"
                            >
                              导入预设
                            </button>
                          ) : null}
                          {quoteState.items.length > 0 ? (
                            <button
                              type="button"
                              disabled={saving || quoteState.unfilledAmountCount > 0}
                              onClick={() => void handleVerifyCopyQuotes()}
                              className="studio-btn-primary px-3 py-1 text-[11px] disabled:opacity-40"
                            >
                              确认正文核价
                            </button>
                          ) : null}
                        </div>
                      </div>

                      {quoteState.items.length > 0 ? (
                        <ul className="divide-y divide-[#efe8de] rounded-xl border border-[#e6ddd0] bg-white">
                          {quoteState.items.map((item) => (
                            <li
                              key={item.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
                            >
                              <div className="min-w-0">
                                <span className="font-medium text-[#231f1c]">{item.itemName}</span>
                                <span className="ml-1 text-[#8d8176]">({item.unit})</span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingAmounts[item.id] ?? ""}
                                  onChange={(e) =>
                                    setEditingAmounts({
                                      ...editingAmounts,
                                      [item.id]: e.target.value,
                                    })
                                  }
                                  placeholder="金额"
                                  className="w-20 border px-2 py-1 font-mono text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={saving}
                                  onClick={() => void handleSaveQuoteItemAmount(item.id)}
                                  className="studio-btn-secondary px-2 py-1 text-[11px]"
                                >
                                  存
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
                        <p className="text-[#8d8176]">当前无报价项（纯干货/无价笔记）。</p>
                      )}

                      <form
                        onSubmit={(e) => void handleAddQuoteItem(e)}
                        className="grid grid-cols-12 gap-2"
                      >
                        <input
                          type="text"
                          required
                          value={newQuoteName}
                          onChange={(e) => setNewQuoteName(e.target.value)}
                          placeholder="报价项目名"
                          className="col-span-4 border bg-white px-2.5 py-1.5 text-xs"
                        />
                        <input
                          type="text"
                          value={newQuoteAmount}
                          onChange={(e) => setNewQuoteAmount(e.target.value)}
                          placeholder="金额"
                          className="col-span-3 border bg-white px-2.5 py-1.5 font-mono text-xs"
                        />
                        <input
                          type="text"
                          required
                          value={newQuoteUnit}
                          onChange={(e) => setNewQuoteUnit(e.target.value)}
                          placeholder="单位"
                          className="col-span-3 border bg-white px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="submit"
                          disabled={saving}
                          className="studio-btn-primary col-span-2 py-1.5 text-xs"
                        >
                          +加
                        </button>
                      </form>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* TAB 4: Versions & Cross-account Clone */}
              {editorTab === "versions" ? (
                <div className="space-y-4 text-xs">
                  <div className="rounded-2xl border border-[#e8dfd3] bg-[#fcfaf7] p-4">
                    <p className="font-semibold text-[#231f1c]">换账号复用同一选题</p>
                    <p className="mt-0.5 text-[11px] text-[#7d7267]">
                      保留选题角度与参考来源，自动按新账号重拍人设快照并开启独立草稿
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <select
                        value={cloneTargetAccountId}
                        onChange={(e) => setCloneTargetAccountId(e.target.value)}
                        className="min-w-44 flex-1 border bg-white px-3 py-2 text-xs"
                      >
                        <option value="">选择目标账号...</option>
                        {accounts
                          .filter((a) => a.id !== selectedTask.accountId)
                          .map((acc) => (
                            <option key={acc.id} value={acc.id}>
                              [{acc.platform === "xhs" ? "小红书" : "抖音"}] {acc.nickname}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        disabled={saving || !cloneTargetAccountId}
                        onClick={() => void handleCloneTask()}
                        className="studio-btn-primary px-4 py-2 text-xs disabled:opacity-40"
                      >
                        复制到该账号
                      </button>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <p className="font-semibold text-[#574d44]">
                      不可变历史版本（共 {selectedTask.versions.length} 版）
                    </p>
                    {selectedTask.versions.length === 0 ? (
                      <p className="rounded-2xl border border-dashed border-[#ded5c8] p-5 text-center text-[#8d8176]">
                        尚无快照版本，可在「文案与豆包」页点击「存里程碑快照」。
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {selectedTask.versions.map((ver) => (
                          <li
                            key={ver.id}
                            className="rounded-2xl border border-[#e6ddd0] bg-[#fcfaf7] p-3.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <StudioPill tone={ver.isCurrent ? "emerald" : "ink"}>
                                  v{ver.versionNo}
                                </StudioPill>
                                <StudioPill tone="stone">
                                  {formatVersionKind(ver.versionKind)}
                                </StudioPill>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setDraftForm({
                                    title: ver.title,
                                    body: ver.body,
                                    hashtagsText: ver.hashtags.join(" "),
                                  });
                                  setEditorTab("copy");
                                }}
                                className="studio-btn-secondary px-2.5 py-1 text-[11px]"
                              >
                                载入编辑
                              </button>
                            </div>
                            <p className="mt-2 font-medium text-[#231f1c]">
                              {ver.title || "（无标题）"}
                            </p>
                            <p className="mt-1 line-clamp-2 text-[#6b6158]">{ver.body}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </section>

        {/* Right Sticky Live Xiaohongshu Phone Preview */}
        <aside className="xl:sticky xl:top-6 xl:col-span-4">
          <XiaohongshuPhonePreview
            accountNickname={selectedTask?.account.nickname ?? "匠图样板间"}
            accountCode={selectedTask?.account.platformAccountCode}
            cityLabel={selectedTask?.accountProfileSnapshot?.city || "上海"}
            platform={selectedTask?.platform === "douyin" ? "douyin" : "xiaohongshu"}
            title={draftForm.title}
            body={draftForm.body}
            hashtags={parsedHashtags}
            slides={previewSlides}
            quoteSummary={
              quoteState?.items.map(
                (q) => `${q.itemName}${q.amount ? `：${q.amount}${q.unit}` : ""}`,
              ) ?? []
            }
            dateLabel={selectedTask ? "实时预览" : "编辑同步"}
          />
        </aside>
      </div>

      {/* Create New Note Drawer */}
      <StudioDrawer
        open={createDrawerOpen}
        onClose={() => setCreateDrawerOpen(false)}
        title="新建图文笔记"
        subtitle="选择目标发布账号与可选爆款参考，系统自动快照当前账号人设与风格定位。"
        size="lg"
      >
        {accounts.length === 0 ? (
          <div className="rounded-2xl border border-[#f1dab0] bg-[#fef6e7] p-5 text-xs text-[#8a5110]">
            请先前往{" "}
            <Link href="/accounts" className="font-semibold underline">
              账号资料卡
            </Link>{" "}
            创建至少一个发布账号。
          </div>
        ) : (
          <form onSubmit={(e) => void handleCreateTask(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">目标发帖账号 *</label>
                <select
                  required
                  value={createForm.accountId}
                  onChange={(e) => setCreateForm({ ...createForm, accountId: e.target.value })}
                  className="mt-1.5 w-full border px-3 py-2 text-sm"
                >
                  <option value="">请选择账号</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      [{acc.platform === "xhs" ? "小红书" : "抖音"}] {acc.nickname}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">配图结构</label>
                <select
                  value={createForm.imageMode}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, imageMode: e.target.value as TaskImageMode })
                  }
                  className="mt-1.5 w-full border px-3 py-2 text-sm"
                >
                  <option value="before_after">改造前后对比图</option>
                  <option value="standalone">实拍 / 案例独立组图</option>
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#4f463e]">
                关联爆款参考（可选，支持跨账号复用）
              </label>
              <select
                value={createForm.referencePostId}
                onChange={(e) => setCreateForm({ ...createForm, referencePostId: e.target.value })}
                className="mt-1.5 w-full border px-3 py-2 text-sm"
              >
                <option value="">原创选题（不关联参考）</option>
                {refPosts.map((post) => (
                  <option key={post.id} value={post.id}>
                    [{post.platform === "xhs" ? "小红书" : "抖音"}] {post.title} —{" "}
                    {post.account.nickname}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#4f463e]">选题角度</label>
              <input
                type="text"
                value={createForm.topicAngle}
                onChange={(e) => setCreateForm({ ...createForm, topicAngle: e.target.value })}
                placeholder="如：108平奶油风客厅实拍，拆解无主灯吊顶和预算分配"
                className="mt-1.5 w-full border px-3.5 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">开头切入点</label>
                <input
                  type="text"
                  value={createForm.openingHook}
                  onChange={(e) => setCreateForm({ ...createForm, openingHook: e.target.value })}
                  placeholder="如：客厅显大的秘诀不是砸墙..."
                  className="mt-1.5 w-full border px-3.5 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">核心卖点</label>
                <input
                  type="text"
                  value={createForm.mainSellingPoint}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, mainSellingPoint: e.target.value })
                  }
                  placeholder="如：自有老师傅施工 + 透明清单零增项"
                  className="mt-1.5 w-full border px-3.5 py-2 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">
                  本篇已确认事实（每行一条）
                </label>
                <textarea
                  rows={3}
                  value={createForm.confirmedFactsText}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, confirmedFactsText: e.target.value })
                  }
                  placeholder={"套内面积 96㎡\n实木复合人字拼地板"}
                  className="mt-1.5 w-full border px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">
                  必须保留信息（每行一条）
                </label>
                <textarea
                  rows={3}
                  value={createForm.mustKeepItemsText}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, mustKeepItemsText: e.target.value })
                  }
                  placeholder={"闭水试验 48 小时验收\n免费上门量房出平面方案"}
                  className="mt-1.5 w-full border px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setCreateDrawerOpen(false)}
                className="studio-btn-secondary px-4 py-2 text-xs"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={saving}
                className="studio-btn-primary px-5 py-2 text-xs disabled:opacity-50"
              >
                {saving ? "创建中..." : "创建并进入创作台"}
              </button>
            </div>
          </form>
        )}
      </StudioDrawer>

      <StudioLightbox
        src={lightboxImage?.src ?? null}
        caption={lightboxImage?.caption}
        onClose={() => setLightboxImage(null)}
      />
    </div>
  );
}
