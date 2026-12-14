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
import { pickEditorialCover } from "./StudioDemoVisuals";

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
      <section className="studio-card flex items-center gap-3 p-8 text-sm text-[#7d7267]">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#e0533c]/30 border-t-[#e0533c]" />
        正在加载今日巡查进度与候选...
      </section>
    );
  }

  if (!session) {
    return (
      <section className="studio-card overflow-hidden p-8">
        <div className="flex flex-wrap items-center justify-between gap-6">
          <div className="max-w-xl">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#f2d3cb] bg-[#fdf2ef] px-2.5 py-0.5 text-[11px] font-medium text-[#c44530]">
              欢迎使用匠图工坊
            </span>
            <h2 className="mt-3 text-xl font-semibold text-[#231f1c]">
              登录后开启今日巡查与内容创作
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-[#6b6158]">
              查看全部公司账号的近期巡查进度，自动筛选「高于平时」「旧帖回流」「值得看看」爆款候选，勾选业主真实评论并分发到目标账号开始写稿与配图。
            </p>
          </div>
          <Link href="/login" className="studio-btn-primary px-6 py-3 text-sm">
            登录创作工作台 →
          </Link>
        </div>
      </section>
    );
  }

  const overview = dashboard?.patrolOverview;

  const renderCard = (card: PatrolCandidateCard, accent: "emerald" | "amber" | "slate") => {
    const badgeCls =
      accent === "emerald"
        ? "bg-[#fdf1ee] text-[#c44530] border-[#f4cdc4]"
        : accent === "amber"
          ? "bg-[#fef6e6] text-[#9a5b13] border-[#f2d8a7]"
          : "bg-[#f3eee7] text-[#5c5249] border-[#e3d9cc]";
    const bucketLabel =
      card.bucket === "above_normal"
        ? "高于平时"
        : card.bucket === "old_post_reflow"
          ? "旧帖回流"
          : "值得看看";

    const cover = pickEditorialCover(`${card.title ?? ""} ${card.accountNickname}`);

    return (
      <article
        key={card.postId}
        className="studio-card studio-card-hover group flex flex-col justify-between overflow-hidden"
      >
        <div>
          {/* Xiaohongshu Editorial Cover Header */}
          <div
            onClick={() => void handleOpenDetail(card)}
            className="relative aspect-[4/3] w-full cursor-pointer overflow-hidden bg-[#efe8de]"
          >
            <img
              src={cover.src}
              alt={card.title || card.accountNickname}
              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
            />
            <div className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/45 to-transparent" />
            <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/60 to-transparent" />

            <div className="absolute top-3 left-3 flex flex-wrap items-center gap-1.5">
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold shadow-xs backdrop-blur-xs ${badgeCls}`}
              >
                {bucketLabel}
              </span>
              {card.dayAge !== null && (
                <span className="rounded-full bg-black/45 px-2 py-0.5 text-[10.5px] font-medium text-white backdrop-blur-xs">
                  第 {card.dayAge} 天
                </span>
              )}
              {card.bodyFetchStatus === "missing" && (
                <span className="rounded-full bg-amber-500/90 px-2 py-0.5 text-[10.5px] font-medium text-white">
                  缺正文
                </span>
              )}
              {card.isRead && (
                <span className="rounded-full bg-white/85 px-2 py-0.5 text-[10.5px] text-[#574d44]">
                  已看过
                </span>
              )}
            </div>

            <div className="absolute right-3 bottom-3 left-3 flex items-center justify-between text-[11px] font-medium text-white">
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-black/45 px-2.5 py-0.5 backdrop-blur-xs">
                  ♥ {formatMetricValue(card.likesCount)}
                  {card.oldPostDeltaEvaluation?.likesDelta ? (
                    <span className="ml-1 text-amber-300">
                      +{card.oldPostDeltaEvaluation.likesDelta}
                    </span>
                  ) : null}
                </span>
                <span className="rounded-full bg-black/45 px-2.5 py-0.5 backdrop-blur-xs">
                  💬 {formatMetricValue(card.commentsCount)}
                  {card.oldPostDeltaEvaluation?.commentsDelta ? (
                    <span className="ml-1 text-amber-300">
                      +{card.oldPostDeltaEvaluation.commentsDelta}
                    </span>
                  ) : null}
                </span>
              </div>
              <span className="font-mono text-[10px] text-white/85">
                {formatShortTime(card.latestObservedAt)}
              </span>
            </div>
          </div>

          <div className="p-4">
            <h4
              onClick={() => void handleOpenDetail(card)}
              className="line-clamp-2 cursor-pointer text-[14.5px] leading-snug font-semibold text-[#231f1c] group-hover:text-[#c9432d]"
            >
              {card.title || `（无标题 · ${card.platformPostId}）`}
            </h4>
            <div className="mt-2 flex items-center gap-2 text-xs text-[#7d7267]">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#f5e7e1] text-[10px] font-semibold text-[#c44530]">
                {card.accountNickname.slice(0, 1)}
              </span>
              <span className="truncate font-medium text-[#4f463e]">{card.accountNickname}</span>
              <span className="ml-auto shrink-0 font-mono text-[10.5px] text-[#92867a]">
                {card.publishedDateBj ?? "日期未知"}
              </span>
            </div>

            <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-[#6b6158]">
              {card.reasonSummary}
            </p>

            {card.newInquiryHighlights.length > 0 && (
              <div className="mt-3 space-y-1.5 rounded-xl border border-[#f2d8a7] bg-[#fffaf0] p-3">
                <p className="text-[11px] font-semibold text-[#9a5b13]">业主新询价线索</p>
                {card.newInquiryHighlights.slice(0, 2).map((inq) => (
                  <p key={inq.id} className="line-clamp-2 text-xs leading-relaxed text-[#4f3918]">
                    「{inq.content}」
                    <span className="ml-1 text-[10.5px] text-[#9a7138]">
                      — {inq.authorName || "匿名业主"}
                    </span>
                  </p>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[#f0e9df] bg-[#fcfaf7] px-4 py-3">
          <button
            type="button"
            onClick={() => void handleOpenDetail(card)}
            className="studio-btn-primary px-3.5 py-1.5 text-xs"
          >
            查看详情并选题
          </button>
          <button
            type="button"
            disabled={busyKey === `dismiss-${card.postId}`}
            onClick={() => void handleDismissCard(card)}
            className="studio-btn-secondary px-3 py-1.5 text-xs disabled:opacity-50"
          >
            {busyKey === `dismiss-${card.postId}` ? "处理中..." : "暂不选"}
          </button>
        </div>
      </article>
    );
  };

  return (
    <div className="space-y-6">
      {/* 0. Compact Daily Backup Status Pill (only shown on anomaly) */}
      {backupHealth?.needsAlertBanner && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#f1dab0] bg-[#fef8eb] px-4 py-2.5 text-xs text-[#8a5110]"
        >
          <div className="flex items-center gap-2.5">
            <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
            <span>
              <strong>今日自动备份待补跑</strong>：
              {backupHealth.alertMessage ??
                `尚未检测到 ${backupHealth.todayDateBj} 的自动备份记录。`}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void loadBackupHealth()}
            className="rounded-lg border border-[#e7ca94] bg-white px-2.5 py-1 text-[11px] font-medium text-[#8a5110] hover:bg-[#fffaf0]"
          >
            重新检测
          </button>
        </section>
      )}

      {/* 1. Company Patrol Overview */}
      <section className="studio-card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#231f1c]">公司账号巡查与选题总览</h2>
            <p className="mt-1 text-xs text-[#7d7267]">
              当前登录：{session.user.username}（{session.device.deviceName}） · 北京日期：
              {dashboard?.todayBeijingDate ?? "—"} · 仅浏览首页不会标记已读
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleStartPatrol("manual_boot")}
              className="studio-btn-primary px-4 py-2 text-xs disabled:opacity-50"
            >
              {busyKey === "start-manual_boot" ? "启动中..." : "一键启动近 14 天巡查"}
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => void handleStartPatrol("history_backfill")}
              className="studio-btn-secondary px-4 py-2 text-xs disabled:opacity-50"
            >
              {busyKey === "start-history_backfill" ? "启动中..." : "发起历史补录"}
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`mt-4 rounded-xl border px-4 py-3 text-xs ${
              feedback.kind === "ok"
                ? "border-[#cde6d7] bg-[#eef7f1] text-[#1d5e3c]"
                : "border-[#f3c5c1] bg-[#fdf2f1] text-[#8c231c]"
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="mt-5 grid grid-cols-2 gap-3.5 sm:grid-cols-4">
          <div className="rounded-2xl border border-[#ece4d9] bg-[#faf7f2] p-4">
            <p className="text-xs font-medium text-[#7d7267]">公司账号总数</p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#231f1c]">
              {overview?.totalAccounts ?? 0}
            </p>
            <p className="mt-1 text-[11px] text-[#85796e]">
              已绑主页 {overview?.boundProfileCount ?? 0} 个
            </p>
          </div>

          <div className="rounded-2xl border border-[#f2dec0] bg-[#fffaf0] p-4">
            <p className="text-xs font-medium text-[#9a5b13]">待补主页链接</p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#b86714]">
              {overview?.pendingProfileCount ?? 0}
            </p>
            <Link
              href="/accounts"
              className="mt-1 inline-block text-[11px] font-medium text-[#c9432d] hover:underline"
            >
              去集中补录 →
            </Link>
          </div>

          <div className="rounded-2xl border border-[#ece4d9] bg-[#faf7f2] p-4">
            <p className="text-xs font-medium text-[#7d7267]">我的固定发帖名单</p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#231f1c]">
              {overview?.fixedPostingCount ?? 0}
            </p>
            <Link
              href="/schedules"
              className="mt-1 inline-block text-[11px] font-medium text-[#c9432d] hover:underline"
            >
              查看今日排期 →
            </Link>
          </div>

          <div className="rounded-2xl border border-[#f4cdc4] bg-[#fdf2ef] p-4">
            <p className="text-xs font-medium text-[#b63c28]">当前活跃候选</p>
            <p className="mt-2 font-mono text-2xl font-semibold text-[#c9432d]">
              {dashboard?.counts.totalActiveCandidates ?? 0}
            </p>
            <p className="mt-1 text-[11px] text-[#9c4c3c]">
              高于平时 {dashboard?.counts.aboveNormalCount ?? 0} · 回流{" "}
              {dashboard?.counts.oldPostReflowCount ?? 0}
            </p>
          </div>
        </div>

        {/* Separate Recent Patrol & History Backfill Progress (PRD §3.3.1) */}
        <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
          <div className="rounded-2xl border border-[#ece4d9] bg-[#fffdfa] p-4 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#3d352e]">近期巡查（近 14 天）</span>
              <span className="rounded-full bg-[#f3eee7] px-2 py-0.5 text-[11px] text-[#7d7267]">
                {overview?.latestRecentRun
                  ? formatShortTime(overview.latestRecentRun.startedAt)
                  : "暂无记录"}
              </span>
            </div>
            {overview?.latestRecentRun ? (
              <p className="mt-2 text-[#574d44]">
                有效覆盖{" "}
                <strong className="font-mono text-[#231f1c]">
                  {overview.latestRecentRun.coverage.validCount}/
                  {overview.latestRecentRun.coverage.totalAccounts}
                </strong>
                （部分可读 {overview.latestRecentRun.coverage.partialCount} · 失败{" "}
                {overview.latestRecentRun.coverage.failedCount} · 待补主页{" "}
                {overview.latestRecentRun.coverage.pendingProfileCount}）
              </p>
            ) : (
              <p className="mt-2 text-[#8b8075]">尚未执行过近期巡查，点击右上角即可启动。</p>
            )}
          </div>

          <div className="rounded-2xl border border-[#ece4d9] bg-[#fffdfa] p-4 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#3d352e]">历史作品补录（&gt; 14 天）</span>
              <span className="rounded-full bg-[#f3eee7] px-2 py-0.5 text-[11px] text-[#7d7267]">
                {overview?.latestHistoryRun
                  ? formatShortTime(overview.latestHistoryRun.startedAt)
                  : "暂无记录"}
              </span>
            </div>
            {overview?.latestHistoryRun ? (
              <p className="mt-2 text-[#574d44]">
                已完成{" "}
                <strong className="font-mono text-[#231f1c]">
                  {overview.latestHistoryRun.coverage.validCount}/
                  {overview.latestHistoryRun.coverage.totalAccounts}
                </strong>
                （历史补录不阻断近期候选查看）
              </p>
            ) : (
              <p className="mt-2 text-[#8b8075]">尚未发起过历史作品补录。</p>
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
      <section className="studio-card flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs">
        <div className="flex flex-wrap items-center gap-4">
          <label className="flex items-center gap-2 text-[#574d44]">
            <span className="font-medium">平台</span>
            <select
              value={platform}
              onChange={(e) => setPlatform(e.target.value as Platform)}
              className="border px-3 py-1.5 text-xs text-[#231f1c]"
            >
              <option value="xhs">小红书</option>
              <option value="douyin">抖音</option>
            </select>
          </label>

          <label className="flex items-center gap-2 text-[#574d44]">
            <span className="font-medium">高于平时门槛</span>
            <select
              value={String(ratioThreshold)}
              onChange={(e) => setRatioThreshold(Number(e.target.value))}
              className="border px-3 py-1.5 text-xs text-[#231f1c]"
            >
              <option value="1.5">1.5 倍中位数（默认）</option>
              <option value="2">2.0 倍中位数（候选较多时）</option>
            </select>
          </label>

          <label className="flex cursor-pointer items-center gap-2 text-[#574d44]">
            <input
              type="checkbox"
              checked={includeRead}
              onChange={(e) => setIncludeRead(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[#e0533c]"
            />
            <span>显示已看过的近期候选</span>
          </label>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadDashboard()}
          className="studio-btn-secondary px-3.5 py-1.5 text-xs disabled:opacity-50"
        >
          {loading ? "刷新中..." : "刷新候选"}
        </button>
      </section>

      {/* 3. Guided Studio Onboarding Empty State or 3 Candidate Buckets */}
      {dashboard && dashboard.counts.totalActiveCandidates === 0 ? (
        <section className="studio-card p-8">
          <div className="mx-auto max-w-2xl text-center">
            <span className="inline-flex items-center rounded-full border border-[#f2d3cb] bg-[#fdf2ef] px-3 py-1 text-[11px] font-medium text-[#c44530]">
              开始你的今日内容创作
            </span>
            <h3 className="mt-3 text-lg font-semibold text-[#231f1c]">当前暂无待处理巡查候选</h3>
            <p className="mt-1.5 text-xs leading-relaxed text-[#7d7267]">
              {dashboard.emptyStateReason ?? "已评估范围内暂无符合条件的候选作品。"}
            </p>
          </div>

          <div className="mt-7 grid gap-4 md:grid-cols-3">
            <Link
              href="/accounts"
              className="studio-card-hover group flex flex-col justify-between p-5"
            >
              <div>
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#fdf1ee] font-mono text-xs font-semibold text-[#e0533c]">
                  01
                </span>
                <h4 className="mt-3 text-sm font-semibold text-[#231f1c] group-hover:text-[#c9432d]">
                  录入或批量导入账号
                </h4>
                <p className="mt-1.5 text-xs leading-relaxed text-[#7d7267]">
                  支持一次性导入 50 个公司账号表格，勾选自己的固定发帖名单与工种语气。
                </p>
              </div>
              <span className="mt-4 text-xs font-medium text-[#e0533c]">前往账号资料卡 →</span>
            </Link>

            <Link
              href="/reference-posts"
              className="studio-card-hover group flex flex-col justify-between p-5"
            >
              <div>
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#fef6e6] font-mono text-xs font-semibold text-[#b86714]">
                  02
                </span>
                <h4 className="mt-3 text-sm font-semibold text-[#231f1c] group-hover:text-[#c9432d]">
                  收录优质爆款参考
                </h4>
                <p className="mt-1.5 text-xs leading-relaxed text-[#7d7267]">
                  手动收录同城高赞装修笔记，或启动巡查后自动带入高互动参考作品。
                </p>
              </div>
              <span className="mt-4 text-xs font-medium text-[#e0533c]">前往参考作品库 →</span>
            </Link>

            <Link
              href="/tasks"
              className="studio-card-hover group flex flex-col justify-between p-5"
            >
              <div>
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-[#eef7f1] font-mono text-xs font-semibold text-[#1d5e3c]">
                  03
                </span>
                <h4 className="mt-3 text-sm font-semibold text-[#231f1c] group-hover:text-[#c9432d]">
                  进入笔记创作与出图
                </h4>
                <p className="mt-1.5 text-xs leading-relaxed text-[#7d7267]">
                  一键准备豆包指令、文案查词查重、报价清单渲染、审核定稿并推送至手机取稿。
                </p>
              </div>
              <span className="mt-4 text-xs font-medium text-[#e0533c]">前往笔记创作台 →</span>
            </Link>
          </div>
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
              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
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
              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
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
              <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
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
