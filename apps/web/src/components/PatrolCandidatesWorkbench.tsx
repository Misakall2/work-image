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
  TaskListResponseSchema,
  type TaskSummary,
} from "@work-image/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { pickEditorialCover } from "./StudioDemoVisuals";
import { StudioDrawer, StudioPill, StudioSegmentTabs } from "./StudioPrimitives";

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
  const [recentTasks, setRecentTasks] = useState<TaskSummary[]>([]);
  const [activeBucket, setActiveBucket] = useState<
    "all" | "above_normal" | "old_post_reflow" | "worth_watching"
  >("all");
  const [patrolDrawerOpen, setPatrolDrawerOpen] = useState(false);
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
      const [dashRes, accRes, tasksRes] = await Promise.all([
        fetch(`/api/patrol/candidates?${qs.toString()}`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch(`/api/accounts?platform=${encodeURIComponent(platform)}&page=1&pageSize=100`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch("/api/tasks?page=1&pageSize=6", {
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
      if (tasksRes.ok) {
        const parsed = TaskListResponseSchema.safeParse(await tasksRes.json());
        if (parsed.success) {
          setRecentTasks(parsed.data.items);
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

  const allFeedCards: { card: PatrolCandidateCard; accent: "emerald" | "amber" | "slate" }[] = [
    ...(dashboard?.aboveNormal ?? []).map((card) => ({ card, accent: "emerald" as const })),
    ...(dashboard?.oldPostReflow ?? []).map((card) => ({ card, accent: "amber" as const })),
    ...(dashboard?.worthWatching ?? []).map((card) => ({ card, accent: "slate" as const })),
  ];

  const visibleFeedCards =
    activeBucket === "all"
      ? allFeedCards
      : allFeedCards.filter((item) => item.card.bucket === activeBucket);

  const taskRouteForStatus = (status: string) => {
    if (status === "pending_review") return { href: "/review", label: "待审核定稿", tone: "coral" as const };
    if (status === "ready_to_publish") return { href: "/m", label: "待手机取稿", tone: "emerald" as const };
    return { href: "/tasks", label: "正在创作", tone: "amber" as const };
  };

  return (
    <div className="space-y-5">
      {/* 1. Ultra-Clean Visual-First Studio Header */}
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-[#e8e0d5] pb-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[#231f1c]">
              早安，今天发哪几篇装修笔记？
            </h1>
            <span className="rounded-full border border-[#e6ddd0] bg-white px-2.5 py-0.5 font-mono text-[11px] text-[#756a5f]">
              {dashboard?.todayBeijingDate ?? "今日"}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#6b6158]">
            <Link
              href="/accounts"
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 ring-1 ring-[#e6ddd0] transition hover:ring-[#d5c8b7]"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
              账号 <strong className="font-mono text-[#231f1c]">{overview?.totalAccounts ?? 0}</strong>
            </Link>
            <Link
              href="/schedules"
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 ring-1 ring-[#e6ddd0] transition hover:ring-[#d5c8b7]"
            >
              固定发帖{" "}
              <strong className="font-mono text-[#231f1c]">{overview?.fixedPostingCount ?? 0}</strong>
            </Link>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#fdf2ef] px-2.5 py-1 text-[#b63c28] ring-1 ring-[#f3cfc6]">
              活跃灵感{" "}
              <strong className="font-mono">{dashboard?.counts.totalActiveCandidates ?? 0}</strong>
            </span>
            <button
              type="button"
              onClick={() => setPatrolDrawerOpen(true)}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 transition ${
                backupHealth?.needsAlertBanner || (overview?.failedAccounts.length ?? 0) > 0
                  ? "bg-[#fef6e7] text-[#9b5b10] ring-1 ring-[#f1dab0] hover:bg-[#fdeed0]"
                  : "bg-white text-[#6b6158] ring-1 ring-[#e6ddd0] hover:bg-[#faf7f2]"
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  backupHealth?.needsAlertBanner || (overview?.failedAccounts.length ?? 0) > 0
                    ? "bg-amber-500"
                    : "bg-emerald-500"
                }`}
              />
              巡查与备份详情
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={busyKey !== null}
            onClick={() => void handleStartPatrol("manual_boot")}
            className="studio-btn-secondary px-3.5 py-2 text-xs disabled:opacity-50"
          >
            {busyKey === "start-manual_boot" ? "巡查中..." : "刷新巡查"}
          </button>
          <Link href="/tasks" className="studio-btn-primary px-4 py-2 text-xs">
            + 新建图文笔记
          </Link>
        </div>
      </header>

      {feedback && (
        <div
          className={`rounded-2xl border px-4 py-2.5 text-xs ${
            feedback.kind === "ok"
              ? "border-[#cde6d7] bg-[#eef7f1] text-[#1d5e3c]"
              : "border-[#f3c5c1] bg-[#fdf2f1] text-[#8c231c]"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* 2. Live Workspace Quick-Resume Strip (Real Active Tasks with Editorial Thumbnails) */}
      {recentTasks.length > 0 ? (
        <section className="grid grid-cols-1 gap-3.5 md:grid-cols-3">
          {recentTasks.slice(0, 3).map((task, idx) => {
            const route = taskRouteForStatus(task.workStatus);
            const cover = pickEditorialCover(
              `${task.draftTitle ?? ""} ${task.topicAngle ?? ""} ${task.account.nickname}`,
              idx,
            );
            return (
              <Link
                key={task.id}
                href={route.href}
                className="studio-card studio-card-hover group flex items-center gap-3.5 p-3"
              >
                <img
                  src={cover.src}
                  alt={task.draftTitle || task.account.nickname}
                  className="h-16 w-12 shrink-0 rounded-xl object-cover shadow-xs transition-transform duration-300 group-hover:scale-105"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <StudioPill tone={route.tone}>{route.label}</StudioPill>
                    <span className="truncate text-[11px] text-[#8d8176]">
                      {task.account.nickname}
                    </span>
                  </div>
                  <p className="mt-1.5 truncate text-xs font-semibold text-[#231f1c] group-hover:text-[#c9432d]">
                    {task.draftTitle || task.topicAngle || "未命名图文草稿"}
                  </p>
                </div>
                <span className="pr-1 text-sm text-[#b0a497] transition-transform group-hover:translate-x-0.5 group-hover:text-[#c9432d]">
                  →
                </span>
              </Link>
            );
          })}
        </section>
      ) : null}

      {/* 3. Unified Editorial Inspiration Gallery Toolbar */}
      <section className="flex flex-wrap items-center justify-between gap-3">
        <StudioSegmentTabs
          items={[
            { id: "all", label: "全部精选灵感", count: allFeedCards.length },
            { id: "above_normal", label: "高于平时", count: dashboard?.aboveNormal.length ?? 0 },
            { id: "old_post_reflow", label: "旧帖回流", count: dashboard?.oldPostReflow.length ?? 0 },
            { id: "worth_watching", label: "值得看看", count: dashboard?.worthWatching.length ?? 0 },
          ]}
          active={activeBucket}
          onChange={setActiveBucket}
        />

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value as Platform)}
            className="border bg-white px-2.5 py-1.5 text-xs text-[#231f1c]"
          >
            <option value="xhs">小红书</option>
            <option value="douyin">抖音</option>
          </select>

          <select
            value={String(ratioThreshold)}
            onChange={(e) => setRatioThreshold(Number(e.target.value))}
            className="border bg-white px-2.5 py-1.5 text-xs text-[#231f1c]"
          >
            <option value="1.5">1.5× 热度门槛</option>
            <option value="2">2.0× 热度门槛</option>
          </select>

          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#dfd5c8] bg-white px-2.5 py-1.5 text-xs text-[#574d44]">
            <input
              type="checkbox"
              checked={includeRead}
              onChange={(e) => setIncludeRead(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-[#e0533c]"
            />
            <span>含已看</span>
          </label>
        </div>
      </section>

      {/* 4. Visual-First 3-Column Editorial Gallery Above the Fold */}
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
      ) : visibleFeedCards.length === 0 ? (
        <div className="studio-card p-10 text-center text-xs text-[#7d7267]">
          当前分桶下暂无候选作品，切换至「全部精选灵感」或调低热度门槛即可查看全部内容。
        </div>
      ) : (
        <section className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {visibleFeedCards.map(({ card, accent }) => renderCard(card, accent))}
        </section>
      )}

      {/* Slide-Over Patrol Coverage & Backup Health Drawer */}
      <StudioDrawer
        open={patrolDrawerOpen}
        onClose={() => setPatrolDrawerOpen(false)}
        title="账号巡查进度与数据备份状态"
        subtitle={`当前运营者：${session.user.username}（${session.device.deviceName}） · 北京日期 ${dashboard?.todayBeijingDate ?? "—"}`}
        size="lg"
      >
        <div className="space-y-5 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl border border-[#ece4d9] bg-white p-4">
              <p className="text-[#7d7267]">公司账号总数</p>
              <p className="mt-1 font-mono text-2xl font-semibold text-[#231f1c]">
                {overview?.totalAccounts ?? 0}
              </p>
              <p className="mt-1 text-[11px] text-[#8d8176]">
                已绑主页 {overview?.boundProfileCount ?? 0} · 待补 {overview?.pendingProfileCount ?? 0}
              </p>
            </div>
            <div className="rounded-2xl border border-[#ece4d9] bg-white p-4">
              <p className="text-[#7d7267]">数据自动备份</p>
              <p
                className={`mt-1 text-base font-semibold ${
                  backupHealth?.needsAlertBanner ? "text-[#b86714]" : "text-emerald-700"
                }`}
              >
                {backupHealth?.needsAlertBanner ? "今日待补跑" : "今日已校验通过"}
              </p>
              <button
                type="button"
                onClick={() => void loadBackupHealth()}
                className="mt-1 text-[11px] font-medium text-[#c9432d] hover:underline"
              >
                重新检查状态 →
              </button>
            </div>
          </div>

          <div className="space-y-3 rounded-2xl border border-[#ece4d9] bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#231f1c]">近期巡查（近 14 天）</span>
              <span className="font-mono text-[11px] text-[#8d8176]">
                {overview?.latestRecentRun
                  ? formatShortTime(overview.latestRecentRun.startedAt)
                  : "暂无记录"}
              </span>
            </div>
            {overview?.latestRecentRun ? (
              <p className="text-[#574d44]">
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
              <p className="text-[#8d8176]">尚未执行过近期巡查。</p>
            )}

            <div className="flex flex-wrap gap-2 pt-2">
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
                {busyKey === "start-history_backfill" ? "启动中..." : "发起历史作品补录"}
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadDashboard()}
                className="studio-btn-secondary px-3.5 py-2 text-xs disabled:opacity-50"
              >
                {loading ? "刷新中..." : "刷新候选"}
              </button>
            </div>
          </div>

          {overview && overview.failedAccounts.length > 0 ? (
            <div className="space-y-2 rounded-2xl border border-rose-200 bg-rose-50/70 p-4">
              <p className="font-semibold text-rose-900">
                本轮巡查异常账号（{overview.failedAccounts.length}）
              </p>
              {overview.failedAccounts.map((item) => (
                <div
                  key={`${item.patrolRunId}-${item.accountId}`}
                  className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-white px-3 py-2"
                >
                  <span className="font-medium text-[#231f1c]">
                    {item.accountNickname}（{item.accountPlatformCode}）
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
                    className="rounded-lg bg-rose-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-800"
                  >
                    单号重试
                  </button>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </StudioDrawer>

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
