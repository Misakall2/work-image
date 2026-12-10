"use client";

import {
  type Account,
  AccountListResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  type BackupHealthStatusResponse,
  BackupHealthStatusResponseSchema,
  GenericApiErrorSchema,
  MarkPostReadResponseSchema,
  type PatrolCandidateCard,
  type PatrolCandidatesDashboardResponse,
  PatrolCandidatesDashboardResponseSchema,
  PatrolRunResponseSchema,
  type Platform,
  type PostMetricsDetailResponse,
  PostMetricsDetailResponseSchema,
  type ReferencePostDetail,
  ReferencePostDetailResponseSchema,
  RetryPatrolAccountResponseSchema,
  SelectTasksFromCandidateResponseSchema,
  type TaskImageMode,
} from "@work-image/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

function formatShortTime(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function formatMetricValue(value: number | null): string {
  return value === null ? "未知" : String(value);
}

interface CandidateDetailModalState {
  card: PatrolCandidateCard;
  postDetail: ReferencePostDetail | null;
  metricsDetail: PostMetricsDetailResponse | null;
  loading: boolean;
  selectedCommentIds: string[];
  selectedAccountIds: string[];
  angleNotes: string;
  imageMode: TaskImageMode;
}

export function PatrolCandidatesWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [platform, setPlatform] = useState<Platform>("xhs");
  const [ratioThreshold, setRatioThreshold] = useState<number>(1.5);
  const [includeRead, setIncludeRead] = useState<boolean>(false);

  const [dashboard, setDashboard] = useState<PatrolCandidatesDashboardResponse | null>(null);
  const [backupHealth, setBackupHealth] = useState<BackupHealthStatusResponse | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const [detailModal, setDetailModal] = useState<CandidateDetailModalState | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        platform,
        ratioThreshold: String(ratioThreshold),
        includeRead: includeRead ? "true" : "false",
      });
      const [dashRes, accRes] = await Promise.all([
        fetch(`/api/patrol/candidates?${qs.toString()}`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch(`/api/accounts?platform=${encodeURIComponent(platform)}&page=1&pageSize=100`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
      ]);

      if (dashRes.ok) {
        const parsed = PatrolCandidatesDashboardResponseSchema.safeParse(await dashRes.json());
        if (parsed.success) {
          setDashboard(parsed.data);
        }
      }
      if (accRes.ok) {
        const parsed = AccountListResponseSchema.safeParse(await accRes.json());
        if (parsed.success) {
          const sorted = [...parsed.data.items].sort(
            (a, b) => Number(b.isMyPostingAccount) - Number(a.isMyPostingAccount),
          );
          setAccounts(sorted);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [platform, ratioThreshold, includeRead]);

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

  const loadBackupHealth = useCallback(async () => {
    try {
      const res = await fetch("/api/ops/backups/status", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.ok) {
        const parsed = BackupHealthStatusResponseSchema.safeParse(await res.json());
        if (parsed.success) {
          setBackupHealth(parsed.data);
        }
      }
    } catch {
      // Ignore transient network errors when probing backup health
    }
  }, []);

  useEffect(() => {
    if (session) {
      void loadDashboard();
      void loadBackupHealth();
    }
  }, [session, loadDashboard, loadBackupHealth]);

  const handleStartPatrol = async (mode: "manual_boot" | "history_backfill") => {
    if (!csrfToken) return;
    setBusyKey(`start-${mode}`);
    setFeedback(null);
    try {
      const res = await fetch("/api/patrol/runs", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ platform, mode }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "启动巡查失败，请稍后重试。",
        });
        return;
      }
      const parsed = PatrolRunResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        const label = mode === "history_backfill" ? "历史补录" : "近期巡查";
        setFeedback({
          kind: "ok",
          text: `已启动${label}（待处理绑定账号 ${parsed.data.enqueuedAccountCount ?? 0} 个，待补主页 ${parsed.data.run.coverage.pendingProfileCount} 个）。`,
        });
        await loadDashboard();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleRetryAccount = async (patrolRunId: string, accountId: string, nickname: string) => {
    if (!csrfToken) return;
    setBusyKey(`retry-${accountId}`);
    setFeedback(null);
    try {
      const res = await fetch(`/api/patrol/runs/${encodeURIComponent(patrolRunId)}/retry-account`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ accountId }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : `重试「${nickname}」失败。`,
        });
        return;
      }
      const parsed = RetryPatrolAccountResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setFeedback({
          kind: "ok",
          text: `已重新派发「${nickname}」单号巡查（第 ${parsed.data.attemptNo} 次观测）。`,
        });
        await loadDashboard();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleDismissCard = async (card: PatrolCandidateCard) => {
    if (!csrfToken) return;
    setBusyKey(`dismiss-${card.postId}`);
    setFeedback(null);
    try {
      // Lock human-read baseline strictly to the EXACT snapshot rendered on this card (PRD §3.3.6)
      const res = await fetch(`/api/reference-posts/${encodeURIComponent(card.postId)}/read-state`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          readType: "dismissed",
          baselineSnapshotId: card.latestSnapshotId,
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "标记「看过，暂不选」失败。",
        });
        return;
      }
      const parsed = MarkPostReadResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setFeedback({
          kind: "ok",
          text: `已收起「${card.title || card.platformPostId}」，并以当前展示快照重新累计增量。`,
        });
        await loadDashboard();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenDetail = async (card: PatrolCandidateCard) => {
    setDetailModal({
      card,
      postDetail: null,
      metricsDetail: null,
      loading: true,
      selectedCommentIds: card.newInquiryHighlights.map((h) => h.id),
      selectedAccountIds: [],
      angleNotes: "",
      imageMode: "before_after",
    });

    try {
      const [postRes, metricsRes] = await Promise.all([
        fetch(`/api/reference-posts/${encodeURIComponent(card.postId)}`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch(
          `/api/reference-posts/${encodeURIComponent(card.postId)}/metrics?ratioThreshold=${encodeURIComponent(String(ratioThreshold))}`,
          {
            credentials: "same-origin",
            cache: "no-store",
          },
        ),
      ]);

      const postParsed = postRes.ok
        ? ReferencePostDetailResponseSchema.safeParse(await postRes.json())
        : null;
      const metricsParsed = metricsRes.ok
        ? PostMetricsDetailResponseSchema.safeParse(await metricsRes.json())
        : null;

      setDetailModal((prev) =>
        prev && prev.card.postId === card.postId
          ? {
              ...prev,
              loading: false,
              postDetail: postParsed?.success ? postParsed.data.post : null,
              metricsDetail: metricsParsed?.success ? metricsParsed.data : null,
            }
          : prev,
      );

      // PRD §3.3.6: Successfully displaying detail locks human detail_viewed baseline to the exact rendered snapshotId
      if (csrfToken && postRes.ok) {
        await fetch(`/api/reference-posts/${encodeURIComponent(card.postId)}/read-state`, {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrfToken,
          },
          body: JSON.stringify({
            readType: "detail_viewed",
            baselineSnapshotId: card.latestSnapshotId,
          }),
        });
        void loadDashboard();
      }
    } catch {
      setDetailModal((prev) => (prev ? { ...prev, loading: false } : null));
    }
  };

  const handleCreateTasksFromCandidate = async () => {
    if (!detailModal || !csrfToken) return;
    if (detailModal.selectedAccountIds.length === 0) {
      setFeedback({ kind: "err", text: "请至少选择一个目标发布账号。" });
      return;
    }

    setBusyKey("select-tasks");
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/patrol/candidates/${encodeURIComponent(detailModal.card.postId)}/select-tasks`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrfToken,
          },
          body: JSON.stringify({
            targetAccountIds: detailModal.selectedAccountIds,
            selectedCommentIds: detailModal.selectedCommentIds,
            angleNotes: detailModal.angleNotes.trim() || undefined,
            imageMode: detailModal.imageMode,
            baselineSnapshotId: detailModal.card.latestSnapshotId,
          }),
        },
      );
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "生成多账号任务失败。",
        });
        return;
      }
      const parsed = SelectTasksFromCandidateResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        const names = parsed.data.createdTasks.map((t) => t.targetAccountNickname).join("、");
        setFeedback({
          kind: "ok",
          text: `已为 ${parsed.data.createdTasks.length} 个账号（${names}）生成独立任务，带入 ${parsed.data.selectedCommentCount} 条业主评论，可前往「任务与草稿」继续写稿。`,
        });
        setDetailModal(null);
        await loadDashboard();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const toggleCommentId = (commentId: string) => {
    setDetailModal((prev) => {
      if (!prev) return null;
      const exists = prev.selectedCommentIds.includes(commentId);
      return {
        ...prev,
        selectedCommentIds: exists
          ? prev.selectedCommentIds.filter((id) => id !== commentId)
          : [...prev.selectedCommentIds, commentId],
      };
    });
  };

  const toggleAccountId = (accountId: string) => {
    setDetailModal((prev) => {
      if (!prev) return null;
      const exists = prev.selectedAccountIds.includes(accountId);
      return {
        ...prev,
        selectedAccountIds: exists
          ? prev.selectedAccountIds.filter((id) => id !== accountId)
          : [...prev.selectedAccountIds, accountId],
      };
    });
  };

  if (authLoading) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
        正在校验登录状态与今日候选...
      </section>
    );
  }

  if (!session) {
    return (
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">今日巡查候选与旧帖回流</h2>
            <p className="mt-1 text-sm text-slate-600">
              登录后可查看公司账号巡查进度、「高于平时」「旧帖回流」「值得看看」候选卡片，并一键勾选业主评论分发到多个目标账号。
            </p>
          </div>
          <Link
            href="/login"
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
          >
            前往登录
          </Link>
        </div>
      </section>
    );
  }

  const overview = dashboard?.patrolOverview;

  const renderCard = (card: PatrolCandidateCard, accent: "emerald" | "amber" | "slate") => {
    const badgeCls =
      accent === "emerald"
        ? "bg-emerald-50 text-emerald-800 border-emerald-200"
        : accent === "amber"
          ? "bg-amber-50 text-amber-800 border-amber-200"
          : "bg-slate-100 text-slate-700 border-slate-200";
    const bucketLabel =
      card.bucket === "above_normal"
        ? "高于平时"
        : card.bucket === "old_post_reflow"
          ? "旧帖回流"
          : "值得看看";

    return (
      <article
        key={card.postId}
        className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-4 shadow-xs"
      >
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`rounded border px-2 py-0.5 text-xs font-medium ${badgeCls}`}>
                {bucketLabel}
              </span>
              {card.dayAge !== null && (
                <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                  第 {card.dayAge} 天
                </span>
              )}
              {card.bodyFetchStatus === "missing" && (
                <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800">
                  缺正文
                </span>
              )}
              {card.isRead && (
                <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-500">
                  已看过
                </span>
              )}
            </div>
            <span className="text-xs text-slate-500">
              观察：{formatShortTime(card.latestObservedAt)}
            </span>
          </div>

          <h4 className="mt-2.5 text-sm font-semibold text-slate-900">
            {card.title || `（无标题 · ${card.platformPostId}）`}
          </h4>
          <p className="mt-1 text-xs text-slate-600">
            {card.accountNickname}（<span className="font-mono">{card.accountPlatformCode}</span>）
            {card.publishedDateBj ? ` · 发布于 ${card.publishedDateBj}` : " · 发布日未知"}
          </p>

          <div className="mt-3 grid grid-cols-2 gap-2 rounded bg-slate-50 p-2.5 text-xs">
            <div>
              <span className="text-slate-500">点赞：</span>
              <strong className="font-mono text-slate-900">
                {formatMetricValue(card.likesCount)}
              </strong>
              {card.oldPostDeltaEvaluation && card.bucket === "old_post_reflow" && (
                <span className="ml-1.5 text-amber-700">
                  （{card.oldPostDeltaEvaluation.likesDelta !== null ? `+${card.oldPostDeltaEvaluation.likesDelta}` : "增量未知"}）
                </span>
              )}
            </div>
            <div>
              <span className="text-slate-500">评论：</span>
              <strong className="font-mono text-slate-900">
                {formatMetricValue(card.commentsCount)}
              </strong>
              {card.oldPostDeltaEvaluation && card.bucket === "old_post_reflow" && (
                <span className="ml-1.5 text-amber-700">
                  （{card.oldPostDeltaEvaluation.commentsDelta !== null ? `+${card.oldPostDeltaEvaluation.commentsDelta}` : "增量未知"}）
                </span>
              )}
            </div>
          </div>

          <p className="mt-2.5 text-xs leading-relaxed text-slate-700">{card.reasonSummary}</p>

          {card.newInquiryHighlights.length > 0 && (
            <div className="mt-2.5 space-y-1.5 rounded border border-amber-200 bg-amber-50/70 p-2.5">
              <p className="text-xs font-medium text-amber-900">可核实的新增询价/接单评论：</p>
              {card.newInquiryHighlights.map((inq) => (
                <p key={inq.id} className="text-xs text-amber-950">
                  「{inq.content}」
                  <span className="ml-1 text-[11px] text-amber-700">
                    — {inq.authorName || "匿名业主"} · {formatShortTime(inq.commentedAt)}
                  </span>
                </p>
              ))}
            </div>
          )}
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => void handleOpenDetail(card)}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
          >
            查看详情与选题
          </button>
          <button
            type="button"
            disabled={busyKey === `dismiss-${card.postId}`}
            onClick={() => void handleDismissCard(card)}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {busyKey === `dismiss-${card.postId}` ? "处理中..." : "看过，暂不选"}
          </button>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-6">
      {/* 0. Daily Backup Anomaly Banner (Tech Spec §4.2) */}
      {backupHealth?.needsAlertBanner && (
        <section
          role="alert"
          className="rounded-lg border border-rose-300 bg-rose-50 px-5 py-3.5 text-rose-900 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-rose-900">
                数据备份异常（{backupHealth.alertReason === "BACKUP_FAILED" ? "备份失败" : "当日漏跑"}）
              </p>
              <p className="mt-0.5 text-xs text-rose-800">
                {backupHealth.alertMessage ??
                  `今日（${backupHealth.todayDateBj}）尚未检测到校验通过的 PostgreSQL 备份记录。`}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void loadBackupHealth()}
              className="rounded-md border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-100"
            >
              重新检查备份状态
            </button>
          </div>
        </section>
      )}

      {/* 1. Company Patrol Overview */}
      <section className="rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">公司巡查进度与候选总览</h2>
            <p className="mt-1 text-xs text-slate-500">
              当前登录：{session.user.username}（{session.device.deviceName}） · 北京日期：
              {dashboard?.todayBeijingDate ?? "—"} · 仅打开首页不会标记已读
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleStartPatrol("manual_boot")}
              className="rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busyKey === "start-manual_boot" ? "启动中..." : "一键启动近 14 天巡查"}
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleStartPatrol("history_backfill")}
              className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {busyKey === "start-history_backfill" ? "启动中..." : "发起历史补录"}
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`mt-4 rounded-md border px-3.5 py-2.5 text-xs ${
              feedback.kind === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">公司账号总数</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">
              {overview?.totalAccounts ?? 0}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              已绑主页 {overview?.boundProfileCount ?? 0} 个
            </p>
          </div>

          <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">待补主页</p>
            <p className="mt-1 text-xl font-semibold text-amber-700">
              {overview?.pendingProfileCount ?? 0}
            </p>
            <Link
              href="/accounts"
              className="mt-0.5 inline-block text-[11px] font-medium text-sky-700 hover:underline"
            >
              去集中补录 →
            </Link>
          </div>

          <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">我的固定发帖名单</p>
            <p className="mt-1 text-xl font-semibold text-slate-900">
              {overview?.fixedPostingCount ?? 0}
            </p>
            <Link
              href="/schedules"
              className="mt-0.5 inline-block text-[11px] font-medium text-sky-700 hover:underline"
            >
              查看今日排期 →
            </Link>
          </div>

          <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <p className="text-xs text-slate-500">当前活跃候选</p>
            <p className="mt-1 text-xl font-semibold text-emerald-700">
              {dashboard?.counts.totalActiveCandidates ?? 0}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              高于平时 {dashboard?.counts.aboveNormalCount ?? 0} · 回流{" "}
              {dashboard?.counts.oldPostReflowCount ?? 0}
            </p>
          </div>
        </div>

        {/* Separate Recent Patrol & History Backfill Progress (PRD §3.3.1) */}
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-md border border-slate-200 p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-800">近期巡查（近 14 天）</span>
              <span className="text-slate-500">
                {overview?.latestRecentRun
                  ? formatShortTime(overview.latestRecentRun.startedAt)
                  : "暂无记录"}
              </span>
            </div>
            {overview?.latestRecentRun ? (
              <p className="mt-1.5 text-slate-600">
                有效覆盖{" "}
                <strong className="font-mono text-slate-900">
                  {overview.latestRecentRun.coverage.validCount}/
                  {overview.latestRecentRun.coverage.totalAccounts}
                </strong>
                （部分可读 {overview.latestRecentRun.coverage.partialCount} · 失败{" "}
                {overview.latestRecentRun.coverage.failedCount} · 待补主页{" "}
                {overview.latestRecentRun.coverage.pendingProfileCount}）
              </p>
            ) : (
              <p className="mt-1.5 text-slate-500">尚未执行过近期巡查。</p>
            )}
          </div>

          <div className="rounded-md border border-slate-200 p-3 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-medium text-slate-800">历史作品补录（&gt; 14 天）</span>
              <span className="text-slate-500">
                {overview?.latestHistoryRun
                  ? formatShortTime(overview.latestHistoryRun.startedAt)
                  : "暂无记录"}
              </span>
            </div>
            {overview?.latestHistoryRun ? (
              <p className="mt-1.5 text-slate-600">
                已完成{" "}
                <strong className="font-mono text-slate-900">
                  {overview.latestHistoryRun.coverage.validCount}/
                  {overview.latestHistoryRun.coverage.totalAccounts}
                </strong>
                （历史补录不阻断近期候选查看）
              </p>
            ) : (
              <p className="mt-1.5 text-slate-500">尚未发起过历史作品补录。</p>
            )}
          </div>
        </div>

        {/* Failed / Partial accounts single-account retry strip */}
        {overview && overview.failedAccounts.length > 0 && (
          <div className="mt-4 rounded-md border border-rose-200 bg-rose-50/70 p-3">
            <p className="text-xs font-medium text-rose-900">
              本轮巡查异常账号（{overview.failedAccounts.length} 个，可单独重试）：
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {overview.failedAccounts.map((item) => (
                <div
                  key={`${item.patrolRunId}-${item.accountId}`}
                  className="flex items-center gap-2 rounded border border-rose-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <span className="font-medium text-slate-900">{item.accountNickname}</span>
                  <span className="font-mono text-slate-500">{item.accountPlatformCode}</span>
                  <span className="text-rose-700">
                    {item.status === "failed"
                      ? item.errorCode || "失败"
                      : `缺项: ${item.missingFields.join(",") || "partial"}`}
                  </span>
                  <button
                    type="button"
                    disabled={busyKey === `retry-${item.accountId}`}
                    onClick={() =>
                      void handleRetryAccount(
                        item.patrolRunId,
                        item.accountId,
                        item.accountNickname,
                      )
                    }
                    className="rounded bg-rose-700 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-rose-800 disabled:opacity-50"
                  >
                    单号重试
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 2. Filter Bar */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-slate-700">
            <span>平台</span>
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value as Platform)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            >
              <option value="xhs">小红书</option>
              <option value="douyin">抖音</option>
            </select>
          </label>

          <label className="flex items-center gap-1.5 text-slate-700">
            <span>高于平时门槛</span>
            <select
              value={String(ratioThreshold)}
              onChange={(e) => setRatioThreshold(Number(e.target.value))}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
            >
              <option value="1.5">1.5 倍中位数（默认）</option>
              <option value="2">2.0 倍中位数（候选较多时）</option>
            </select>
          </label>

          <label className="flex cursor-pointer items-center gap-1.5 text-slate-700">
            <input
              type="checkbox"
              checked={includeRead}
              onChange={(e) => setIncludeRead(e.target.checked)}
              className="rounded border-slate-300"
            />
            <span>显示已看过的近期候选</span>
          </label>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadDashboard()}
          className="rounded border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {loading ? "刷新中..." : "刷新候选"}
        </button>
      </section>

      {/* 3. Empty State or 3 Candidate Buckets */}
      {dashboard && dashboard.counts.totalActiveCandidates === 0 ? (
        <section className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center">
          <p className="text-sm font-medium text-slate-800">当前暂无待处理候选</p>
          <p className="mt-1.5 text-xs text-slate-500">
            {dashboard.emptyStateReason ?? "已评估范围内暂无符合条件的候选作品。"}
          </p>
        </section>
      ) : (
        <div className="space-y-6">
          {/* Above Normal */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                高于平时（{dashboard?.aboveNormal.length ?? 0}）
              </h3>
              <span className="text-xs text-slate-500">
                同账号同日龄 ≥ 5 篇对比，且点赞 ≥ {ratioThreshold}x 或评论 ≥ {ratioThreshold}x 且 +3
              </span>
            </div>
            {dashboard && dashboard.aboveNormal.length > 0 ? (
              <div className="grid gap-4 md:grid-cols-2">
                {dashboard.aboveNormal.map((card) => renderCard(card, "emerald"))}
              </div>
            ) : (
              <p className="rounded border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
                当前倍数（{ratioThreshold}x）下暂无「高于平时」候选。
              </p>
            )}
          </section>

          {/* Old Post Reflow */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                旧帖回流（{dashboard?.oldPostReflow.length ?? 0}）
              </h3>
              <span className="text-xs text-slate-500">
                相对人工已读快照（未读则首次收录）新增 ≥ 20 赞 / ≥ 3 评 / ≥ 1 条明确询价
              </span>
            </div>
            {dashboard && dashboard.oldPostReflow.length > 0 ? (
              <div className="grid gap-4 md:grid-cols-2">
                {dashboard.oldPostReflow.map((card) => renderCard(card, "amber"))}
              </div>
            ) : (
              <p className="rounded border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
                暂无触发回流门槛的旧帖（首次收录及无新增互动的旧帖保留在参考作品库）。
              </p>
            )}
          </section>

          {/* Worth Watching */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                值得看看（{dashboard?.worthWatching.length ?? 0}）
              </h3>
              <span className="text-xs text-slate-500">
                同日龄样本不足 5 篇、中位数为 0 或暂未达倍数门槛的近期作品
              </span>
            </div>
            {dashboard && dashboard.worthWatching.length > 0 ? (
              <div className="grid gap-4 md:grid-cols-2">
                {dashboard.worthWatching.map((card) => renderCard(card, "slate"))}
              </div>
            ) : (
              <p className="rounded border border-slate-200 bg-white px-4 py-3 text-xs text-slate-500">
                暂无「值得看看」近期作品。
              </p>
            )}
          </section>
        </div>
      )}

      {/* 4. Candidate Detail & Multi-Account Selection Drawer */}
      {detailModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-end bg-slate-900/40">
          <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <p className="text-xs text-slate-500">
                  {detailModal.card.accountNickname} · {detailModal.card.accountPlatformCode} ·
                  已锁定人工已读基准快照
                </p>
                <h3 className="mt-1 text-base font-semibold text-slate-900">
                  {detailModal.card.title || detailModal.card.platformPostId}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setDetailModal(null)}
                className="rounded border border-slate-300 px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-50"
              >
                关闭
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto px-6 py-5 text-sm">
              {detailModal.loading ? (
                <p className="text-xs text-slate-500">正在加载原文、快照与评论...</p>
              ) : (
                <>
                  {/* Original body */}
                  <section>
                    <div className="flex items-center justify-between">
                      <h4 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                        参考原文
                      </h4>
                      {detailModal.postDetail?.bodyFetchStatus === "missing" && (
                        <Link
                          href="/reference-posts"
                          className="text-xs font-medium text-amber-700 hover:underline"
                        >
                          正文缺失，前往参考作品库人工补录 →
                        </Link>
                      )}
                    </div>
                    <div className="mt-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed whitespace-pre-wrap text-slate-800">
                      {detailModal.postDetail?.body || "（该作品暂无正文内容，可先人工补录或直接按标题/评论选题）"}
                    </div>
                  </section>

                  {/* Checkable owner comments */}
                  <section>
                    <h4 className="text-xs font-semibold tracking-wide text-slate-700 uppercase">
                      勾选有价值的业主评论（进入「本篇要回答的问题」）
                    </h4>
                    {detailModal.metricsDetail && detailModal.metricsDetail.comments.length > 0 ? (
                      <ul className="mt-2 space-y-2">
                        {detailModal.metricsDetail.comments.map((cmt) => {
                          const checked = detailModal.selectedCommentIds.includes(cmt.id);
                          return (
                            <li
                              key={cmt.id}
                              className="rounded-md border border-slate-200 p-2.5 text-xs"
                            >
                              <label className="flex cursor-pointer items-start gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleCommentId(cmt.id)}
                                  className="mt-0.5 rounded border-slate-300"
                                />
                                <div className="flex-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium text-slate-800">
                                      {cmt.authorName || "匿名业主"}
                                    </span>
                                    {cmt.isInquiryDetected && (
                                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900">
                                        询价 / 接单
                                      </span>
                                    )}
                                    {cmt.isTraceable ? (
                                      <span className="text-[11px] text-slate-500">
                                        {formatShortTime(cmt.commentedAt)}
                                      </span>
                                    ) : (
                                      <span className="text-[11px] text-slate-400">
                                        不可追溯时间
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 text-slate-700">{cmt.content}</p>
                                </div>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className="mt-2 text-xs text-slate-500">当前暂无已收录评论。</p>
                    )}
                  </section>

                  {/* Multi-account task creation */}
                  <section className="rounded-md border border-slate-200 bg-slate-50 p-4">
                    <h4 className="text-xs font-semibold tracking-wide text-slate-800 uppercase">
                      用这篇做选题（多选目标账号生成独立任务）
                    </h4>
                    <p className="mt-1 text-xs text-slate-500">
                      每个账号将生成独立任务与隔离的账号资料快照，共同关联此参考作品与已勾选业主问题。
                    </p>

                    <div className="mt-3 max-h-44 space-y-1.5 overflow-y-auto rounded border border-slate-200 bg-white p-2.5">
                      {accounts.map((acc) => {
                        const checked = detailModal.selectedAccountIds.includes(acc.id);
                        return (
                          <label
                            key={acc.id}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-slate-50"
                          >
                            <span className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleAccountId(acc.id)}
                                className="rounded border-slate-300"
                              />
                              <span className="font-medium text-slate-900">{acc.nickname}</span>
                              <span className="font-mono text-slate-500">
                                {acc.platformAccountCode}
                              </span>
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {[acc.city, acc.tradeRole].filter(Boolean).join(" · ")}
                              {acc.isMyPostingAccount ? " · 固定发帖" : ""}
                            </span>
                          </label>
                        );
                      })}
                      {accounts.length === 0 && (
                        <p className="text-xs text-slate-500">暂无可选账号。</p>
                      )}
                    </div>

                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                      <label className="block text-xs text-slate-700">
                        <span>配图模式</span>
                        <select
                          value={detailModal.imageMode}
                          onChange={(e) =>
                            setDetailModal((prev) =>
                              prev
                                ? { ...prev, imageMode: e.target.value as TaskImageMode }
                                : null,
                            )
                          }
                          className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        >
                          <option value="before_after">前后对比图（默认）</option>
                          <option value="standalone">独立案例图</option>
                        </select>
                      </label>

                      <label className="block text-xs text-slate-700">
                        <span>借鉴角度备注（可选）</span>
                        <input
                          type="text"
                          value={detailModal.angleNotes}
                          onChange={(e) =>
                            setDetailModal((prev) =>
                              prev ? { ...prev, angleNotes: e.target.value } : null,
                            )
                          }
                          placeholder="如：突出贵阳工长透明工价与节点实拍"
                          className="mt-1 w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </label>
                    </div>
                  </section>
                </>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3.5">
              <span className="text-xs text-slate-500">
                已选 {detailModal.selectedAccountIds.length} 个目标账号 ·{" "}
                {detailModal.selectedCommentIds.length} 条业主评论
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDetailModal(null)}
                  className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={busyKey === "select-tasks" || detailModal.selectedAccountIds.length === 0}
                  onClick={() => void handleCreateTasksFromCandidate()}
                  className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {busyKey === "select-tasks" ? "生成中..." : "用这篇做选题"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
