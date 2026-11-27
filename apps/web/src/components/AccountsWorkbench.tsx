"use client";

import {
  type Account,
  AccountListResponseSchema,
  AccountResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
  type Platform,
  type QuotePreset,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";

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
    .map((p) => (p.scopeNote ? `${p.itemName} | ${p.unit} | ${p.scopeNote}` : `${p.itemName} | ${p.unit}`))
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

export function AccountsWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState<"" | Platform>("");
  const [postingOnly, setPostingOnly] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<AccountFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadAccounts = useCallback(async () => {
    setListLoading(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "50" });
      if (platformFilter) params.set("platform", platformFilter);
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
      }
    } finally {
      setListLoading(false);
    }
  }, [platformFilter, postingOnly, searchQuery]);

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
    }
  }, [session, loadAccounts]);

  function startCreate() {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setFeedback(null);
  }

  function startEdit(account: Account) {
    setEditingId(account.id);
    setForm(accountToForm(account));
    setFeedback(null);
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
      await loadAccounts();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，保存失败" });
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
        <p className="font-medium">请先登录私人工作台后再管理账号资料卡。</p>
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
      <section className="space-y-4 lg:col-span-7">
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
            onClick={startCreate}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            + 手工建号
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 text-xs text-slate-500">
            <span>账号资料卡列表（共 {total} 个，同昵称按平台账号号区分）</span>
            <span>当前运营者：{session.user.username}</span>
          </div>

          {listLoading ? (
            <p className="p-6 text-sm text-slate-500">加载中...</p>
          ) : accounts.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">
              暂无账号资料。请在右侧填写平台、昵称与平台账号号（文本）创建首个装修账号。
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {accounts.map((acc) => {
                const isSelected = editingId === acc.id;
                return (
                  <li
                    key={acc.id}
                    className={`flex items-start justify-between gap-4 px-4 py-3.5 ${
                      isSelected ? "bg-slate-50" : "hover:bg-slate-50/60"
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                          {acc.platform === "xhs" ? "小红书" : "抖音"}
                        </span>
                        <span className="font-medium text-slate-900">{acc.nickname}</span>
                        <span className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                          号: {acc.platformAccountCode}
                        </span>
                        {acc.isMyPostingAccount ? (
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                            我的发帖号
                          </span>
                        ) : null}
                        <span className="text-[11px] text-slate-500">
                          {acc.profileBindStatus === "bound" ? "已绑主页" : "待补主页"}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600">
                        {[acc.city, acc.tradeRole, acc.publicTitle, acc.serviceArea]
                          .filter(Boolean)
                          .join(" · ") || "尚未补充城市、工种与服务区域"}
                      </p>
                      {acc.defaultTone ? (
                        <p className="truncate text-xs text-slate-500">语气：{acc.defaultTone}</p>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => startEdit(acc)}
                      className="shrink-0 rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-white"
                    >
                      编辑资料
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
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
            <label className="block text-xs font-medium text-slate-700">公开主页链接（可选）</label>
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
            <label className="block text-xs font-medium text-slate-700">默认语气与写作风格</label>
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
    </div>
  );
}
