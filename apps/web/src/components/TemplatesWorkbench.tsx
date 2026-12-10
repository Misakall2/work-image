"use client";

import {
  type Account,
  AccountListResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  CreateTemplateVersionResponseSchema,
  DEFAULT_WRITING_TEMPLATE_BODY,
  GenericApiErrorSchema,
  type TemplateDetail,
  TemplateDetailResponseSchema,
  type TemplateKind,
  TemplateListResponseSchema,
  type TemplateSummary,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { SkillsWorkbenchSection } from "./SkillsWorkbenchSection";

function formatKindLabel(kind: TemplateKind): string {
  if (kind === "writing") return "写作模板";
  if (kind === "image") return "生图模板";
  return "Skill 模板";
}

export function TemplatesWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [kindFilter, setKindFilter] = useState<"" | TemplateKind>("writing");
  const [listLoading, setListLoading] = useState(false);

  const [selected, setSelected] = useState<TemplateDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Create form state
  const [name, setName] = useState("");
  const [kind, setKind] = useState<TemplateKind>("writing");
  const [isGlobal, setIsGlobal] = useState(true);
  const [boundAccountIds, setBoundAccountIds] = useState<string[]>([]);
  const [contentBody, setContentBody] = useState(DEFAULT_WRITING_TEMPLATE_BODY);

  // New version editor state
  const [newVersionBody, setNewVersionBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadAccounts = useCallback(async () => {
    const res = await fetch("/api/accounts?page=1&pageSize=100", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = AccountListResponseSchema.safeParse(await res.json());
    if (parsed.success) setAccounts(parsed.data.items);
  }, []);

  const loadTemplates = useCallback(async () => {
    setListLoading(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "50" });
      if (kindFilter) params.set("kind", kindFilter);
      const res = await fetch(`/api/templates?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const parsed = TemplateListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setTemplates(parsed.data.items);
        setTotal(parsed.data.pagination.total);
      }
    } finally {
      setListLoading(false);
    }
  }, [kindFilter]);

  const openDetail = useCallback(async (templateId: string) => {
    setDetailLoading(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/templates/${templateId}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const parsed = TemplateDetailResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setSelected(parsed.data.template);
        setNewVersionBody(parsed.data.template.versions[0]?.contentBody ?? "");
      }
    } finally {
      setDetailLoading(false);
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
      void loadAccounts();
      void loadTemplates();
    }
  }, [session, loadAccounts, loadTemplates]);

  function toggleBoundAccount(accountId: string) {
    setBoundAccountIds((prev) =>
      prev.includes(accountId) ? prev.filter((id) => id !== accountId) : [...prev, accountId],
    );
  }

  async function handleCreateTemplate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/templates", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          kind,
          name: name.trim(),
          isGlobal,
          boundAccountIds: isGlobal ? [] : boundAccountIds,
          contentBody,
        }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "创建模板失败" });
        return;
      }
      const created = TemplateDetailResponseSchema.parse(body).template;
      setSelected(created);
      setNewVersionBody(created.versions[0]?.contentBody ?? "");
      setName("");
      setFeedback({ kind: "ok", text: `已创建模板「${created.name}」并生成不可变版本 v1` });
      await loadTemplates();
    } finally {
      setSaving(false);
    }
  }

  async function handleAppendVersion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken || !selected) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/templates/${selected.id}/versions`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ contentBody: newVersionBody }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "发布新版本失败" });
        return;
      }
      const parsed = CreateTemplateVersionResponseSchema.parse(body);
      setSelected(parsed.template);
      setNewVersionBody(parsed.version.contentBody);
      setFeedback({
        kind: "ok",
        text: `已发布不可变新版本 v${parsed.version.versionNo}（旧任务仍保留原版本指令记录）`,
      });
      await loadTemplates();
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
        <p className="font-medium">请先登录私人工作台后再管理模板版本。</p>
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
    <div>
      <div className="grid gap-6 lg:grid-cols-12">
      <section className="space-y-4 lg:col-span-5">
        <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white p-3.5">
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as "" | TemplateKind)}
            className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs"
          >
            <option value="">全部类型</option>
            <option value="writing">写作模板 (writing)</option>
            <option value="image">生图模板 (image)</option>
            <option value="skill">Skill 模板 (skill)</option>
          </select>
          <button
            type="button"
            onClick={() => {
              setSelected(null);
              setFeedback(null);
            }}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            + 新建模板
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 text-xs text-slate-500">
            <span>已保存模板（共 {total} 个）</span>
            <span>每次修改生成不可变新版本</span>
          </div>
          {listLoading ? (
            <p className="p-6 text-sm text-slate-500">加载中...</p>
          ) : templates.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">
              暂无自定义模板。可在右侧一键载入 PRD 5.1 写作规则示例创建首个模板。
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {templates.map((tpl) => (
                <li
                  key={tpl.id}
                  className={`flex items-start justify-between gap-3 px-4 py-3.5 ${
                    selected?.id === tpl.id ? "bg-slate-50" : "hover:bg-slate-50/60"
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                        {formatKindLabel(tpl.kind)}
                      </span>
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-white">
                        v{tpl.latestVersionNo}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {tpl.isGlobal ? "全账号通用" : `限定 ${tpl.boundAccountIds.length} 个账号`}
                      </span>
                    </div>
                    <p className="font-medium text-slate-900">{tpl.name}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void openDetail(tpl.id)}
                    className="shrink-0 rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-white"
                  >
                    查看 / 发新版
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
        {detailLoading ? (
          <p className="text-sm text-slate-500">加载模板版本历史中...</p>
        ) : selected ? (
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">{selected.name}</h2>
                <p className="mt-1 text-xs text-slate-500">
                  {formatKindLabel(selected.kind)} · 当前最新 v{selected.latestVersionNo} ·{" "}
                  {selected.isGlobal
                    ? "全账号通用"
                    : `仅限 ${selected.boundAccountIds.length} 个绑定账号`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="text-xs text-slate-500 hover:text-slate-900"
              >
                返回新建
              </button>
            </div>

            <form onSubmit={(e) => void handleAppendVersion(e)} className="space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                编辑模板正文（保存后将追加不可变版本 v{selected.latestVersionNo + 1}，旧版本完整保留）
              </label>
              <textarea
                rows={10}
                required
                value={newVersionBody}
                onChange={(e) => setNewVersionBody(e.target.value)}
                className="w-full rounded-md border border-slate-300 p-2.5 font-mono text-xs"
              />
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
                className="w-full rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {saving ? "发布中..." : `保存并生成不可变版本 v${selected.latestVersionNo + 1}`}
              </button>
            </form>

            <div className="space-y-2 border-t border-slate-100 pt-4">
              <h3 className="text-sm font-medium text-slate-900">
                不可变模板版本历史（共 {selected.versions.length} 版）
              </h3>
              <ul className="space-y-2">
                {selected.versions.map((ver) => (
                  <li
                    key={ver.id}
                    className="rounded border border-slate-200 bg-slate-50/50 p-3 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-white">
                        v{ver.versionNo}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {new Date(ver.createdAt).toLocaleString("zh-CN")}
                      </span>
                    </div>
                    <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] text-slate-700">
                      {ver.contentBody}
                    </pre>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleCreateTemplate(e)} className="space-y-3 text-sm">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-medium text-slate-900">新建不可变版本模板</h2>
              <button
                type="button"
                onClick={() => setContentBody(DEFAULT_WRITING_TEMPLATE_BODY)}
                className="text-xs text-slate-600 underline hover:text-slate-900"
              >
                填入 PRD 5.1 写作规则示例
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700">模板类型</label>
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as TemplateKind)}
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                >
                  <option value="writing">写作模板 (writing)</option>
                  <option value="image">生图模板 (image)</option>
                  <option value="skill">Skill 模板 (skill)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700">模板名称 *</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="如：贵阳工长小红书标准写稿规则"
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={isGlobal}
                onChange={(e) => setIsGlobal(e.target.checked)}
              />
              对当前运营者下全部账号通用（取消勾选可限定仅指定账号可用）
            </label>

            {!isGlobal ? (
              <div className="rounded border border-slate-200 p-3 text-xs">
                <p className="mb-2 font-medium text-slate-700">选择适用账号：</p>
                <div className="flex flex-wrap gap-2">
                  {accounts.map((acc) => (
                    <label
                      key={acc.id}
                      className="flex items-center gap-1.5 rounded border border-slate-200 px-2 py-1"
                    >
                      <input
                        type="checkbox"
                        checked={boundAccountIds.includes(acc.id)}
                        onChange={() => toggleBoundAccount(acc.id)}
                      />
                      <span>
                        {acc.nickname} ({acc.platformAccountCode})
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <label className="block text-xs font-medium text-slate-700">
                模板正文（支持{" "}
                <code className="font-mono">
                  {"{{city}} {{trade_role}} {{topic_angle}} {{confirmed_facts}} {{reference_body}}"}
                </code>{" "}
                等占位符）
              </label>
              <textarea
                rows={12}
                required
                value={contentBody}
                onChange={(e) => setContentBody(e.target.value)}
                className="mt-1 w-full rounded-md border border-slate-300 p-2.5 font-mono text-xs"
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

            <button
              type="submit"
              disabled={saving}
              className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {saving ? "保存中..." : "创建模板并生成 v1"}
            </button>
          </form>
        )}
      </section>
      </div>
      <SkillsWorkbenchSection csrfToken={csrfToken} />
    </div>
  );
}
