"use client";

import {
  type Account,
  AccountListResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  type BodyFetchStatus,
  CreateReferencePostRevisionResponseSchema,
  GenericApiErrorSchema,
  type Platform,
  type ReferencePost,
  type ReferencePostDetail,
  ReferencePostDetailResponseSchema,
  ReferencePostListResponseSchema,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";

interface CreatePostFormState {
  accountId: string;
  platformPostId: string;
  url: string;
  title: string;
  body: string;
  publishedAtLocal: string;
}

interface RevisionFormState {
  title: string;
  body: string;
}

const EMPTY_CREATE_FORM: CreatePostFormState = {
  accountId: "",
  platformPostId: "",
  url: "",
  title: "",
  body: "",
  publishedAtLocal: "",
};

function formatBodyStatusLabel(status: BodyFetchStatus): { text: string; tone: string } {
  if (status === "missing") {
    return { text: "缺正文（待补录）", tone: "bg-amber-50 text-amber-800 border-amber-200" };
  }
  if (status === "manual_filled") {
    return { text: "已人工补录", tone: "bg-emerald-50 text-emerald-800 border-emerald-200" };
  }
  return { text: "已抓取正文", tone: "bg-sky-50 text-sky-800 border-sky-200" };
}

function formatRevisionSourceLabel(source: "patrol_fetch" | "manual_fill" | "manual_edit"): string {
  if (source === "manual_fill") return "首次补录";
  if (source === "manual_edit") return "人工修订";
  return "巡查抓取";
}

function toBeijingIsoDatetime(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  // datetime-local gives YYYY-MM-DDTHH:mm or YYYY-MM-DDTHH:mm:ss; interpret as Asia/Shanghai (+08:00)
  const withSeconds = trimmed.length === 16 ? `${trimmed}:00` : trimmed;
  return `${withSeconds}+08:00`;
}

export function ReferencePostsWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [accounts, setAccounts] = useState<Account[]>([]);
  const [posts, setPosts] = useState<ReferencePost[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [platformFilter, setPlatformFilter] = useState<"" | Platform>("");
  const [accountFilter, setAccountFilter] = useState("");
  const [bodyStatusFilter, setBodyStatusFilter] = useState<"" | BodyFetchStatus>("");

  const [selectedDetail, setSelectedDetail] = useState<ReferencePostDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [createForm, setCreateForm] = useState<CreatePostFormState>(EMPTY_CREATE_FORM);
  const [revisionForm, setRevisionForm] = useState<RevisionFormState>({ title: "", body: "" });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadAccounts = useCallback(async () => {
    const res = await fetch("/api/accounts?page=1&pageSize=100", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = AccountListResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setAccounts(parsed.data.items);
      setCreateForm((prev) =>
        prev.accountId || parsed.data.items.length === 0
          ? prev
          : { ...prev, accountId: parsed.data.items[0]?.id ?? "" },
      );
    }
  }, []);

  const loadPosts = useCallback(async () => {
    setListLoading(true);
    try {
      const params = new URLSearchParams({ page: "1", pageSize: "50" });
      if (platformFilter) params.set("platform", platformFilter);
      if (accountFilter) params.set("accountId", accountFilter);
      if (bodyStatusFilter) params.set("bodyFetchStatus", bodyStatusFilter);
      if (searchQuery.trim()) params.set("q", searchQuery.trim());

      const res = await fetch(`/api/reference-posts?${params.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const parsed = ReferencePostListResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setPosts(parsed.data.items);
        setTotal(parsed.data.pagination.total);
      }
    } finally {
      setListLoading(false);
    }
  }, [platformFilter, accountFilter, bodyStatusFilter, searchQuery]);

  const loadPostDetail = useCallback(async (postId: string) => {
    setDetailLoading(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/reference-posts/${postId}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) return;
      const parsed = ReferencePostDetailResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setSelectedDetail(parsed.data.post);
        setRevisionForm({
          title: parsed.data.post.title,
          body: parsed.data.post.body ?? "",
        });
      }
    } finally {
      setDetailLoading(false);
    }
  }, []);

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
      void loadPosts();
    }
  }, [session, loadAccounts, loadPosts]);

  function startCreateMode() {
    setSelectedDetail(null);
    setFeedback(null);
    setCreateForm((prev) => ({
      ...EMPTY_CREATE_FORM,
      accountId: prev.accountId || accounts[0]?.id || "",
    }));
  }

  async function handleCreateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken) return;
    setSaving(true);
    setFeedback(null);

    try {
      const res = await fetch("/api/reference-posts", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          accountId: createForm.accountId,
          platformPostId: createForm.platformPostId.trim() || null,
          url: createForm.url.trim() || null,
          title: createForm.title.trim(),
          body: createForm.body.trim() || null,
          publishedAt: toBeijingIsoDatetime(createForm.publishedAtLocal),
        }),
      });

      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setFeedback({
          kind: "err",
          text: parsedErr.success ? parsedErr.data.message : "收录参考作品失败，请检查输入",
        });
        return;
      }

      const created = ReferencePostDetailResponseSchema.parse(body).post;
      setSelectedDetail(created);
      setRevisionForm({ title: created.title, body: created.body ?? "" });
      setCreateForm({
        ...EMPTY_CREATE_FORM,
        accountId: createForm.accountId,
      });
      setFeedback({
        kind: "ok",
        text:
          created.revisionCount > 0
            ? `已收录参考作品并生成不可变版本 v1（状态：已人工补录）`
            : `已收录参考作品（当前缺正文，可在右侧随时补录并生成 v1）`,
      });
      await loadPosts();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，收录失败" });
    } finally {
      setSaving(false);
    }
  }

  async function handleAppendRevision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken || !selectedDetail) return;
    setSaving(true);
    setFeedback(null);

    try {
      const res = await fetch(`/api/reference-posts/${selectedDetail.id}/revisions`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          title: revisionForm.title.trim() || selectedDetail.title,
          body: revisionForm.body.trim(),
        }),
      });

      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setFeedback({
          kind: "err",
          text: parsedErr.success ? parsedErr.data.message : "追加修订版本失败，请检查正文内容",
        });
        return;
      }

      const parsed = CreateReferencePostRevisionResponseSchema.parse(body);
      setSelectedDetail(parsed.post);
      setRevisionForm({
        title: parsed.post.title,
        body: parsed.post.body ?? "",
      });
      setFeedback({
        kind: "ok",
        text: `已追加不可变版本 v${parsed.revision.revisionNo}（SHA-256: ${parsed.revision.contentHash.slice(0, 12)}...），历史版本已完整保留`,
      });
      await loadPosts();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，提交修订失败" });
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
        <p className="font-medium">请先登录私人工作台后再收录和管理参考作品。</p>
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
      <section className="space-y-4 lg:col-span-6">
        <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-slate-200 bg-white p-4">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="按标题 / 正文 / 作品ID / 账号筛选"
            className="min-w-44 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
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
            className="max-w-44 rounded-md border border-slate-300 px-2 py-1.5 text-xs"
          >
            <option value="">全部来源账号</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.nickname} ({acc.platformAccountCode})
              </option>
            ))}
          </select>
          <select
            value={bodyStatusFilter}
            onChange={(e) => setBodyStatusFilter(e.target.value as "" | BodyFetchStatus)}
            className="rounded-md border border-slate-300 px-2 py-1.5 text-xs"
          >
            <option value="">全部正文状态</option>
            <option value="missing">缺正文待补录</option>
            <option value="manual_filled">已人工补录</option>
            <option value="ok">已抓取正文</option>
          </select>
          <button
            type="button"
            onClick={startCreateMode}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            + 人工收录
          </button>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 text-xs text-slate-500">
            <span>参考作品库（共 {total} 篇）</span>
            <span>运营者：{session.user.username}</span>
          </div>

          {listLoading ? (
            <p className="p-6 text-sm text-slate-500">加载中...</p>
          ) : posts.length === 0 ? (
            <div className="space-y-2 p-6 text-sm text-slate-500">
              <p>暂无已收录的参考作品。</p>
              {accounts.length === 0 ? (
                <p className="text-xs">
                  提示：请先前往{" "}
                  <Link href="/accounts" className="text-slate-900 underline">
                    账号资料卡
                  </Link>{" "}
                  创建至少一个来源账号，再回来收录参考作品。
                </p>
              ) : (
                <p className="text-xs">请在右侧选择来源账号并提交首篇参考作品。</p>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {posts.map((post) => {
                const statusBadge = formatBodyStatusLabel(post.bodyFetchStatus);
                const isSelected = selectedDetail?.id === post.id;
                return (
                  <li
                    key={post.id}
                    className={`px-4 py-3.5 ${isSelected ? "bg-slate-50" : "hover:bg-slate-50/60"}`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                            {post.platform === "xhs" ? "小红书" : "抖音"}
                          </span>
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${statusBadge.tone}`}
                          >
                            {statusBadge.text}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600">
                            v{post.revisionCount}
                          </span>
                          {post.publishedDateBj ? (
                            <span className="text-[11px] text-slate-500">
                              发布日(北京): {post.publishedDateBj}
                            </span>
                          ) : null}
                        </div>
                        <p className="font-medium text-slate-900">{post.title}</p>
                        <p className="text-xs text-slate-600">
                          来源：{post.account.nickname}
                          <span className="ml-1.5 font-mono text-[11px] text-slate-500">
                            (号: {post.account.platformAccountCode})
                          </span>
                        </p>
                        {post.body ? (
                          <p className="line-clamp-2 text-xs text-slate-500">{post.body}</p>
                        ) : (
                          <p className="text-xs italic text-amber-700">
                            当前缺少正文，点击右侧「查看 / 修订」补录原文。
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadPostDetail(post.id)}
                        className="shrink-0 rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-white"
                      >
                        查看 / 修订
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      <section className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-6">
        {detailLoading ? (
          <p className="text-sm text-slate-500">正在加载作品详情与不可变修订历史...</p>
        ) : selectedDetail ? (
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">{selectedDetail.title}</h2>
                <p className="mt-1 text-xs text-slate-500">
                  来源账号：{selectedDetail.account.nickname}（号：
                  <span className="font-mono">{selectedDetail.account.platformAccountCode}</span>） ·
                  作品 ID：<span className="font-mono">{selectedDetail.platformPostId}</span>
                </p>
                {selectedDetail.url ? (
                  <p className="mt-1 truncate text-xs text-slate-500">
                    原链接：
                    <a
                      href={selectedDetail.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-slate-700 underline"
                    >
                      {selectedDetail.url}
                    </a>
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                onClick={startCreateMode}
                className="shrink-0 text-xs text-slate-500 hover:text-slate-900"
              >
                返回人工收录
              </button>
            </div>

            <form onSubmit={(e) => void handleAppendRevision(e)} className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium text-slate-900">
                  {selectedDetail.bodyFetchStatus === "missing"
                    ? "补录参考正文（将生成不可变版本 v1）"
                    : `追加正文新修订版本（当前共 v${selectedDetail.revisionCount}，历史版本不可覆写）`}
                </h3>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">修订标题</label>
                <input
                  type="text"
                  required
                  value={revisionForm.title}
                  onChange={(e) => setRevisionForm({ ...revisionForm, title: e.target.value })}
                  className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700">
                  参考作品正文 *（提交后计算 SHA-256 哈希并不可变归档）
                </label>
                <textarea
                  rows={6}
                  required
                  value={revisionForm.body}
                  onChange={(e) => setRevisionForm({ ...revisionForm, body: e.target.value })}
                  placeholder="粘贴或整理完整参考作品正文..."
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

              <button
                type="submit"
                disabled={saving}
                className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {saving
                  ? "提交中..."
                  : selectedDetail.bodyFetchStatus === "missing"
                    ? "保存补录正文（生成 v1）"
                    : "追加不可变新版本"}
              </button>
            </form>

            <div className="space-y-2.5 border-t border-slate-100 pt-4">
              <h3 className="text-sm font-medium text-slate-900">
                不可变正文修订历史（共 {selectedDetail.revisions.length} 版）
              </h3>
              {selectedDetail.revisions.length === 0 ? (
                <p className="rounded border border-dashed border-slate-200 p-4 text-xs text-slate-500">
                  尚无正文版本记录。请在上方补录正文，系统将自动创建 v1 并计算内容哈希。
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {selectedDetail.revisions.map((rev) => {
                    const isCurrent = rev.id === selectedDetail.currentRevisionId;
                    return (
                      <li
                        key={rev.id}
                        className={`rounded-md border p-3 text-xs ${
                          isCurrent
                            ? "border-emerald-300 bg-emerald-50/40"
                            : "border-slate-200 bg-slate-50/40"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white">
                              v{rev.revisionNo}
                            </span>
                            <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[11px] text-slate-700">
                              {formatRevisionSourceLabel(rev.source)}
                            </span>
                            {isCurrent ? (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">
                                当前生效版本
                              </span>
                            ) : null}
                          </div>
                          <span className="font-mono text-[11px] text-slate-500">
                            {new Date(rev.createdAt).toLocaleString("zh-CN")}
                          </span>
                        </div>
                        <p className="mt-2 font-medium text-slate-800">{rev.title}</p>
                        <p className="mt-1 whitespace-pre-wrap text-slate-600">{rev.body}</p>
                        <p className="mt-2 truncate font-mono text-[10px] text-slate-400">
                          SHA-256: {rev.contentHash}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="border-b border-slate-100 pb-3">
              <h2 className="text-base font-medium text-slate-900">人工收录参考作品</h2>
              <p className="mt-1 text-xs text-slate-500">
                可一次性贴入完整正文（自动生成 v1），也可先留空正文占位，后续随时补录。
              </p>
            </div>

            {accounts.length === 0 ? (
              <div className="rounded border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
                您当前尚未建立任何来源账号。请先前往{" "}
                <Link href="/accounts" className="font-medium underline">
                  账号资料卡
                </Link>{" "}
                创建账号后再收录参考作品。
              </div>
            ) : (
              <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-3 text-sm">
                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    来源账号 *（系统自动继承账号平台并按同号严格隔离）
                  </label>
                  <select
                    required
                    value={createForm.accountId}
                    onChange={(e) => setCreateForm({ ...createForm, accountId: e.target.value })}
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                  >
                    <option value="">请选择来源账号</option>
                    {accounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        [{acc.platform === "xhs" ? "小红书" : "抖音"}] {acc.nickname} (号:{" "}
                        {acc.platformAccountCode})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">作品标题 *</label>
                  <input
                    type="text"
                    required
                    value={createForm.title}
                    onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
                    placeholder="如：贵阳老房卫生间砸墙贴砖施工记录"
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      平台作品 ID（可选，留空自动生成）
                    </label>
                    <input
                      type="text"
                      value={createForm.platformPostId}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, platformPostId: e.target.value })
                      }
                      placeholder="如 note_67a8b9c"
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700">
                      原发布时间（北京时间，可选）
                    </label>
                    <input
                      type="datetime-local"
                      value={createForm.publishedAtLocal}
                      onChange={(e) =>
                        setCreateForm({ ...createForm, publishedAtLocal: e.target.value })
                      }
                      className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    原作品链接（可选）
                  </label>
                  <input
                    type="url"
                    value={createForm.url}
                    onChange={(e) => setCreateForm({ ...createForm, url: e.target.value })}
                    placeholder="https://www.xiaohongshu.com/explore/..."
                    className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700">
                    参考作品正文（可选；填写即生成不可变 v1，留空则标记为缺正文待补录）
                  </label>
                  <textarea
                    rows={6}
                    value={createForm.body}
                    onChange={(e) => setCreateForm({ ...createForm, body: e.target.value })}
                    placeholder="可直接粘贴参考文原文；若暂时只有标题/链接，可留空稍后补录。"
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

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {saving ? "收录中..." : "提交人工收录"}
                </button>
              </form>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
