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

const WORK_STATUS_LABEL: Record<string, string> = {
  pending_copy: "待写稿",
  editing: "编辑中",
  pending_review: "待审核",
  ready_to_publish: "待发布",
  completed: "已完成",
};

const RELEASE_STATUS_LABEL: Record<string, string> = {
  active: "当前有效",
  suspended: "已挂起（修订中）",
  superseded: "已被新版替代",
  published: "已发布",
};

export function ReviewWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [review, setReview] = useState<TaskReviewSummary | null>(null);
  const [loadingReview, setLoadingReview] = useState(false);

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
      setSelectedTaskId((prev) => prev ?? parsed.data.items[0]?.id ?? null);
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
        const detailText = errParsed.success && errParsed.data.details?.length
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
    return <p className="text-sm text-slate-500">正在检查登录会话...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        请先完成电脑端登录，再查看任务审核对照与不可变定稿记录。{" "}
        <Link href="/login" className="font-medium underline">
          前往登录
        </Link>
      </div>
    );
  }

  const unoverriddenWarnings = review ? review.warnings.filter((w) => !w.overridden) : [];

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      <aside className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs lg:col-span-3">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">任务列表（{tasks.length}）</h2>
          <button
            type="button"
            onClick={() => void loadTasks()}
            className="text-xs text-slate-500 hover:text-slate-900"
          >
            刷新
          </button>
        </div>

        {tasks.length === 0 ? (
          <p className="text-xs text-slate-500">暂无任务，请先前往「任务与草稿」创建。</p>
        ) : (
          <ul className="space-y-2">
            {tasks.map((task) => {
              const active = task.id === selectedTaskId;
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedTaskId(task.id)}
                    className={`w-full rounded-md border p-3 text-left text-xs transition ${
                      active
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-medium">
                        {task.draftTitle || task.topicAngle || "未命名草稿"}
                      </span>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                          active ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"
                        }`}
                      >
                        {WORK_STATUS_LABEL[task.workStatus] ?? task.workStatus}
                      </span>
                    </div>
                    <p
                      className={`mt-1 truncate text-[11px] ${
                        active ? "text-slate-300" : "text-slate-500"
                      }`}
                    >
                      {task.account.nickname} · 报价 V{task.quoteVersion}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      <section className="space-y-5 lg:col-span-9">
        {feedback && (
          <div
            className={`rounded-md border px-4 py-3 text-xs ${
              feedback.kind === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-900"
                : "border-rose-200 bg-rose-50 text-rose-900"
            }`}
          >
            {feedback.text}
          </div>
        )}

        {loadingReview || !review ? (
          <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
            {loadingReview ? "正在加载审核对照数据..." : "请在左侧选择一个任务查看审核状态。"}
          </div>
        ) : (
          <>
            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-900 px-2 py-0.5 text-xs font-medium text-white">
                      {WORK_STATUS_LABEL[review.task.workStatus] ?? review.task.workStatus}
                    </span>
                    <span className="text-sm font-semibold text-slate-900">
                      {review.task.accountNickname}
                    </span>
                    <span className="font-mono text-xs text-slate-500">
                      ({review.task.accountPlatformCode})
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-500">
                    草稿 r{review.draft.revision} · 报价 V{review.task.quoteVersion} · Hash{" "}
                    {review.draft.contentHash.slice(0, 12)} · 模式 {review.task.imageMode}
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
                      className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      提交审核
                    </button>
                  )}

                  {(review.task.workStatus === "ready_to_publish" ||
                    review.task.workStatus === "completed") && (
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={reviseReason}
                        onChange={(e) => setReviseReason(e.target.value)}
                        placeholder="修订原因（如临时改价）"
                        className="rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() =>
                          void callReviewEndpoint(
                            "revise",
                            { reason: reviseReason.trim() || null },
                            "已发起修订：旧定稿 Release 已立即挂起（suspended）以阻断旧版领取",
                          )
                        }
                        className="rounded-md border border-amber-600 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                      >
                        发起修订（挂起旧定稿）
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {review.blockers.length > 0 ? (
                <div className="mt-4 rounded-md border border-rose-200 bg-rose-50 p-4">
                  <h3 className="text-xs font-semibold text-rose-900">
                    阻止定稿项（{review.blockers.length}）— 必须全部修正后方可定稿
                  </h3>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-rose-800">
                    {review.blockers.map((b, idx) => (
                      <li key={`${b.code}-${idx}`}>
                        <span className="font-mono text-[11px] font-semibold">[{b.code}]</span>{" "}
                        {b.message}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
                  全部硬门禁检查已满足：字数、内置检查、零客查词（与当前 content_hash 一致）、报价版本与整图确认均有效。
                </div>
              )}

              {review.warnings.length > 0 && (
                <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-4">
                  <h3 className="text-xs font-semibold text-amber-900">
                    人工复核提醒项（{review.warnings.length}）
                  </h3>
                  <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs text-amber-800">
                    {review.warnings.map((w) => (
                      <li key={w.code}>
                        {w.message} {w.overridden ? "（已在检查记录中人工覆盖）" : "（需定稿前勾选确认）"}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {review.task.workStatus === "pending_review" && (
                <div className="mt-4 space-y-3 rounded-md border border-slate-200 bg-slate-50 p-4">
                  <h3 className="text-xs font-semibold text-slate-900">审核定稿一次确认</h3>
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={confirmFactsAndMustKeep}
                      onChange={(e) => setConfirmFactsAndMustKeep(e.target.checked)}
                    />
                    已核对本篇施工事实、账号工种身份与必留信息无误
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={confirmImageCopyAlignment}
                      onChange={(e) => setConfirmImageCopyAlignment(e.target.checked)}
                    />
                    已对照确认每张图片内容与对应正文段落、AI 示意口径一致
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={confirmFinalQuotesAndOrder}
                      onChange={(e) => setConfirmFinalQuotesAndOrder(e.target.checked)}
                    />
                    已核对最终报价（V{review.task.quoteVersion}）、封面与图片发布顺序
                  </label>
                  {unoverriddenWarnings.length > 0 && (
                    <label className="flex items-center gap-2 text-xs font-medium text-amber-900">
                      <input
                        type="checkbox"
                        checked={confirmWarningsReviewed}
                        onChange={(e) => setConfirmWarningsReviewed(e.target.checked)}
                      />
                      我已人工复核上述语境提醒 / 5% 重复率 / 必留提示，确认保留
                    </label>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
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
                          "审核通过！已冻结不可变 Release 定稿并进入「待发布」",
                        )
                      }
                      className="rounded-md bg-emerald-700 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-40"
                    >
                      通过审核并冻结 Release 定稿
                    </button>

                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={rejectReason}
                        onChange={(e) => setRejectReason(e.target.value)}
                        placeholder="填写退回修改原因（仅留工作台）"
                        className="w-64 rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={submitting || !rejectReason.trim()}
                        onClick={() =>
                          void callReviewEndpoint(
                            "reject",
                            { reason: rejectReason.trim() },
                            "已退回「编辑中」（内部审核意见不会写入发布快照）",
                          )
                        }
                        className="rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-40"
                      >
                        退回修改
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
              <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
                <h3 className="text-sm font-semibold text-slate-900">成稿与报价核对</h3>
                <div>
                  <p className="text-[11px] font-medium text-slate-500">标题</p>
                  <p className="mt-1 text-sm font-medium text-slate-900">
                    {review.draft.title || "（空）"}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] font-medium text-slate-500">正文</p>
                  <pre className="mt-1 max-h-64 overflow-y-auto whitespace-pre-wrap rounded border border-slate-100 bg-slate-50 p-3 font-sans text-xs leading-relaxed text-slate-800">
                    {review.draft.body || "（空）"}
                  </pre>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {review.draft.hashtags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>

                <div className="border-t border-slate-100 pt-3">
                  <p className="text-xs font-semibold text-slate-800">
                    报价明细（V{review.task.quoteVersion} · 正文已核版本：
                    {review.draft.quoteVerifiedVersion ? `V${review.draft.quoteVerifiedVersion}` : "未核对"}
                    ）
                  </p>
                  {review.quoteItems.length === 0 ? (
                    <p className="mt-1 text-xs text-slate-500">本篇未添加报价项目。</p>
                  ) : (
                    <ul className="mt-2 divide-y divide-slate-100 text-xs">
                      {review.quoteItems.map((item) => (
                        <li key={item.id} className="flex items-center justify-between py-1.5">
                          <span>
                            {item.itemName}
                            {item.scopeNote ? `（${item.scopeNote}）` : ""}
                          </span>
                          <span className="font-mono font-semibold text-slate-900">
                            {item.amount !== null ? `${item.amount} ${item.unit}` : "待填"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
                <h3 className="text-sm font-semibold text-slate-900">
                  按序选图与封面（{review.selectedSlots.length} 张）
                </h3>
                {review.selectedSlots.length === 0 ? (
                  <p className="text-xs text-slate-500">当前尚无已选图片。</p>
                ) : (
                  <ol className="space-y-3">
                    {review.selectedSlots.map((slot, index) => (
                      <li
                        key={slot.slotId}
                        className="flex items-start gap-3 rounded border border-slate-200 p-3 text-xs"
                      >
                        <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded bg-slate-100 font-mono text-[11px] text-slate-600">
                          #{String(index + 1).padStart(2, "0")}
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-900">{slot.slotType}</span>
                            {slot.isCover && (
                              <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-white">
                                封面
                              </span>
                            )}
                            {slot.needsRecheck && (
                              <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800">
                                待核对
                              </span>
                            )}
                            {slot.asset.boundQuoteVersion !== null && (
                              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] text-blue-800">
                                报价 V{slot.asset.boundQuoteVersion} ·{" "}
                                {slot.asset.fullImageConfirmedQuoteVersion ===
                                review.task.quoteVersion
                                  ? "整图已确认"
                                  : "未整图确认"}
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] text-slate-500">
                            {slot.asset.width}×{slot.asset.height} · {slot.asset.mimeType}
                            {slot.paragraphRef ? ` · 对应段落：${slot.paragraphRef}` : ""}
                          </p>
                          {slot.asset.quoteEditRegions.length > 0 && (
                            <p className="text-[11px] text-amber-800">
                              预览标定修改行（不烧录原图）：
                              {slot.asset.quoteEditRegions
                                .map((r) => `${r.label}→${r.targetText}`)
                                .join("，")}
                            </p>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
              <h3 className="text-sm font-semibold text-slate-900">
                不可变定稿历史（{review.releases.length} 版）
              </h3>
              {review.releases.length === 0 ? (
                <p className="mt-2 text-xs text-slate-500">
                  尚无定稿 Release。通过审核后将在此冻结不可变标题、正文、报价快照与按序图片关系。
                </p>
              ) : (
                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-4">版本</th>
                        <th className="py-2 pr-4">状态</th>
                        <th className="py-2 pr-4">定稿日期（北京）</th>
                        <th className="py-2 pr-4">报价版本</th>
                        <th className="py-2 pr-4">图片数</th>
                        <th className="py-2">定稿标题快照</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {review.releases.map((rel) => (
                        <tr key={rel.id}>
                          <td className="py-2 pr-4 font-mono font-semibold">V{rel.releaseNo}</td>
                          <td className="py-2 pr-4">
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px]">
                              {RELEASE_STATUS_LABEL[rel.releaseStatus] ?? rel.releaseStatus}
                            </span>
                          </td>
                          <td className="py-2 pr-4 font-mono">{rel.approvedDateBj}</td>
                          <td className="py-2 pr-4 font-mono">
                            V{rel.quoteVersion} {rel.hasPrice ? "（含价）" : "（无价）"}
                          </td>
                          <td className="py-2 pr-4 font-mono">{rel.assets.length}</td>
                          <td className="py-2 text-slate-800">{rel.titleSnapshot}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
