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
import { pickEditorialCover } from "./StudioDemoVisuals";
import { StudioDrawer, StudioPill, StudioSegmentTabs } from "./StudioPrimitives";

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

function formatBodyStatus(status: BodyFetchStatus): {
  text: string;
  tone: "amber" | "emerald" | "stone";
} {
  if (status === "missing") return { text: "缺正文待补录", tone: "amber" };
  if (status === "manual_filled") return { text: "已人工补录", tone: "emerald" };
  return { text: "已收录正文", tone: "stone" };
}

function formatRevisionSourceLabel(source: "patrol_fetch" | "manual_fill" | "manual_edit"): string {
  if (source === "manual_fill") return "首次补录";
  if (source === "manual_edit") return "人工修订";
  return "巡查抓取";
}

function toBeijingIsoDatetime(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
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
  const [platformFilter, setPlatformFilter] = useState<"all" | Platform>("all");
  const [accountFilter, setAccountFilter] = useState("");
  const [bodyStatusFilter, setBodyStatusFilter] = useState<"" | BodyFetchStatus>("");

  const [createDrawerOpen, setCreateDrawerOpen] = useState(false);
  const [detailDrawerOpen, setDetailDrawerOpen] = useState(false);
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
      if (platformFilter !== "all") params.set("platform", platformFilter);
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

  const openPostDetail = useCallback(async (postId: string) => {
    setDetailDrawerOpen(true);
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

  function openCreateDrawer() {
    setFeedback(null);
    setCreateForm((prev) => ({
      ...EMPTY_CREATE_FORM,
      accountId: prev.accountId || accounts[0]?.id || "",
    }));
    setCreateDrawerOpen(true);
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
      setCreateDrawerOpen(false);
      setSelectedDetail(created);
      setRevisionForm({ title: created.title, body: created.body ?? "" });
      setDetailDrawerOpen(true);
      setCreateForm({
        ...EMPTY_CREATE_FORM,
        accountId: createForm.accountId,
      });
      setFeedback({
        kind: "ok",
        text:
          created.revisionCount > 0
            ? "已收录参考作品并保存不可变版本 v1"
            : "已收录参考作品，当前缺正文，可随时在详情抽屉补录",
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
        text: `已保存不可变新版本 v${parsed.revision.revisionNo}，历史版本已完整归档`,
      });
      await loadPosts();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，提交修订失败" });
    } finally {
      setSaving(false);
    }
  }

  if (authLoading) {
    return (
      <div className="studio-card p-8 text-sm text-[#7d7267]">正在加载参考作品画廊...</div>
    );
  }

  if (!session) {
    return (
      <div className="studio-card p-8 text-center">
        <p className="text-sm font-medium text-[#231f1c]">请先登录工作台后浏览和管理参考作品库</p>
        <Link href="/login" className="studio-btn-primary mt-4 inline-block px-5 py-2 text-xs">
          前往登录
        </Link>
      </div>
    );
  }

  const missingCount = posts.filter((p) => p.bodyFetchStatus === "missing").length;

  return (
    <div className="space-y-6">
      {/* Top Toolbar */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <StudioSegmentTabs
            items={[
              { id: "all", label: "全部灵感", count: total },
              { id: "xhs", label: "小红书" },
              { id: "douyin", label: "抖音" },
            ]}
            active={platformFilter}
            onChange={(val) => setPlatformFilter(val)}
          />

          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="搜索标题、装修风格或账号..."
            className="w-56 border px-3.5 py-2 text-xs"
          />

          <select
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="max-w-44 border px-3 py-2 text-xs"
          >
            <option value="">全部来源账号</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.nickname}
              </option>
            ))}
          </select>

          <select
            value={bodyStatusFilter}
            onChange={(e) => setBodyStatusFilter(e.target.value as "" | BodyFetchStatus)}
            className="border px-3 py-2 text-xs"
          >
            <option value="">全部正文状态</option>
            <option value="missing">缺正文待补录 ({missingCount})</option>
            <option value="manual_filled">已人工补录</option>
            <option value="ok">已抓取正文</option>
          </select>
        </div>

        <button
          type="button"
          onClick={openCreateDrawer}
          className="studio-btn-primary px-4 py-2 text-xs"
        >
          + 收录爆款参考
        </button>
      </div>

      {/* 3:4 Editorial Xiaohongshu Masonry Grid */}
      {listLoading ? (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {[1, 2, 3, 4].map((idx) => (
            <div key={idx} className="studio-card overflow-hidden">
              <div className="aspect-[3/4] animate-pulse bg-[#ede6dc]" />
              <div className="space-y-2 p-4">
                <div className="h-4 w-4/5 animate-pulse rounded bg-[#ede6dc]" />
                <div className="h-3 w-1/2 animate-pulse rounded bg-[#f3ede5]" />
              </div>
            </div>
          ))}
        </div>
      ) : posts.length === 0 ? (
        <div className="studio-card flex flex-col items-center justify-center px-6 py-16 text-center">
          <div className="grid grid-cols-3 gap-2 opacity-80">
            <img
              src="/demo/living-cream.webp"
              alt="奶油风样板"
              className="h-20 w-16 rounded-xl object-cover shadow-xs"
            />
            <img
              src="/demo/kitchen-wood.webp"
              alt="原木风样板"
              className="-mt-2 h-24 w-18 rounded-xl object-cover shadow-sm"
            />
            <img
              src="/demo/bath-minimal.webp"
              alt="极简卫浴样板"
              className="h-20 w-16 rounded-xl object-cover shadow-xs"
            />
          </div>
          <h3 className="mt-5 text-base font-semibold text-[#231f1c]">还没有收录参考爆款</h3>
          <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#756a5f]">
            把同行的优质装修笔记或本公司历史爆款收纳到这里，创作图文时可直接对照结构、角度与必留信息，所有版本自动不可变归档。
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            {accounts.length === 0 ? (
              <Link href="/accounts" className="studio-btn-primary px-5 py-2.5 text-xs">
                先录入首个账号
              </Link>
            ) : (
              <button
                type="button"
                onClick={openCreateDrawer}
                className="studio-btn-primary px-5 py-2.5 text-xs"
              >
                + 收录第一篇爆款参考
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {posts.map((post, index) => {
            const cover = pickEditorialCover(`${post.title} ${post.account.nickname}`, index);
            const status = formatBodyStatus(post.bodyFetchStatus);
            const authorInitials = post.account.nickname.slice(0, 1);

            return (
              <article
                key={post.id}
                onClick={() => void openPostDetail(post.id)}
                className="studio-card studio-card-hover group flex cursor-pointer flex-col overflow-hidden"
              >
                {/* 3:4 Cover Visual */}
                <div className="relative aspect-[3/4] w-full overflow-hidden bg-[#efe8de]">
                  <img
                    src={cover.src}
                    alt={post.title}
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                  />
                  <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/40 to-transparent" />
                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/55 to-transparent" />

                  <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-white/92 px-2.5 py-0.5 text-[10.5px] font-semibold text-[#231f1c] shadow-xs backdrop-blur-xs">
                      {post.platform === "xhs" ? "小红书" : "抖音"}
                    </span>
                    <span className="rounded-full bg-black/45 px-2 py-0.5 font-mono text-[10px] font-medium text-white backdrop-blur-xs">
                      v{post.revisionCount}
                    </span>
                  </div>

                  <div className="absolute right-3 bottom-3 left-3 flex items-center justify-between text-[11px] text-white/95">
                    <span className="rounded-full bg-black/40 px-2 py-0.5 backdrop-blur-xs">
                      {cover.label}
                    </span>
                    {post.publishedDateBj ? (
                      <span className="font-mono text-[10.5px] opacity-90">
                        {post.publishedDateBj}
                      </span>
                    ) : null}
                  </div>
                </div>

                {/* Editorial Card Content */}
                <div className="flex flex-1 flex-col p-4">
                  <h3 className="line-clamp-2 text-[14px] leading-snug font-semibold text-[#231f1c] group-hover:text-[#c9432d]">
                    {post.title}
                  </h3>

                  {post.body ? (
                    <p className="mt-1.5 line-clamp-2 text-xs leading-relaxed text-[#756a5f]">
                      {post.body}
                    </p>
                  ) : (
                    <p className="mt-1.5 text-xs italic text-[#a96718]">
                      点击卡片补充原文正文，自动生成 v1 归档
                    </p>
                  )}

                  <div className="mt-auto flex items-center justify-between gap-2 border-t border-[#f0e9e0] pt-3 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#f5e7e1] text-[11px] font-semibold text-[#c44530]">
                        {authorInitials}
                      </span>
                      <span className="truncate text-xs font-medium text-[#574d44]">
                        {post.account.nickname}
                      </span>
                    </div>
                    <StudioPill tone={status.tone}>{status.text}</StudioPill>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Create Reference Post Drawer */}
      <StudioDrawer
        open={createDrawerOpen}
        onClose={() => setCreateDrawerOpen(false)}
        title="收录爆款参考作品"
        subtitle="按来源账号严格隔离归档；贴入完整正文即自动生成不可变 v1，也可先留空占位稍后补录。"
        size="lg"
      >
        {accounts.length === 0 ? (
          <div className="rounded-2xl border border-[#f1dab0] bg-[#fef6e7] p-5 text-xs text-[#8a5110]">
            尚未建立任何来源账号，请先前往{" "}
            <Link href="/accounts" className="font-semibold underline">
              账号资料卡
            </Link>{" "}
            创建账号后再收录。
          </div>
        ) : (
          <form onSubmit={(e) => void handleCreateSubmit(e)} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#4f463e]">来源账号 *</label>
              <select
                required
                value={createForm.accountId}
                onChange={(e) => setCreateForm({ ...createForm, accountId: e.target.value })}
                className="mt-1.5 w-full border px-3 py-2 text-sm"
              >
                <option value="">请选择来源账号</option>
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    [{acc.platform === "xhs" ? "小红书" : "抖音"}] {acc.nickname} (
                    {acc.platformAccountCode})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#4f463e]">作品标题 *</label>
              <input
                type="text"
                required
                value={createForm.title}
                onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
                placeholder="例如：108平奶油风客厅实拍！无主灯这样装显大一倍"
                className="mt-1.5 w-full border px-3.5 py-2 text-sm"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">
                  平台作品 ID（可选）
                </label>
                <input
                  type="text"
                  value={createForm.platformPostId}
                  onChange={(e) => setCreateForm({ ...createForm, platformPostId: e.target.value })}
                  placeholder="留空自动生成"
                  className="mt-1.5 w-full border px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#4f463e]">
                  原发布时间（北京时间，可选）
                </label>
                <input
                  type="datetime-local"
                  value={createForm.publishedAtLocal}
                  onChange={(e) =>
                    setCreateForm({ ...createForm, publishedAtLocal: e.target.value })
                  }
                  className="mt-1.5 w-full border px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#4f463e]">原作品链接（可选）</label>
              <input
                type="url"
                value={createForm.url}
                onChange={(e) => setCreateForm({ ...createForm, url: e.target.value })}
                placeholder="https://www.xiaohongshu.com/explore/..."
                className="mt-1.5 w-full border px-3.5 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#4f463e]">
                参考正文（可选；填写即生成 v1 不可变存档）
              </label>
              <textarea
                rows={7}
                value={createForm.body}
                onChange={(e) => setCreateForm({ ...createForm, body: e.target.value })}
                placeholder="粘贴或整理完整参考文原文..."
                className="mt-1.5 w-full border px-3.5 py-2.5 text-sm leading-relaxed"
              />
            </div>

            {feedback ? (
              <p
                className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                  feedback.kind === "ok"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-rose-200 bg-rose-50 text-rose-800"
                }`}
              >
                {feedback.text}
              </p>
            ) : null}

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
                {saving ? "收录中..." : "确认收录到参考库"}
              </button>
            </div>
          </form>
        )}
      </StudioDrawer>

      {/* Post Detail & Immutable Revision Drawer */}
      <StudioDrawer
        open={detailDrawerOpen}
        onClose={() => setDetailDrawerOpen(false)}
        title={selectedDetail?.title ?? "参考作品详情"}
        subtitle={
          selectedDetail
            ? `${selectedDetail.account.nickname} · ${selectedDetail.platform === "xhs" ? "小红书" : "抖音"} · 当前共 ${selectedDetail.revisionCount} 版归档`
            : "加载详情与修订版本历史"
        }
        size="xl"
      >
        {detailLoading || !selectedDetail ? (
          <p className="py-8 text-center text-sm text-[#7d7267]">正在加载作品详情与修订历史...</p>
        ) : (
          <div className="space-y-6">
            {/* Visual Hero Banner inside Drawer */}
            <div className="grid grid-cols-1 gap-4 rounded-2xl border border-[#e8dfd3] bg-white p-4 sm:grid-cols-12">
              <div className="sm:col-span-4">
                <img
                  src={
                    pickEditorialCover(
                      `${selectedDetail.title} ${selectedDetail.account.nickname}`,
                    ).src
                  }
                  alt={selectedDetail.title}
                  className="aspect-[3/4] w-full rounded-xl object-cover"
                />
              </div>
              <div className="flex flex-col justify-between space-y-3 sm:col-span-8">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <StudioPill tone="coral">
                      {selectedDetail.platform === "xhs" ? "小红书参考" : "抖音参考"}
                    </StudioPill>
                    <StudioPill tone={formatBodyStatus(selectedDetail.bodyFetchStatus).tone}>
                      {formatBodyStatus(selectedDetail.bodyFetchStatus).text}
                    </StudioPill>
                  </div>
                  <h3 className="text-base font-semibold text-[#231f1c]">{selectedDetail.title}</h3>
                  <p className="text-xs text-[#6b6158]">
                    来源账号：{selectedDetail.account.nickname}（
                    <span className="font-mono">{selectedDetail.account.platformAccountCode}</span>）
                  </p>
                  {selectedDetail.url ? (
                    <a
                      href={selectedDetail.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-block max-w-full truncate text-xs text-[#c44530] underline"
                    >
                      查看原平台作品链接 ↗
                    </a>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <Link
                    href="/tasks"
                    className="studio-btn-primary px-4 py-2 text-xs"
                  >
                    去笔记创作台仿写此篇
                  </Link>
                </div>
              </div>
            </div>

            {feedback ? (
              <div
                className={`rounded-xl border px-4 py-2.5 text-xs ${
                  feedback.kind === "ok"
                    ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                    : "border-rose-200 bg-rose-50 text-rose-800"
                }`}
              >
                {feedback.text}
              </div>
            ) : null}

            {/* Append Immutable Revision Form */}
            <form
              onSubmit={(e) => void handleAppendRevision(e)}
              className="space-y-3 rounded-2xl border border-[#e8dfd3] bg-white p-5"
            >
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-[#231f1c]">
                  {selectedDetail.bodyFetchStatus === "missing"
                    ? "补录参考正文（生成 v1）"
                    : "追加修订版本（历史版本永久保留）"}
                </h4>
                <span className="font-mono text-[11px] text-[#8d8176]">
                  当前 v{selectedDetail.revisionCount}
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#574d44]">标题</label>
                <input
                  type="text"
                  required
                  value={revisionForm.title}
                  onChange={(e) => setRevisionForm({ ...revisionForm, title: e.target.value })}
                  className="mt-1 w-full border px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-[#574d44]">正文内容 *</label>
                <textarea
                  rows={6}
                  required
                  value={revisionForm.body}
                  onChange={(e) => setRevisionForm({ ...revisionForm, body: e.target.value })}
                  placeholder="粘贴或整理完整参考作品正文..."
                  className="mt-1 w-full border px-3.5 py-2.5 text-sm leading-relaxed"
                />
              </div>

              <button
                type="submit"
                disabled={saving}
                className="studio-btn-primary w-full py-2.5 text-xs disabled:opacity-50"
              >
                {saving
                  ? "保存中..."
                  : selectedDetail.bodyFetchStatus === "missing"
                    ? "保存补录正文（生成 v1）"
                    : "追加保存新版本"}
              </button>
            </form>

            {/* Revision Timeline */}
            <div className="space-y-3">
              <h4 className="text-xs font-semibold tracking-wide text-[#756a5f]">
                不可变版本时间线（共 {selectedDetail.revisions.length} 版）
              </h4>
              {selectedDetail.revisions.length === 0 ? (
                <p className="rounded-2xl border border-dashed border-[#ded5c8] p-5 text-center text-xs text-[#8d8176]">
                  尚无正文版本记录，在上方补录后自动生成 v1。
                </p>
              ) : (
                <ul className="space-y-3">
                  {selectedDetail.revisions.map((rev) => {
                    const isCurrent = rev.id === selectedDetail.currentRevisionId;
                    return (
                      <li
                        key={rev.id}
                        className={`rounded-2xl border p-4 text-xs ${
                          isCurrent
                            ? "border-[#bfe2cf] bg-[#f3fbf6]"
                            : "border-[#e8dfd3] bg-white"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <StudioPill tone={isCurrent ? "emerald" : "ink"}>
                              v{rev.revisionNo}
                            </StudioPill>
                            <StudioPill tone="stone">
                              {formatRevisionSourceLabel(rev.source)}
                            </StudioPill>
                            {isCurrent ? <StudioPill tone="emerald">当前生效</StudioPill> : null}
                          </div>
                          <span className="font-mono text-[11px] text-[#8d8176]">
                            {new Date(rev.createdAt).toLocaleString("zh-CN")}
                          </span>
                        </div>
                        <p className="mt-2.5 font-semibold text-[#231f1c]">{rev.title}</p>
                        <p className="mt-1 whitespace-pre-wrap leading-relaxed text-[#574d44]">
                          {rev.body}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </StudioDrawer>
    </div>
  );
}
