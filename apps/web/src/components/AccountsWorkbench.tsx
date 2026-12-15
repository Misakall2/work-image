"use client";

import {
  type Account,
  type AccountImportCommitResponse,
  AccountImportCommitResponseSchema,
  type AccountImportPreviewResponse,
  AccountImportPreviewResponseSchema,
  AccountListResponseSchema,
  AccountResponseSchema,
  type AccountsSummary,
  AccountsSummaryResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
  type Platform,
  type ProfileBackfillResponse,
  ProfileBackfillResponseSchema,
  type ProfileBindStatus,
  type QuotePreset,
  UpdatePostingListResponseSchema,
} from "@work-image/shared";
import Link from "next/link";
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useState } from "react";
import { StudioPill, StudioSegmentTabs } from "./StudioPrimitives";

type WorkbenchTab = "list" | "import" | "backfill" | "manual";

interface AccountFormState {
  platform: Platform;
  nickname: string;
  platformAccountCode: string;
  profileUrl: string;
  isMyPostingAccount: boolean;
  city: string;
  tradeRole: string;
  publicTitle: string;
  serviceArea: string;
  defaultTone: string;
  teamAdvantagesText: string;
  quotePresetsText: string;
}

const EMPTY_FORM: AccountFormState = {
  platform: "xhs",
  nickname: "",
  platformAccountCode: "",
  profileUrl: "",
  isMyPostingAccount: true,
  city: "",
  tradeRole: "",
  publicTitle: "",
  serviceArea: "",
  defaultTone: "",
  teamAdvantagesText: "",
  quotePresetsText: "",
};

function parseQuotePresetsLines(text: string): QuotePreset[] {
  const presets: QuotePreset[] = [];
  for (const rawLine of text.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/[|｜,，]/).map((p) => p.trim());
    const itemName = parts[0] ?? "";
    const unit = parts[1] || "元/项";
    const scopeNote = parts[2] || undefined;
    if (itemName) {
      presets.push(scopeNote ? { itemName, unit, scopeNote } : { itemName, unit });
    }
  }
  return presets;
}

function formatQuotePresetsLines(presets: QuotePreset[]): string {
  return presets
    .map((p) =>
      p.scopeNote ? `${p.itemName} | ${p.unit} | ${p.scopeNote}` : `${p.itemName} | ${p.unit}`,
    )
    .join("\n");
}

function accountToForm(account: Account): AccountFormState {
  return {
    platform: account.platform,
    nickname: account.nickname,
    platformAccountCode: account.platformAccountCode,
    profileUrl: account.profileUrl ?? "",
    isMyPostingAccount: account.isMyPostingAccount,
    city: account.city ?? "",
    tradeRole: account.tradeRole ?? "",
    publicTitle: account.publicTitle ?? "",
    serviceArea: account.serviceArea ?? "",
    defaultTone: account.defaultTone ?? "",
    teamAdvantagesText: account.teamAdvantages.join("\n"),
    quotePresetsText: formatQuotePresetsLines(account.defaultQuotePresets),
  };
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const IMPORT_ACTION_LABEL: Record<string, { text: string; cls: string }> = {
  create: { text: "新增", cls: "bg-emerald-50 text-emerald-700" },
  update: { text: "重导更新", cls: "bg-sky-50 text-sky-700" },
  duplicate_in_file: { text: "表内重复", cls: "bg-amber-50 text-amber-800" },
  invalid: { text: "校验失败", cls: "bg-rose-50 text-rose-700" },
};

const BACKFILL_STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  ready_to_bind: { text: "可绑定", cls: "bg-emerald-50 text-emerald-700" },
  updated: { text: "已绑定", cls: "bg-emerald-100 text-emerald-800" },
  already_same_url: { text: "已是同链", cls: "bg-slate-100 text-slate-600" },
  url_ownership_conflict: { text: "归属冲突", cls: "bg-rose-50 text-rose-700" },
  account_not_found: { text: "无此账号", cls: "bg-amber-50 text-amber-800" },
  invalid_url: { text: "链接无效", cls: "bg-rose-50 text-rose-700" },
  duplicate_in_batch: { text: "批内重复", cls: "bg-amber-50 text-amber-800" },
};

export function AccountsWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<WorkbenchTab>("list");
  const [summary, setSummary] = useState<AccountsSummary>({
    totalCount: 0,
    boundCount: 0,
    pendingProfileCount: 0,
    myPostingCount: 0,
  });

  // List & filters
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState<"" | Platform>("");
  const [bindFilter, setBindFilter] = useState<"" | ProfileBindStatus>("");
  const [postingOnly, setPostingOnly] = useState(false);

  // Batch fixed posting list selection
  const [selectedPostingIds, setSelectedPostingIds] = useState<Set<string>>(new Set());
  const [postingSaving, setPostingSaving] = useState(false);
  const [postingFeedback, setPostingFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );

  // Manual create/edit form
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<AccountFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Batch import state
  const [importPlatform, setImportPlatform] = useState<Platform>("xhs");
  const [importFileName, setImportFileName] = useState<string>("");
  const [importContentBase64, setImportContentBase64] = useState<string>("");
  const [importCsvText, setImportCsvText] = useState<string>("");
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<AccountImportPreviewResponse | null>(null);
  const [importCommit, setImportCommit] = useState<AccountImportCommitResponse | null>(null);
  const [postImportPostingIds, setPostImportPostingIds] = useState<Set<string>>(new Set());

  // Centralized profile URL backfill state
  const [pendingAccounts, setPendingAccounts] = useState<Account[]>([]);
  const [backfillPlatform, setBackfillPlatform] = useState<Platform>("xhs");
  const [backfillText, setBackfillText] = useState<string>("");
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [backfillError, setBackfillError] = useState<string | null>(null);
  const [backfillResult, setBackfillResult] = useState<ProfileBackfillResponse | null>(null);

  const loadSummary = useCallback(async () => {
    const res = await fetch("/api/accounts/summary", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = AccountsSummaryResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setSummary(parsed.data.summary);
    }
  }, []);

  const loadAccounts = useCallback(async () => {
    setListLoading(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "100" });
      if (platformFilter) params.set("platform", platformFilter);
      if (bindFilter) params.set("profileBindStatus", bindFilter);
      if (postingOnly) params.set("isMyPostingAccount", "true");
      if (searchQuery.trim()) params.set("q", searchQuery.trim());

      const res = await fetch(`/api/accounts?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const parsed = AccountListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setAccounts(parsed.data.items);
        setTotal(parsed.data.pagination.total);
        setSelectedPostingIds(
          new Set(parsed.data.items.filter((a) => a.isMyPostingAccount).map((a) => a.id)),
        );
      }
    } finally {
      setListLoading(false);
    }
  }, [platformFilter, bindFilter, postingOnly, searchQuery]);

  const loadPendingAccounts = useCallback(async () => {
    const res = await fetch("/api/accounts?profileBindStatus=pending_profile&page=1&pageSize=100", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = AccountListResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setPendingAccounts(parsed.data.items);
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await Promise.all([loadSummary(), loadAccounts(), loadPendingAccounts()]);
  }, [loadSummary, loadAccounts, loadPendingAccounts]);

  useEffect(() => {
    let active = true;
    async function initAuth() {
      try {
        const res = await fetch("/api/auth/me", {
          credentials: "same-origin",
          cache: "no-store",
        });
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
      void loadAccounts();
      void loadSummary();
      void loadPendingAccounts();
    }
  }, [session, loadAccounts, loadSummary, loadPendingAccounts]);

  function startCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFeedback(null);
    setActiveTab("manual");
  }

  function startEdit(account: Account) {
    setEditingId(account.id);
    setForm(accountToForm(account));
    setFeedback(null);
    setActiveTab("manual");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken) return;
    setSaving(true);
    setFeedback(null);

    const teamAdvantages = form.teamAdvantagesText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const defaultQuotePresets = parseQuotePresetsLines(form.quotePresetsText);

    const basePayload = {
      nickname: form.nickname.trim(),
      platformAccountCode: form.platformAccountCode.trim(),
      profileUrl: form.profileUrl.trim() || null,
      isMyPostingAccount: form.isMyPostingAccount,
      city: form.city.trim() || null,
      tradeRole: form.tradeRole.trim() || null,
      publicTitle: form.publicTitle.trim() || null,
      serviceArea: form.serviceArea.trim() || null,
      defaultTone: form.defaultTone.trim() || null,
      teamAdvantages,
      defaultQuotePresets,
    };

    try {
      const url = editingId ? `/api/accounts/${editingId}` : "/api/accounts";
      const method = editingId ? "PATCH" : "POST";
      const payload = editingId ? basePayload : { ...basePayload, platform: form.platform };

      const res = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify(payload),
      });

      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setFeedback({
          kind: "err",
          text: parsedErr.success ? parsedErr.data.message : "保存账号资料失败，请检查输入",
        });
        return;
      }

      const saved = AccountResponseSchema.parse(body).account;
      setFeedback({
        kind: "ok",
        text: editingId
          ? `已更新账号「${saved.nickname}」（号：${saved.platformAccountCode}）`
          : `已新建账号「${saved.nickname}」（号：${saved.platformAccountCode}）`,
      });
      setEditingId(saved.id);
      setForm(accountToForm(saved));
      await refreshAll();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，保存失败" });
    } finally {
      setSaving(false);
    }
  }

  async function handleSavePostingList(mode: "replace" | "add", ids: string[]) {
    if (!csrfToken) return;
    setPostingSaving(true);
    setPostingFeedback(null);
    try {
      const res = await fetch("/api/accounts/posting-list", {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ mode, accountIds: ids }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setPostingFeedback({
          kind: "err",
          text: parsedErr.success ? parsedErr.data.message : "保存发帖名单失败",
        });
        return;
      }
      const parsed = UpdatePostingListResponseSchema.parse(body);
      setPostingFeedback({
        kind: "ok",
        text: `已保存固定发帖名单：共 ${parsed.myPostingCount} / ${parsed.totalAccountCount} 个号参与默认日发安排`,
      });
      await refreshAll();
    } catch {
      setPostingFeedback({ kind: "err", text: "网络异常，保存固定发帖名单失败" });
    } finally {
      setPostingSaving(false);
    }
  }

  async function handleImportFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const buffer = await file.arrayBuffer();
    setImportFileName(file.name);
    setImportContentBase64(arrayBufferToBase64(buffer));
    setImportCsvText("");
    setImportPreview(null);
    setImportCommit(null);
    setImportError(null);
  }

  function buildImportPayload() {
    if (importContentBase64) {
      return {
        defaultPlatform: importPlatform,
        fileName: importFileName || "accounts.xlsx",
        contentBase64: importContentBase64,
        tryExactProfileMatch: true,
      };
    }
    return {
      defaultPlatform: importPlatform,
      csvText: importCsvText,
      tryExactProfileMatch: true,
    };
  }

  async function handleImportPreview() {
    if (!csrfToken) return;
    setImportBusy(true);
    setImportError(null);
    setImportCommit(null);
    try {
      const res = await fetch("/api/accounts/import/preview", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify(buildImportPayload()),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setImportError(parsedErr.success ? parsedErr.data.message : "解析导入表格失败");
        return;
      }
      setImportPreview(AccountImportPreviewResponseSchema.parse(body));
    } catch {
      setImportError("网络异常，预览失败");
    } finally {
      setImportBusy(false);
    }
  }

  async function handleImportCommit() {
    if (!csrfToken) return;
    setImportBusy(true);
    setImportError(null);
    try {
      const res = await fetch("/api/accounts/import/commit", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify(buildImportPayload()),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setImportError(parsedErr.success ? parsedErr.data.message : "确认导入失败");
        return;
      }
      const parsed = AccountImportCommitResponseSchema.parse(body);
      setImportCommit(parsed);
      setPostImportPostingIds(
        new Set(parsed.accounts.filter((a) => a.isMyPostingAccount).map((a) => a.id)),
      );
      await refreshAll();
    } catch {
      setImportError("网络异常，确认导入失败");
    } finally {
      setImportBusy(false);
    }
  }

  async function handleBackfillAction(action: "preview" | "commit") {
    if (!csrfToken) return;
    setBackfillBusy(true);
    setBackfillError(null);
    try {
      const res = await fetch(`/api/accounts/profile-backfill/${action}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          defaultPlatform: backfillPlatform,
          pasteText: backfillText,
        }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setBackfillError(parsedErr.success ? parsedErr.data.message : "补录主页链接失败");
        return;
      }
      const parsed = ProfileBackfillResponseSchema.parse(body);
      setBackfillResult(parsed);
      if (action === "commit") {
        await refreshAll();
      }
    } catch {
      setBackfillError("网络异常，提交补录失败");
    } finally {
      setBackfillBusy(false);
    }
  }

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在校验登录会话...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        <p className="font-medium">请先登录私人工作台后再管理公司账号库。</p>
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
    <div className="space-y-5">
      {/* Summary KPI cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <button
          type="button"
          onClick={() => {
            setBindFilter("");
            setPostingOnly(false);
            setActiveTab("list");
          }}
          className="rounded-lg border border-slate-200 bg-white p-4 text-left hover:border-slate-300"
        >
          <p className="text-xs text-slate-500">公司账号总数</p>
          <p className="mt-1 text-2xl font-semibold text-slate-900">{summary.totalCount}</p>
        </button>
        <button
          type="button"
          onClick={() => {
            setBindFilter("bound");
            setPostingOnly(false);
            setActiveTab("list");
          }}
          className="rounded-lg border border-slate-200 bg-white p-4 text-left hover:border-slate-300"
        >
          <p className="text-xs text-slate-500">已绑定主页（可巡查）</p>
          <p className="mt-1 text-2xl font-semibold text-emerald-700">{summary.boundCount}</p>
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("backfill")}
          className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 text-left hover:border-amber-300"
        >
          <p className="text-xs text-amber-900">待补主页（点击集中补录）</p>
          <p className="mt-1 text-2xl font-semibold text-amber-800">
            {summary.pendingProfileCount}
          </p>
        </button>
        <button
          type="button"
          onClick={() => {
            setBindFilter("");
            setPostingOnly(true);
            setActiveTab("list");
          }}
          className="rounded-lg border border-sky-200 bg-sky-50/70 p-4 text-left hover:border-sky-300"
        >
          <p className="text-xs text-sky-900">我的固定发帖名单</p>
          <p className="mt-1 text-2xl font-semibold text-sky-800">{summary.myPostingCount}</p>
        </button>
      </div>

      {/* Mode tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <StudioSegmentTabs
          items={[
            { id: "list", label: "账号卡片矩阵", count: summary.totalCount },
            { id: "import", label: "批量导入表格" },
            { id: "backfill", label: "集中补主页", count: summary.pendingProfileCount },
            { id: "manual", label: editingId ? "编辑账号资料" : "+ 新建账号" },
          ]}
          active={activeTab}
          onChange={setActiveTab}
        />
        <button
          type="button"
          onClick={startCreate}
          className="studio-btn-primary px-4 py-2 text-xs"
        >
          + 新增账号资料卡
        </button>
      </div>

      {/* TAB 1: Company Account List + Fixed Posting List Batch Selection */}
      {activeTab === "list" ? (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-white p-4">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="按昵称 / 小红书号 / 城市 / 工种筛选"
              className="min-w-48 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
            />
            <select
              value={platformFilter}
              onChange={(e) => setPlatformFilter(e.target.value as "" | Platform)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
            >
              <option value="">全部平台</option>
              <option value="xhs">小红书</option>
              <option value="douyin">抖音</option>
            </select>
            <select
              value={bindFilter}
              onChange={(e) => setBindFilter(e.target.value as "" | ProfileBindStatus)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
            >
              <option value="">全部主页状态</option>
              <option value="bound">已绑主页</option>
              <option value="pending_profile">待补主页</option>
            </select>
            <label className="flex items-center gap-1.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={postingOnly}
                onChange={(e) => setPostingOnly(e.target.checked)}
              />
              仅我的发帖号
            </label>
            <button
              type="button"
              disabled={postingSaving || Boolean(searchQuery || platformFilter || bindFilter || postingOnly)}
              onClick={() => void handleSavePostingList("replace", Array.from(selectedPostingIds))}
              title="在无筛选状态下点击，将勾选结果保存为完整固定发帖名单"
              className="rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
            >
              {postingSaving
                ? "保存中..."
                : `保存固定发帖名单（已选 ${selectedPostingIds.size}）`}
            </button>
          </div>

          {postingFeedback ? (
            <p
              className={`rounded border px-3 py-2 text-xs ${
                postingFeedback.kind === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-rose-200 bg-rose-50 text-rose-800"
              }`}
            >
              {postingFeedback.text}
            </p>
          ) : null}

          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-[#756a5f]">
              <span>
                共展示 <strong className="text-[#231f1c]">{accounts.length}</strong> / {total}{" "}
                个账号 · 勾选卡片即可纳入「我的固定发帖名单」
              </span>
            </div>

            {listLoading ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="studio-card h-40 animate-pulse bg-[#f4efe8]" />
                ))}
              </div>
            ) : accounts.length === 0 ? (
              <div className="studio-card p-10 text-center">
                <p className="text-sm font-medium text-[#231f1c]">暂无匹配账号</p>
                <p className="mt-1 text-xs text-[#756a5f]">
                  可通过「批量导入表格」一次性导入公司全部账号，或点击右上角手工新建资料卡。
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {accounts.map((acc) => {
                  const checked = selectedPostingIds.has(acc.id);
                  const initial = acc.nickname.slice(0, 1);
                  return (
                    <article
                      key={acc.id}
                      className={`studio-card studio-card-hover flex flex-col justify-between p-5 transition ${
                        checked ? "ring-2 ring-[#e0533c]/40" : ""
                      }`}
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 items-center gap-3">
                            <span
                              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl text-sm font-semibold text-white shadow-xs ${
                                acc.platform === "xhs"
                                  ? "bg-gradient-to-br from-[#e8644c] to-[#c9432d]"
                                  : "bg-gradient-to-br from-[#3b3530] to-[#1e1a17]"
                              }`}
                            >
                              {initial}
                            </span>
                            <div className="min-w-0">
                              <h3 className="truncate text-[15px] font-semibold text-[#231f1c]">
                                {acc.nickname}
                              </h3>
                              <p className="mt-0.5 font-mono text-[11px] text-[#8d8176]">
                                {acc.platform === "xhs" ? "小红书" : "抖音"} ·{" "}
                                {acc.platformAccountCode}
                              </p>
                            </div>
                          </div>

                          <label
                            title="勾选纳入我的固定发帖名单"
                            className="inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-[#e6ddd0] bg-[#faf7f2] px-2.5 py-1 text-[11px] font-medium text-[#574d44]"
                          >
                            <input
                              type="checkbox"
                              className="accent-[#e0533c]"
                              checked={checked}
                              aria-label={`勾选 ${acc.nickname} (${acc.platformAccountCode}) 为我的发帖账号`}
                              onChange={(e) => {
                                const next = new Set(selectedPostingIds);
                                if (e.target.checked) next.add(acc.id);
                                else next.delete(acc.id);
                                setSelectedPostingIds(next);
                              }}
                            />
                            发帖
                          </label>
                        </div>

                        <div className="mt-3.5 flex flex-wrap gap-1.5">
                          <StudioPill
                            tone={acc.profileBindStatus === "bound" ? "emerald" : "amber"}
                          >
                            {acc.profileBindStatus === "bound" ? "已绑主页" : "待补主页"}
                          </StudioPill>
                          {acc.isMyPostingAccount ? (
                            <StudioPill tone="coral">固定发帖号</StudioPill>
                          ) : null}
                          {acc.city ? <StudioPill tone="stone">{acc.city}</StudioPill> : null}
                          {acc.tradeRole ? (
                            <StudioPill tone="stone">{acc.tradeRole}</StudioPill>
                          ) : null}
                        </div>

                        <p className="mt-3 line-clamp-2 text-xs leading-relaxed text-[#6b6158]">
                          {[acc.publicTitle, acc.serviceArea, acc.defaultTone]
                            .filter(Boolean)
                            .join(" · ") || "点击下方「编辑资料」补充人设风格与服务区域"}
                        </p>
                      </div>

                      <div className="mt-4 flex items-center justify-between gap-2 border-t border-[#f0e9df] pt-3">
                        <span className="truncate font-mono text-[10.5px] text-[#9a8e82]">
                          {acc.profileUrl ? "已绑定主页链接" : "待补主页链接"}
                        </span>
                        <button
                          type="button"
                          onClick={() => startEdit(acc)}
                          className="studio-btn-secondary shrink-0 px-3 py-1.5 text-xs"
                        >
                          编辑资料
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      ) : null}

      {/* TAB 2: Batch Import Excel (.xlsx) / CSV */}
      {activeTab === "import" ? (
        <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5">
          <div className="space-y-1">
            <h2 className="text-base font-medium text-slate-900">
              批量导入公司账号表（Excel `.xlsx` / CSV / TSV）
            </h2>
            <p className="text-xs text-slate-600">
              系统严格按<strong>纯文本</strong>读取小红书号/抖音号（保留前导零与长数字），按平台账号号幂等识别已有记录；同昵称不同号分别保留；重复导入不会覆盖已有「我的发帖名单」勾选；缺链接记录严禁仅按昵称自动绑定，未精确匹配时进入「待补主页」。
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-4">
              <label className="block text-xs font-medium text-slate-700">
                1. 上传 `.xlsx` 或 `.csv` 文件
              </label>
              <input
                type="file"
                accept=".xlsx,.csv,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                onChange={(e) => void handleImportFileChange(e)}
                className="block w-full text-xs text-slate-700 file:mr-3 file:rounded file:border-0 file:bg-slate-900 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-white"
              />
              {importFileName ? (
                <p className="text-xs text-emerald-700">
                  已载入文件：<code>{importFileName}</code>
                </p>
              ) : null}
              <div className="pt-2">
                <label className="block text-xs font-medium text-slate-700">
                  默认平台（表格未含“平台”列时生效）
                </label>
                <select
                  value={importPlatform}
                  onChange={(e) => setImportPlatform(e.target.value as Platform)}
                  className="mt-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="xhs">小红书 (xhs)</option>
                  <option value="douyin">抖音 (douyin)</option>
                </select>
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-700">
                2. 或直接粘贴 CSV / 表格文本（含表头：昵称、小红书号、主页链接、城市、工种）
              </label>
              <textarea
                rows={5}
                value={importCsvText}
                onChange={(e) => {
                  setImportCsvText(e.target.value);
                  setImportFileName("");
                  setImportContentBase64("");
                  setImportPreview(null);
                  setImportCommit(null);
                }}
                placeholder={
                  "小红书昵称,小红书号,主页链接,城市,工种\n贵阳老房工长,00123456,https://www.xiaohongshu.com/user/profile/aaa,贵阳,瓦工\n贵阳老房工长,00998877,,贵阳,水电"
                }
                className="w-full rounded-md border border-slate-300 p-2.5 font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={importBusy || (!importContentBase64 && !importCsvText.trim())}
              onClick={() => void handleImportPreview()}
              className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {importBusy ? "解析中..." : "预览导入与校验"}
            </button>
            {importPreview ? (
              <button
                type="button"
                disabled={
                  importBusy ||
                  importPreview.summary.createCount + importPreview.summary.updateCount === 0
                }
                onClick={() => void handleImportCommit()}
                className="rounded-md bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
              >
                确认写入有效行（新增 {importPreview.summary.createCount} / 更新{" "}
                {importPreview.summary.updateCount}）
              </button>
            ) : null}
          </div>

          {importError ? (
            <p className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {importError}
            </p>
          ) : null}

          {importPreview ? (
            <div className="space-y-3 rounded-md border border-slate-200 p-4">
              <div className="flex flex-wrap gap-3 text-xs">
                <span>总行数：{importPreview.summary.totalRows}</span>
                <span className="text-emerald-700">新增：{importPreview.summary.createCount}</span>
                <span className="text-sky-700">重导更新：{importPreview.summary.updateCount}</span>
                <span className="text-amber-800">
                  缺主页待补：{importPreview.summary.missingProfileUrlCount}
                </span>
                <span className="text-rose-700">
                  无效/表内重复：
                  {importPreview.summary.invalidCount + importPreview.summary.duplicateInFileCount}
                </span>
                <span className="text-slate-500">
                  精确匹配数据源：
                  {importPreview.summary.adapterSupportsExactMatch
                    ? "已接入"
                    : "未接入（ADR-0001 降级为待补主页）"}
                </span>
              </div>

              <div className="max-h-72 overflow-auto rounded border border-slate-100">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-2.5 py-2">行</th>
                      <th className="px-2.5 py-2">动作</th>
                      <th className="px-2.5 py-2">昵称</th>
                      <th className="px-2.5 py-2">平台账号号（文本）</th>
                      <th className="px-2.5 py-2">主页状态</th>
                      <th className="px-2.5 py-2">错误 / 提醒</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {importPreview.rows.map((row) => {
                      const badge = IMPORT_ACTION_LABEL[row.action] ?? {
                        text: row.action,
                        cls: "bg-slate-100 text-slate-700",
                      };
                      return (
                        <tr key={`${row.rowNumber}-${row.platformAccountCode}`}>
                          <td className="px-2.5 py-1.5 font-mono text-slate-500">
                            {row.rowNumber}
                          </td>
                          <td className="px-2.5 py-1.5">
                            <span className={`rounded px-1.5 py-0.5 text-[11px] ${badge.cls}`}>
                              {badge.text}
                            </span>
                          </td>
                          <td className="px-2.5 py-1.5 font-medium text-slate-900">
                            {row.nickname || "—"}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono text-slate-700">
                            {row.platformAccountCode || "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-slate-600">
                            {row.resolvedBindStatus === "bound" ? "已绑主页" : "待补主页"}
                          </td>
                          <td className="px-2.5 py-1.5 text-slate-600">
                            {row.errors.length > 0 ? (
                              <span className="text-rose-700">{row.errors.join("；")}</span>
                            ) : row.warnings.length > 0 ? (
                              <span className="text-amber-800">{row.warnings.join("；")}</span>
                            ) : row.preservesExistingPostingFlag ? (
                              <span className="text-emerald-700">保留已有发帖名单勾选</span>
                            ) : (
                              "校验通过"
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}

          {importCommit ? (
            <div className="space-y-3 rounded-md border border-emerald-200 bg-emerald-50/50 p-4">
              <p className="text-xs font-medium text-emerald-900">
                导入完成：新增 {importCommit.summary.createdCount} 个，重导更新{" "}
                {importCommit.summary.updatedCount} 个，保留已有发帖号{" "}
                {importCommit.summary.preservedPostingAccountCount} 个；当前公司账号共{" "}
                {importCommit.summary.totalAccountsAfterImport} 个，待补主页{" "}
                {importCommit.summary.pendingProfileCount} 个。
              </p>
              {importCommit.accounts.length > 0 ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-700">
                      可在导入结果中直接勾选加入「我的固定发帖名单」：
                    </span>
                    <button
                      type="button"
                      disabled={postingSaving}
                      onClick={() =>
                        void handleSavePostingList("add", Array.from(postImportPostingIds))
                      }
                      className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      将已勾选 {postImportPostingIds.size} 个加入发帖名单
                    </button>
                  </div>
                  <div className="grid max-h-48 grid-cols-1 gap-1.5 overflow-auto sm:grid-cols-2 md:grid-cols-3">
                    {importCommit.accounts.map((acc) => (
                      <label
                        key={acc.id}
                        className="flex items-center gap-2 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <input
                          type="checkbox"
                          checked={postImportPostingIds.has(acc.id)}
                          onChange={(e) => {
                            const next = new Set(postImportPostingIds);
                            if (e.target.checked) next.add(acc.id);
                            else next.delete(acc.id);
                            setPostImportPostingIds(next);
                          }}
                        />
                        <span className="truncate font-medium">{acc.nickname}</span>
                        <span className="font-mono text-[11px] text-slate-500">
                          {acc.platformAccountCode}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}

      {/* TAB 3: Centralized Profile URL Backfill */}
      {activeTab === "backfill" ? (
        <section className="grid gap-5 lg:grid-cols-12">
          <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
            <h2 className="text-sm font-medium text-slate-900">
              当前待补主页账号（{pendingAccounts.length} 个）
            </h2>
            <p className="text-xs text-slate-500">
              已绑定主页的账号照常参与巡查；下方账号补齐主页链接后自动转为「已绑主页」。
            </p>
            {pendingAccounts.length === 0 ? (
              <p className="rounded border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                所有公司账号均已绑定主页链接。
              </p>
            ) : (
              <ul className="max-h-96 divide-y divide-slate-100 overflow-auto rounded border border-slate-100">
                {pendingAccounts.map((acc) => (
                  <li key={acc.id} className="flex items-center justify-between px-3 py-2 text-xs">
                    <div>
                      <span className="font-medium text-slate-900">{acc.nickname}</span>
                      <span className="ml-2 font-mono text-slate-600">
                        {acc.platformAccountCode}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setBackfillText((prev) =>
                          prev.trim()
                            ? `${prev.trimEnd()}\n${acc.platformAccountCode}\t`
                            : `${acc.platformAccountCode}\t`,
                        )
                      }
                      className="text-sky-700 hover:underline"
                    >
                      填入右侧
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-medium text-slate-900">
                  集中粘贴主页链接（逐行预览与归属冲突校验）
                </h2>
                <p className="text-xs text-slate-500">
                  每行填写「平台账号号 + 空格/Tab/逗号 + 主页链接」，系统自动校验链接合法性与跨账号归属冲突。
                </p>
              </div>
              <select
                value={backfillPlatform}
                onChange={(e) => setBackfillPlatform(e.target.value as Platform)}
                className="rounded-md border border-slate-300 px-2.5 py-1 text-xs"
              >
                <option value="xhs">小红书 (xhs)</option>
                <option value="douyin">抖音 (douyin)</option>
              </select>
            </div>

            <textarea
              rows={7}
              value={backfillText}
              onChange={(e) => {
                setBackfillText(e.target.value);
                setBackfillResult(null);
                setBackfillError(null);
              }}
              placeholder={
                "000048\thttps://www.xiaohongshu.com/user/profile/...\n000049\thttps://www.xiaohongshu.com/user/profile/..."
              }
              className="w-full rounded-md border border-slate-300 p-3 font-mono text-xs"
            />

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={backfillBusy || !backfillText.trim()}
                onClick={() => void handleBackfillAction("preview")}
                className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {backfillBusy ? "校验中..." : "预览对应关系与冲突"}
              </button>
              <button
                type="button"
                disabled={backfillBusy || !backfillText.trim()}
                onClick={() => void handleBackfillAction("commit")}
                className="rounded-md bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
              >
                确认保存无冲突记录
              </button>
            </div>

            {backfillError ? (
              <p className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {backfillError}
              </p>
            ) : null}

            {backfillResult ? (
              <div className="space-y-2 rounded border border-slate-200 p-3">
                <div className="flex flex-wrap gap-3 text-xs">
                  <span>共 {backfillResult.summary.totalLines} 行</span>
                  <span className="text-emerald-700">
                    可绑/已绑：{backfillResult.summary.readyCount + backfillResult.summary.updatedCount}
                  </span>
                  <span className="text-rose-700">
                    归属冲突：{backfillResult.summary.conflictCount}
                  </span>
                  <span className="text-amber-800">
                    无此号/无效：
                    {backfillResult.summary.notFoundCount + backfillResult.summary.invalidCount}
                  </span>
                  <span className="font-medium text-slate-800">
                    剩余待补主页：{backfillResult.summary.remainingPendingProfileCount}
                  </span>
                </div>
                <ul className="max-h-60 divide-y divide-slate-100 overflow-auto text-xs">
                  {backfillResult.rows.map((row) => {
                    const badge = BACKFILL_STATUS_LABEL[row.status] ?? {
                      text: row.status,
                      cls: "bg-slate-100 text-slate-700",
                    };
                    return (
                      <li key={`${row.lineNumber}-${row.platformAccountCode}`} className="py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-slate-400">L{row.lineNumber}</span>
                          <span className={`rounded px-1.5 py-0.5 text-[11px] ${badge.cls}`}>
                            {badge.text}
                          </span>
                          <span className="font-mono text-slate-800">
                            {row.platformAccountCode || "—"}
                          </span>
                          {row.nickname ? (
                            <span className="text-slate-700">({row.nickname})</span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-600">{row.message}</p>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* TAB 4: Manual Create / Edit Account Profile Card */}
      {activeTab === "manual" ? (
        <section className="mx-auto max-w-2xl rounded-lg border border-slate-200 bg-white p-5">
          <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-base font-medium text-slate-900">
              {editingId ? "编辑账号默认资料" : "手工新建账号资料卡"}
            </h2>
            {editingId ? (
              <button
                type="button"
                onClick={startCreate}
                className="text-xs text-slate-500 hover:text-slate-900"
              >
                切换为新建
              </button>
            ) : null}
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3 text-sm">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">平台 *</label>
                <select
                  value={form.platform}
                  disabled={Boolean(editingId)}
                  onChange={(e) => setForm({ ...form, platform: e.target.value as Platform })}
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-100"
                >
                  <option value="xhs">小红书 (xhs)</option>
                  <option value="douyin">抖音 (douyin)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">
                  平台账号号（文本） *
                </label>
                <input
                  type="text"
                  required
                  value={form.platformAccountCode}
                  onChange={(e) => setForm({ ...form, platformAccountCode: e.target.value })}
                  placeholder="如 0095271234（保留前导零）"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">账号昵称 *</label>
              <input
                type="text"
                required
                value={form.nickname}
                onChange={(e) => setForm({ ...form, nickname: e.target.value })}
                placeholder="如 贵阳老王瓦工（允许同昵称不同号）"
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                公开主页链接（可选）
              </label>
              <input
                type="url"
                value={form.profileUrl}
                onChange={(e) => setForm({ ...form, profileUrl: e.target.value })}
                placeholder="https://www.xiaohongshu.com/user/profile/..."
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">城市</label>
                <input
                  type="text"
                  value={form.city}
                  onChange={(e) => setForm({ ...form, city: e.target.value })}
                  placeholder="如 贵阳 / 杭州"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">工种 / 身份</label>
                <input
                  type="text"
                  value={form.tradeRole}
                  onChange={(e) => setForm({ ...form, tradeRole: e.target.value })}
                  placeholder="如 瓦工 / 工长 / 水电"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">对外称呼</label>
                <input
                  type="text"
                  value={form.publicTitle}
                  onChange={(e) => setForm({ ...form, publicTitle: e.target.value })}
                  placeholder="如 王师傅 / 李工长"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">服务区域</label>
                <input
                  type="text"
                  value={form.serviceArea}
                  onChange={(e) => setForm({ ...form, serviceArea: e.target.value })}
                  placeholder="如 主城区、周边区县"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                默认语气与写作风格
              </label>
              <input
                type="text"
                value={form.defaultTone}
                onChange={(e) => setForm({ ...form, defaultTone: e.target.value })}
                placeholder="如 第一人称，用现场做法解释，不夸大"
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                已确认团队优势（每行一条）
              </label>
              <textarea
                rows={2}
                value={form.teamAdvantagesText}
                onChange={(e) => setForm({ ...form, teamAdvantagesText: e.target.value })}
                placeholder={"12年老房翻新经验\n自有固定师傅不转包"}
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700">
                常用报价项目与单位预设（每行：项目名 | 单位 | 适用范围；金额在新篇独立填）
              </label>
              <textarea
                rows={2}
                value={form.quotePresetsText}
                onChange={(e) => setForm({ ...form, quotePresetsText: e.target.value })}
                placeholder={"卫生间贴砖 | 元/平 | 不含瓷砖\n防水涂刷 | 元/平"}
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={form.isMyPostingAccount}
                onChange={(e) => setForm({ ...form, isMyPostingAccount: e.target.checked })}
              />
              加入「我的固定发帖名单」（用于日常发帖安排）
            </label>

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
              {saving ? "保存中..." : editingId ? "保存默认资料修改" : "创建账号资料卡"}
            </button>
          </form>
        </section>
      ) : null}
    </div>
  );
}
