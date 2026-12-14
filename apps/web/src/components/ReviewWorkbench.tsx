"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
  TaskListResponseSchema,
  type TaskReviewSummary,
  TaskReviewSummaryResponseSchema,
  type TaskSummary,
} from "@work-image/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  StudioLightbox,
  StudioPill,
  StudioSegmentTabs,
  type StudioTone,
} from "./StudioPrimitives";
import { XiaohongshuPhonePreview } from "./XiaohongshuPhonePreview";

const WORK_STATUS_META: Record<string, { label: string; tone: StudioTone }> = {
  pending_copy: { label: "待写稿", tone: "stone" },
  editing: { label: "创作中", tone: "amber" },
  pending_review: { label: "待审核", tone: "coral" },
  ready_to_publish: { label: "待手机发布", tone: "emerald" },
  completed: { label: "已发布完结", tone: "ink" },
};

const RELEASE_STATUS_LABEL: Record<string, string> = {
  active: "当前有效",
  suspended: "已挂起（修订中）",
  superseded: "已被新版替代",
  published: "已发布",
};

const SLOT_TYPE_LABEL: Record<string, string> = {
  before: "改造前实拍",
  after: "改造后效果",
  collage_cover: "前后对比封面",
  standalone: "实拍案例图",
  quote_generated: "结构化报价卡",
  quote_edited: "精修报价图",
};

export function ReviewWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [statusFilter, setStatusFilter] = useState<"all" | "pending_review" | "ready_to_publish">(
    "all",
  );
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [review, setReview] = useState<TaskReviewSummary | null>(null);
  const [loadingReview, setLoadingReview] = useState(false);

  const [viewMode, setViewMode] = useState<"gallery" | "phone">("gallery");
  const [lightboxImage, setLightboxImage] = useState<{ src: string; caption: string } | null>(null);

  const [confirmFactsAndMustKeep, setConfirmFactsAndMustKeep] = useState(false);
  const [confirmImageCopyAlignment, setConfirmImageCopyAlignment] = useState(false);
  const [confirmFinalQuotesAndOrder, setConfirmFinalQuotesAndOrder] = useState(false);
  const [confirmWarningsReviewed, setConfirmWarningsReviewed] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [reviseReason, setReviseReason] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadTasks = useCallback(async () => {
    const res = await fetch("/api/tasks?page=1&pageSize=50", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = TaskListResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setTasks(parsed.data.items);
      setSelectedTaskId((prev) => {
        if (prev && parsed.data.items.some((t) => t.id === prev)) return prev;
        const firstPending = parsed.data.items.find((t) => t.workStatus === "pending_review");
        return firstPending?.id ?? parsed.data.items[0]?.id ?? null;
      });
    }
  }, []);

  const loadReview = useCallback(async (taskId: string) => {
    setLoadingReview(true);
    try {
      const res = await fetch(`/api/tasks/${taskId}/review`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) {
        setReview(null);
        return;
      }
      const parsed = TaskReviewSummaryResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setReview(parsed.data.review);
      }
    } finally {
      setLoadingReview(false);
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
      void loadTasks();
    }
  }, [session, loadTasks]);

  useEffect(() => {
    if (session && selectedTaskId) {
      setConfirmFactsAndMustKeep(false);
      setConfirmImageCopyAlignment(false);
      setConfirmFinalQuotesAndOrder(false);
      setConfirmWarningsReviewed(false);
      setFeedback(null);
      void loadReview(selectedTaskId);
    }
  }, [session, selectedTaskId, loadReview]);

  async function callReviewEndpoint(path: string, payload: Record<string, unknown>, okText: string) {
    if (!selectedTaskId || !csrfToken) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${selectedTaskId}/review/${path}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify(payload),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        const errParsed = GenericApiErrorSchema.safeParse(json);
        const detailText =
          errParsed.success && errParsed.data.details?.length
            ? `（${errParsed.data.details.map((d) => d.message).join("；")}）`
            : "";
        setFeedback({
          kind: "err",
          text: errParsed.success
            ? `${errParsed.data.message}${detailText}`
            : `操作失败（HTTP ${res.status}）`,
        });
        await loadReview(selectedTaskId);
        return;
      }
      setFeedback({ kind: "ok", text: okText });
      setRejectReason("");
      setReviseReason("");
      await Promise.all([loadTasks(), loadReview(selectedTaskId)]);
    } finally {
      setSubmitting(false);
    }
  }

  if (authLoading) {
    return <div className="studio-card p-8 text-sm text-[#7d7267]">正在加载审稿工作台...</div>;
  }

  if (!session) {
    return (
      <div className="studio-card p-8 text-center">
        <p className="text-sm font-medium text-[#231f1c]">请先登录电脑工作台后再进行图文审核定稿</p>
        <Link href="/login" className="studio-btn-primary mt-4 inline-block px-5 py-2 text-xs">
          前往登录
        </Link>
      </div>
    );
  }

  const filteredTasks = tasks.filter((t) => {
    if (statusFilter === "all") return true;
    return t.workStatus === statusFilter;
  });
  const pendingReviewCount = tasks.filter((t) => t.workStatus === "pending_review").length;
  const readyCount = tasks.filter((t) => t.workStatus === "ready_to_publish").length;
  const unoverriddenWarnings = review ? review.warnings.filter((w) => !w.overridden) : [];

  const previewSlides = review
    ? review.selectedSlots.map((slot, index) => ({
        id: slot.slotId,
        src: `/api/tasks/${review.task.id}/media/${slot.asset.id}/content`,
        label: `#${index + 1} ${SLOT_TYPE_LABEL[slot.slotType] ?? slot.slotType}`,
        isCover: slot.isCover,
      }))
    : [];

  return (
    <div className="space-y-5">
      {/* Top Filter & View Toggle */}
      <div className="studio-card flex flex-wrap items-center justify-between gap-3 p-4">
        <StudioSegmentTabs
          items={[
            { id: "all", label: "全部稿件", count: tasks.length },
            { id: "pending_review", label: "待我审核", count: pendingReviewCount },
            { id: "ready_to_publish", label: "已定稿待发", count: readyCount },
          ]}
          active={statusFilter}
          onChange={setStatusFilter}
        />

        <div className="flex items-center gap-2.5">
          <StudioSegmentTabs
            items={[
              { id: "gallery", label: "图文画廊核对" },
              { id: "phone", label: "小红书手机预览" },
            ]}
            active={viewMode}
            onChange={setViewMode}
          />
          <button
            type="button"
            onClick={() => void loadTasks()}
            className="studio-btn-secondary px-3.5 py-2 text-xs"
          >
            刷新列表
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Review Queue */}
        <aside className="studio-card p-4 lg:col-span-3">
          <p className="mb-3 px-1 text-xs font-semibold text-[#574d44]">
            审稿队列（{filteredTasks.length}）
          </p>

          {filteredTasks.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-[#e2d9cd] p-5 text-center text-xs text-[#8d8176]">
              当前筛选下暂无稿件。
              <Link href="/tasks" className="mt-2 block font-medium text-[#c9432d] underline">
                前往笔记创作台 →
              </Link>
            </div>
          ) : (
            <ul className="space-y-2.5">
              {filteredTasks.map((task) => {
                const active = task.id === selectedTaskId;
                const meta = WORK_STATUS_META[task.workStatus] ?? {
                  label: task.workStatus,
                  tone: "stone" as StudioTone,
                };
                return (
                  <li key={task.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedTaskId(task.id)}
                      className={`w-full rounded-2xl border p-3.5 text-left transition ${
                        active
                          ? "border-[#e0533c] bg-[#fff5f2] ring-1 ring-[#e0533c]/25"
                          : "border-[#ece4d9] bg-[#fcfaf7] hover:border-[#dcd1c3] hover:bg-white"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-2 text-xs font-semibold text-[#231f1c]">
                          {task.draftTitle || task.topicAngle || "未命名草稿"}
                        </span>
                      </div>
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] text-[#756a5f]">
                          {task.account.nickname}
                        </span>
                        <StudioPill tone={meta.tone}>{meta.label}</StudioPill>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Main Visual Proofing Desk */}
        <section className="min-w-0 space-y-5 lg:col-span-9">
          {feedback ? (
            <div
              className={`rounded-2xl border px-4 py-3 text-xs font-medium ${
                feedback.kind === "ok"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                  : "border-rose-200 bg-rose-50 text-rose-900"
              }`}
            >
              {feedback.text}
            </div>
          ) : null}

          {loadingReview || !review ? (
            <div className="studio-card p-10 text-center text-sm text-[#7d7267]">
              {loadingReview ? "正在加载图文画廊与审核门禁..." : "请在左侧选择一篇稿件开始审核。"}
            </div>
          ) : (
            <>
              {/* Header Bar & Hard Gate Check */}
              <div className="studio-card p-5">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#efe8de] pb-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StudioPill
                        tone={WORK_STATUS_META[review.task.workStatus]?.tone ?? "stone"}
                      >
                        {WORK_STATUS_META[review.task.workStatus]?.label ?? review.task.workStatus}
                      </StudioPill>
                      <span className="text-base font-semibold text-[#231f1c]">
                        {review.task.accountNickname}
                      </span>
                      <span className="rounded-lg bg-[#f3eee7] px-2 py-0.5 font-mono text-[11px] text-[#6b6158]">
                        {review.task.accountPlatformCode}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs text-[#7d7267]">
                      草稿修订 r{review.draft.revision} · 报价版本 V{review.task.quoteVersion} · 共{" "}
                      {review.selectedSlots.length} 张按序成图
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {(review.task.workStatus === "pending_copy" ||
                      review.task.workStatus === "editing") && (
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() =>
                          void callReviewEndpoint("submit", {}, "已生成送审快照并进入「待审核」")
                        }
                        className="studio-btn-primary px-4 py-2 text-xs disabled:opacity-50"
                      >
                        提交审核
                      </button>
                    )}

                    {(review.task.workStatus === "ready_to_publish" ||
                      review.task.workStatus === "completed") && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={reviseReason}
                          onChange={(e) => setReviseReason(e.target.value)}
                          placeholder="填写修订原因（如临时改价）"
                          className="w-52 border px-3 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() =>
                            void callReviewEndpoint(
                              "revise",
                              { reason: reviseReason.trim() || null },
                              "已发起修订：旧定稿已立即挂起，手机端已阻断旧版领取",
                            )
                          }
                          className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                        >
                          发起修订（挂起旧定稿）
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Gate Status */}
                {review.blockers.length > 0 ? (
                  <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50/80 p-4">
                    <p className="text-xs font-semibold text-rose-900">
                      有 {review.blockers.length} 项硬门禁待处理，修正后方可定稿：
                    </p>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-rose-800">
                      {review.blockers.map((b, idx) => (
                        <li key={`${b.code}-${idx}`}>{b.message}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="mt-4 flex items-center gap-2 rounded-2xl border border-[#c5e5d2] bg-[#edf7f1] px-4 py-3 text-xs font-medium text-[#1c6642]">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" />
                    全部硬门禁检查已通过（字数、风险词核验、报价版本与整图确认均有效）
                  </div>
                )}

                {review.warnings.length > 0 ? (
                  <div className="mt-3 rounded-2xl border border-[#f1dab0] bg-[#fef6e7] p-4">
                    <p className="text-xs font-semibold text-[#9b5b10]">
                      人工复核提醒（{review.warnings.length}）
                    </p>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs text-[#8a5110]">
                      {review.warnings.map((w) => (
                        <li key={w.code}>
                          {w.message}{" "}
                          {w.overridden ? "（已人工确认覆盖）" : "（定稿前请勾选确认）"}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>

              {/* Visual Content Stage: Gallery Mode OR Live Xiaohongshu Phone Preview */}
              {viewMode === "phone" ? (
                <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-12">
                  <div className="xl:col-span-5">
                    <XiaohongshuPhonePreview
                      accountNickname={review.task.accountNickname}
                      accountCode={review.task.accountPlatformCode}
                      title={review.draft.title}
                      body={review.draft.body}
                      hashtags={review.draft.hashtags}
                      slides={previewSlides}
                      quoteSummary={review.quoteItems.map(
                        (q) =>
                          `${q.itemName}${q.amount !== null ? `：${q.amount}${q.unit}` : ""}`,
                      )}
                      dateLabel="审稿预览"
                    />
                  </div>
                  <div className="studio-card space-y-4 p-5 xl:col-span-7">
                    <h3 className="text-sm font-semibold text-[#231f1c]">
                      逐图配文核对（点击图片放大）
                    </h3>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                      {review.selectedSlots.map((slot, idx) => {
                        const imgUrl = `/api/tasks/${review.task.id}/media/${slot.asset.id}/content`;
                        return (
                          <button
                            key={slot.slotId}
                            type="button"
                            onClick={() =>
                              setLightboxImage({
                                src: imgUrl,
                                caption: `第 ${idx + 1} 张 · ${SLOT_TYPE_LABEL[slot.slotType] ?? slot.slotType}（${slot.asset.width}×${slot.asset.height}）`,
                              })
                            }
                            className="group relative overflow-hidden rounded-2xl border border-[#e6ddd0] bg-[#f4efe8] text-left"
                          >
                            <img
                              src={imgUrl}
                              alt={slot.slotType}
                              className="aspect-[3/4] w-full object-cover transition-transform duration-300 group-hover:scale-105"
                            />
                            <span className="absolute top-2 left-2 rounded-full bg-black/55 px-2 py-0.5 font-mono text-[10px] text-white">
                              #{idx + 1} {slot.isCover ? "封面" : ""}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
                  {/* Left: Editorial Copy & Quote Sheet */}
                  <div className="studio-card min-w-0 space-y-4 p-5 xl:col-span-5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-[#231f1c]">标题正文与报价单</h3>
                      <span className="font-mono text-[11px] text-[#8d8176]">
                        {review.draft.body.length} 字
                      </span>
                    </div>

                    <div className="rounded-2xl border border-[#efe8de] bg-[#fcfaf7] p-4">
                      <p className="text-[11px] font-medium text-[#8d8176]">发布标题</p>
                      <p className="mt-1 text-[15px] font-semibold text-[#231f1c]">
                        {review.draft.title || "（暂未填写标题）"}
                      </p>
                      <p className="mt-3 whitespace-pre-wrap text-xs leading-relaxed text-[#49413a]">
                        {review.draft.body || "（暂未填写正文）"}
                      </p>
                      {review.draft.hashtags.length > 0 ? (
                        <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[#efe8de] pt-3">
                          {review.draft.hashtags.map((tag) => (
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

                    <div className="rounded-2xl border border-[#f0dfd4] bg-[#fdf8f4] p-4">
                      <div className="flex items-center justify-between">
                        <p className="text-xs font-semibold text-[#c44530]">
                          结构化报价单（V{review.task.quoteVersion}）
                        </p>
                        <span className="text-[11px] text-[#756a5f]">
                          正文核价：
                          {review.draft.quoteVerifiedVersion
                            ? `V${review.draft.quoteVerifiedVersion}`
                            : "未核对"}
                        </span>
                      </div>
                      {review.quoteItems.length === 0 ? (
                        <p className="mt-2 text-xs text-[#8d8176]">本篇未附带报价项目。</p>
                      ) : (
                        <ul className="mt-2.5 divide-y divide-[#f0e4d8] text-xs">
                          {review.quoteItems.map((item) => (
                            <li
                              key={item.id}
                              className="flex items-center justify-between py-2"
                            >
                              <span className="text-[#49413a]">
                                {item.itemName}
                                {item.scopeNote ? `（${item.scopeNote}）` : ""}
                              </span>
                              <span className="font-mono font-semibold text-[#231f1c]">
                                {item.amount !== null ? `${item.amount} ${item.unit}` : "待填"}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>

                  {/* Right: Real 3:4 Visual Image Gallery */}
                  <div className="studio-card min-w-0 space-y-4 p-5 xl:col-span-7">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-[#231f1c]">
                        按序 3:4 成图画廊（{review.selectedSlots.length} 张 · 点击放大）
                      </h3>
                      <span className="text-[11px] text-[#8d8176]">与手机发布顺序严格一致</span>
                    </div>

                    {review.selectedSlots.length === 0 ? (
                      <div className="rounded-2xl border border-dashed border-[#dfd5c8] p-10 text-center text-xs text-[#8d8176]">
                        当前尚无已选成图，请先在「笔记创作台」上传或生成图片。
                      </div>
                    ) : (
                      <ol className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {review.selectedSlots.map((slot, index) => {
                          const imgUrl = `/api/tasks/${review.task.id}/media/${slot.asset.id}/content`;
                          return (
                            <li
                              key={slot.slotId}
                              className="group overflow-hidden rounded-2xl border border-[#e6ddd0] bg-[#fcfaf7]"
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setLightboxImage({
                                    src: imgUrl,
                                    caption: `第 ${index + 1} 张 · ${SLOT_TYPE_LABEL[slot.slotType] ?? slot.slotType}（${slot.asset.width}×${slot.asset.height}）`,
                                  })
                                }
                                className="relative block aspect-[3/4] w-full overflow-hidden bg-[#efe8de]"
                              >
                                <img
                                  src={imgUrl}
                                  alt={`第 ${index + 1} 张成图`}
                                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                                <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5">
                                  <span className="rounded-full bg-black/60 px-2.5 py-0.5 font-mono text-[10.5px] font-semibold text-white backdrop-blur-xs">
                                    #{String(index + 1).padStart(2, "0")}
                                  </span>
                                  {slot.isCover ? (
                                    <span className="rounded-full bg-[#e0533c] px-2 py-0.5 text-[10px] font-semibold text-white">
                                      封面主图
                                    </span>
                                  ) : null}
                                </div>
                              </button>
                              <div className="space-y-1.5 p-3 text-xs">
                                <div className="flex flex-wrap items-center justify-between gap-1.5">
                                  <span className="font-semibold text-[#231f1c]">
                                    {SLOT_TYPE_LABEL[slot.slotType] ?? slot.slotType}
                                  </span>
                                  <span className="font-mono text-[10.5px] text-[#8d8176]">
                                    {slot.asset.width}×{slot.asset.height}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {slot.needsRecheck ? (
                                    <StudioPill tone="rose">待核对</StudioPill>
                                  ) : null}
                                  {slot.asset.boundQuoteVersion !== null ? (
                                    <StudioPill
                                      tone={
                                        slot.asset.fullImageConfirmedQuoteVersion ===
                                        review.task.quoteVersion
                                          ? "emerald"
                                          : "amber"
                                      }
                                    >
                                      报价 V{slot.asset.boundQuoteVersion} ·{" "}
                                      {slot.asset.fullImageConfirmedQuoteVersion ===
                                      review.task.quoteVersion
                                        ? "整图已核"
                                        : "待整图确认"}
                                    </StudioPill>
                                  ) : null}
                                </div>
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </div>
                </div>
              )}

              {/* Approval Checklist & Decision Bar */}
              {review.task.workStatus === "pending_review" ? (
                <div className="studio-card border-2 border-[#e0533c]/30 bg-white p-5">
                  <h3 className="text-sm font-semibold text-[#231f1c]">定稿前人工确认清单</h3>
                  <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#ece4d9] bg-[#fcfaf7] p-3 text-xs text-[#49413a]">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={confirmFactsAndMustKeep}
                        onChange={(e) => setConfirmFactsAndMustKeep(e.target.checked)}
                      />
                      <span>已核对施工事实、账号工种定位与必留信息无误</span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#ece4d9] bg-[#fcfaf7] p-3 text-xs text-[#49413a]">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={confirmImageCopyAlignment}
                        onChange={(e) => setConfirmImageCopyAlignment(e.target.checked)}
                      />
                      <span>已逐图核对图片画面与对应正文、AI 示意说明一致</span>
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#ece4d9] bg-[#fcfaf7] p-3 text-xs text-[#49413a]">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={confirmFinalQuotesAndOrder}
                        onChange={(e) => setConfirmFinalQuotesAndOrder(e.target.checked)}
                      />
                      <span>
                        已核对最终报价（V{review.task.quoteVersion}）、封面与图片发布顺序
                      </span>
                    </label>
                    {unoverriddenWarnings.length > 0 ? (
                      <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[#f1dab0] bg-[#fef6e7] p-3 text-xs font-medium text-[#9b5b10]">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={confirmWarningsReviewed}
                          onChange={(e) => setConfirmWarningsReviewed(e.target.checked)}
                        />
                        <span>已人工复核提醒项并确认保留当前内容</span>
                      </label>
                    ) : null}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#efe8de] pt-4">
                    <button
                      type="button"
                      disabled={
                        submitting ||
                        !review.canApprove ||
                        !confirmFactsAndMustKeep ||
                        !confirmImageCopyAlignment ||
                        !confirmFinalQuotesAndOrder ||
                        (unoverriddenWarnings.length > 0 && !confirmWarningsReviewed)
                      }
                      onClick={() =>
                        void callReviewEndpoint(
                          "approve",
                          {
                            expectedDraftRevision: review.draft.revision,
                            expectedContentHash: review.draft.contentHash,
                            expectedQuoteVersion: review.task.quoteVersion,
                            expectedSlotAssetOrder: review.expectedSlotAssetOrder,
                            confirmFactsAndMustKeep: true,
                            confirmImageCopyAlignment: true,
                            confirmFinalQuotesAndOrder: true,
                            confirmWarningsReviewed,
                          },
                          "审核通过！已冻结不可变 Release 定稿并推送至手机取稿端",
                        )
                      }
                      className="rounded-xl bg-emerald-700 px-5 py-2.5 text-xs font-semibold text-white shadow-xs transition hover:bg-emerald-600 disabled:opacity-40"
                    >
                      审核通过并定稿发布包
                    </button>

                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="填写退回修改意见（仅留工作台，不进发布文案）"
                        className="w-64 border px-3 py-2 text-xs"
                      />
                      <button
                        type="button"
                        disabled={submitting || !rejectReason.trim()}
                        onClick={() =>
                          void callReviewEndpoint(
                            "reject",
                            { reason: rejectReason.trim() },
                            "已退回创作台继续修改",
                          )
                        }
                        className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-40"
                      >
                        退回修改
                      </button>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Immutable Release History */}
              <div className="studio-card p-5">
                <h3 className="text-sm font-semibold text-[#231f1c]">
                  已冻结定稿历史（{review.releases.length} 版）
                </h3>
                {review.releases.length === 0 ? (
                  <p className="mt-2 text-xs text-[#8d8176]">
                    尚无定稿记录。审核通过后将在此永久归档该版标题、正文、报价快照与按序图片。
                  </p>
                ) : (
                  <div className="mt-3 space-y-2">
                    {review.releases.map((rel) => (
                      <div
                        key={rel.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#ece4d9] bg-[#fcfaf7] px-4 py-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <StudioPill tone="ink">V{rel.releaseNo}</StudioPill>
                          <StudioPill tone={rel.releaseStatus === "active" ? "emerald" : "stone"}>
                            {RELEASE_STATUS_LABEL[rel.releaseStatus] ?? rel.releaseStatus}
                          </StudioPill>
                          <span className="font-medium text-[#231f1c]">{rel.titleSnapshot}</span>
                        </div>
                        <span className="font-mono text-[11px] text-[#756a5f]">
                          {rel.approvedDateBj} · 报价 V{rel.quoteVersion} · {rel.assets.length} 图
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <StudioLightbox
        src={lightboxImage?.src ?? null}
        caption={lightboxImage?.caption}
        onClose={() => setLightboxImage(null)}
      />
    </div>
  );
}
