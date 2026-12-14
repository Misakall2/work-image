"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  type DailyScheduleBoardResponse,
  DailyScheduleBoardResponseSchema,
  type DailyScheduleEvent,
  DailyScheduleEventListResponseSchema,
  DailyScheduleMutationResponseSchema,
  type DailyScheduleSourceType,
  GenericApiErrorSchema,
  type ScheduleConflictError,
  ScheduleConflictErrorSchema,
  todayBeijingDate,
} from "@work-image/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  planned: { label: "已安排 / 待发布", cls: "bg-sky-50 text-sky-800" },
  paused: { label: "当天已暂停", cls: "bg-amber-50 text-amber-800" },
  published: { label: "已发布", cls: "bg-emerald-50 text-emerald-700" },
};

const EVENT_BADGE: Record<string, { label: string; cls: string }> = {
  created: { label: "创建排期", cls: "bg-emerald-50 text-emerald-700" },
  replaced: { label: "确认替换", cls: "bg-sky-50 text-sky-700" },
  paused: { label: "当天暂停", cls: "bg-amber-50 text-amber-800" },
  resumed: { label: "恢复排期", cls: "bg-indigo-50 text-indigo-700" },
  published: { label: "发布完成", cls: "bg-emerald-100 text-emerald-800" },
};

interface PendingReplacementState {
  conflict: ScheduleConflictError;
  targetTaskId: string;
  targetSourceType: DailyScheduleSourceType;
  isTempAdded?: boolean;
  confirmed: boolean;
  reason: string;
}

export function DailySchedulesWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [selectedDateBj, setSelectedDateBj] = useState<string>(() => todayBeijingDate());
  const [board, setBoard] = useState<DailyScheduleBoardResponse | null>(null);
  const [events, setEvents] = useState<DailyScheduleEvent[]>([]);
  const [loading, setLoading] = useState(false);

  const [selectedTaskByAccount, setSelectedTaskByAccount] = useState<Record<string, string>>({});
  const [tempAccountId, setTempAccountId] = useState("");
  const [tempTaskId, setTempTaskId] = useState("");
  const [tempTasks, setTempTasks] = useState<Array<{ id: string; title: string }>>([]);

  const [pendingReplace, setPendingReplacement] = useState<PendingReplacementState | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadBoardAndEvents = useCallback(async () => {
    setLoading(true);
    try {
      const [boardRes, eventsRes] = await Promise.all([
        fetch(`/api/schedules/daily?date=${encodeURIComponent(selectedDateBj)}`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
        fetch(`/api/schedules/events?date=${encodeURIComponent(selectedDateBj)}&page=1&pageSize=40`, {
          credentials: "same-origin",
          cache: "no-store",
        }),
      ]);

      if (boardRes.ok) {
        const parsed = DailyScheduleBoardResponseSchema.safeParse(await boardRes.json());
        if (parsed.success) setBoard(parsed.data);
      }
      if (eventsRes.ok) {
        const parsed = DailyScheduleEventListResponseSchema.safeParse(await eventsRes.json());
        if (parsed.success) setEvents(parsed.data.items);
      }
    } finally {
      setLoading(false);
    }
  }, [selectedDateBj]);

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
      void loadBoardAndEvents();
    }
  }, [session, loadBoardAndEvents]);

  useEffect(() => {
    if (!session || !tempAccountId) {
      setTempTasks([]);
      setTempTaskId("");
      return;
    }
    let active = true;
    async function loadTempAccountTasks() {
      const res = await fetch(
        `/api/tasks?accountId=${encodeURIComponent(tempAccountId)}&page=1&pageSize=30`,
        { credentials: "same-origin", cache: "no-store" },
      );
      if (!active || !res.ok) return;
      const json = (await res.json()) as {
        items?: Array<{ id: string; workStatus: string; topicAngle?: string | null; draft?: { title?: string } }>;
      };
      const usable = (json.items ?? [])
        .filter((t) => t.workStatus !== "completed")
        .map((t) => ({
          id: t.id,
          title: t.draft?.title?.trim() || t.topicAngle?.trim() || "未命名任务",
        }));
      setTempTasks(usable);
      setTempTaskId(usable[0]?.id ?? "");
    }
    void loadTempAccountTasks();
    return () => {
      active = false;
    };
  }, [session, tempAccountId]);

  async function submitSchedule(params: {
    accountId: string;
    taskId: string;
    sourceType: DailyScheduleSourceType;
    isTempAdded?: boolean;
    replaceExisting?: boolean;
    expectedVersion?: number;
    reason?: string;
  }) {
    if (!csrfToken) return;
    setBusyKey(params.accountId);
    setFeedback(null);
    try {
      const res = await fetch("/api/schedules/daily", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          accountId: params.accountId,
          scheduleDateBj: selectedDateBj,
          taskId: params.taskId,
          sourceType: params.sourceType,
          isTempAdded: params.isTempAdded,
          replaceExisting: params.replaceExisting ?? false,
          expectedVersion: params.expectedVersion,
          reason: params.reason,
        }),
      });
      const json: unknown = await res.json();

      if (res.status === 409) {
        const conflictParsed = ScheduleConflictErrorSchema.safeParse(json);
        if (conflictParsed.success) {
          setPendingReplacement({
            conflict: conflictParsed.data,
            targetTaskId: params.taskId,
            targetSourceType: params.sourceType,
            isTempAdded: params.isTempAdded,
            confirmed: false,
            reason: "",
          });
          setFeedback({
            kind: "err",
            text: conflictParsed.data.message,
          });
          return;
        }
      }

      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(json);
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "保存排期失败",
        });
        return;
      }

      const saved = DailyScheduleMutationResponseSchema.parse(json);
      setPendingReplacement(null);
      setFeedback({
        kind: "ok",
        text:
          saved.action === "replaced"
            ? `已确认替换排期（v${saved.schedule.version}），原未发稿已完整保留`
            : `已安排「${saved.schedule.taskTitle}」（${saved.schedule.sourceType === "carry_over" ? "跨天沿用" : "今日新稿"}）`,
      });
      if (params.isTempAdded) {
        setTempAccountId("");
        setTempTaskId("");
      }
      await loadBoardAndEvents();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，保存排期失败" });
    } finally {
      setBusyKey(null);
    }
  }

  async function togglePause(scheduleId: string, action: "pause" | "resume", version: number) {
    if (!csrfToken) return;
    setBusyKey(scheduleId);
    setFeedback(null);
    try {
      const res = await fetch(`/api/schedules/${scheduleId}/${action}`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ expectedVersion: version }),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(json);
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "更新排期状态失败",
        });
        return;
      }
      setFeedback({
        kind: "ok",
        text:
          action === "pause"
            ? "已仅在当天暂停该账号排期（次日自动恢复固定发帖名单）"
            : "已恢复该账号当日发帖排期",
      });
      await loadBoardAndEvents();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，更新排期状态失败" });
    } finally {
      setBusyKey(null);
    }
  }

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在校验登录会话...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        <p className="font-medium">请先登录工作台后再管理每日发帖排期。</p>
        <Link
          href="/login"
          className="mt-4 inline-block rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          前往登录页
        </Link>
      </div>
    );
  }

  const summary = board?.summary;

  return (
    <div className="space-y-5">
      {/* Date bar & KPI summary */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="font-medium text-slate-700">排期日期（北京自然日）：</label>
          <input
            type="date"
            value={selectedDateBj}
            onChange={(e) => {
              setSelectedDateBj(e.target.value);
              setPendingReplacement(null);
            }}
            className="rounded border border-slate-300 px-2.5 py-1 font-mono text-xs"
          />
          <button
            type="button"
            onClick={() => void loadBoardAndEvents()}
            className="rounded border border-slate-300 px-2.5 py-1 text-slate-700 hover:bg-slate-50"
          >
            {loading ? "刷新中..." : "刷新"}
          </button>
          {board?.enforcedPhoneGroupId ? (
            <span className="rounded bg-blue-50 px-2 py-0.5 font-mono text-[11px] text-blue-800">
              移动端仅显示本分组账号
            </span>
          ) : null}
        </div>

        {summary ? (
          <div className="flex flex-wrap gap-3 text-xs">
            <span>固定名单：{summary.fixedPostingCount}</span>
            <span className="text-sky-700">已安排：{summary.plannedCount}</span>
            <span className="text-amber-700">当天暂停：{summary.pausedCount}</span>
            <span className="text-emerald-700">已发布：{summary.publishedCount}</span>
            <span className="text-indigo-700">跨天沿用：{summary.carryOverCount}</span>
            <span className="text-slate-500">临时加号：{summary.tempAddedCount}</span>
          </div>
        ) : null}
      </div>

      {feedback ? (
        <p
          className={`rounded-md border px-4 py-2.5 text-xs ${
            feedback.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {feedback.text}
        </p>
      ) : null}

      {/* 409 SCHEDULE_CONFLICT Explicit Replacement Confirmation Modal/Card */}
      {pendingReplace ? (
        <section className="space-y-3 rounded-lg border-2 border-amber-400 bg-amber-50 p-4 text-xs text-amber-950">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">
                检测到排期冲突（409 SCHEDULE_CONFLICT · v{pendingReplace.conflict.existingVersion}）
              </h2>
              <p className="mt-1">
                该账号在 <strong>{pendingReplace.conflict.scheduleDateBj}</strong> 已安排任务「
                <strong>{pendingReplace.conflict.existingTaskTitle}</strong>」。如需替换，请显式勾选下方确认框（被替换的旧未发稿会完整保留在任务库中，不会丢失）。
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPendingReplacement(null)}
              className="rounded border border-amber-300 bg-white px-2 py-1 text-[11px]"
            >
              取消
            </button>
          </div>
          <label className="flex items-center gap-2 font-medium">
            <input
              type="checkbox"
              checked={pendingReplace.confirmed}
              onChange={(e) =>
                setPendingReplacement((prev) =>
                  prev ? { ...prev, confirmed: e.target.checked } : null,
                )
              }
            />
            我已核对原有安排，显式确认替换为新任务（保留旧未发稿并写入排期审计日志）
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={pendingReplace.reason}
              onChange={(e) =>
                setPendingReplacement((prev) =>
                  prev ? { ...prev, reason: e.target.value } : null,
                )
              }
              placeholder="替换原因（可选，写入 daily_schedule_events）"
              className="min-w-64 flex-1 rounded border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
            />
            <button
              type="button"
              disabled={!pendingReplace.confirmed || busyKey !== null}
              onClick={() =>
                void submitSchedule({
                  accountId: pendingReplace.conflict.accountId,
                  taskId: pendingReplace.targetTaskId,
                  sourceType: pendingReplace.targetSourceType,
                  isTempAdded: pendingReplace.isTempAdded,
                  replaceExisting: true,
                  expectedVersion: pendingReplace.conflict.existingVersion,
                  reason: pendingReplace.reason.trim() || undefined,
                })
              }
              className="rounded bg-amber-800 px-3.5 py-1.5 font-medium text-white hover:bg-amber-700 disabled:opacity-50"
            >
              确认替换排期
            </button>
          </div>
        </section>
      ) : null}

      {/* Temp-add a non-fixed account for today only */}
      {board && board.tempAddableAccounts.length > 0 ? (
        <section className="flex flex-wrap items-end gap-3 rounded-lg border border-slate-200 bg-white p-4 text-xs">
          <div>
            <label className="block font-medium text-slate-700">
              当天临时加一号（仅影响 {selectedDateBj}，次日恢复固定名单）
            </label>
            <select
              value={tempAccountId}
              onChange={(e) => setTempAccountId(e.target.value)}
              className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            >
              <option value="">选择非固定名单的公司账号...</option>
              {board.tempAddableAccounts.map((acc) => (
                <option key={acc.id} value={acc.id}>
                  {acc.nickname}（{acc.platformAccountCode}）
                </option>
              ))}
            </select>
          </div>
          {tempAccountId ? (
            <>
              <div>
                <label className="block font-medium text-slate-700">选择要安排的任务</label>
                <select
                  value={tempTaskId}
                  onChange={(e) => setTempTaskId(e.target.value)}
                  className="mt-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                >
                  {tempTasks.length === 0 ? (
                    <option value="">该账号暂无未完成任务，请先前往任务页建稿</option>
                  ) : (
                    tempTasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <button
                type="button"
                disabled={!tempTaskId || busyKey !== null}
                onClick={() =>
                  void submitSchedule({
                    accountId: tempAccountId,
                    taskId: tempTaskId,
                    sourceType: "new_today",
                    isTempAdded: true,
                  })
                }
                className="rounded bg-slate-900 px-3.5 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
              >
                加入今日临时排期
              </button>
            </>
          ) : null}
        </section>
      ) : null}

      {/* Account schedule cards */}
      <section className="space-y-4">
        {!board || board.rows.length === 0 ? (
          <div className="studio-card p-10 text-center">
            <p className="text-sm font-medium text-[#231f1c]">当前暂无固定发帖名单账号</p>
            <p className="mt-1 text-xs text-[#756a5f]">
              请先前往{" "}
              <Link href="/accounts" className="font-semibold text-[#c9432d] underline">
                账号资料卡
              </Link>{" "}
              勾选「我的固定发帖名单」。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {board.rows.map((row) => {
            const sched = row.schedule;
            const statusBadge = sched ? STATUS_BADGE[sched.status] : null;
            const pickedTaskId =
              selectedTaskByAccount[row.accountId] ?? row.availableTasks[0]?.taskId ?? "";

            return (
              <article
                key={row.accountId}
                className="studio-card studio-card-hover flex flex-col justify-between space-y-3 p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#e8644c] to-[#c9432d] text-xs font-semibold text-white">
                      {row.nickname.slice(0, 1)}
                    </span>
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[#231f1c]">{row.nickname}</span>
                        <span className="rounded-full bg-[#f3eee7] px-2 py-0.5 text-[10.5px] text-[#5c5249]">
                          {row.platform === "xhs" ? "小红书" : "抖音"}
                        </span>
                        {sched?.isTempAdded ? (
                          <span className="rounded-full bg-purple-50 px-2 py-0.5 text-[10.5px] text-purple-700">
                            当天临时加号
                          </span>
                        ) : null}
                        {statusBadge ? (
                          <span className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${statusBadge.cls}`}>
                            {statusBadge.label}
                          </span>
                        ) : (
                          <span className="rounded-full bg-[#f3eee7] px-2.5 py-0.5 text-[10.5px] text-[#6b6158]">
                            待安排
                          </span>
                        )}
                      </div>

                      {sched ? (
                        <p className="text-xs text-[#574d44]">
                          今日排期：<strong className="text-[#231f1c]">{sched.taskTitle}</strong> ·{" "}
                          {sched.sourceType === "carry_over"
                            ? `沿用定稿（${sched.activeReleaseApprovedDateBj ?? "—"}）`
                            : "今日新稿"}
                          {sched.hasPrice ? " · 含报价" : ""}
                        </p>
                      ) : (
                        <p className="text-xs text-[#8d8176]">尚未指定今日待发图文</p>
                      )}
                    </div>
                  </div>

                  {sched && sched.status !== "published" ? (
                    <div className="flex items-center gap-2 text-xs">
                      {sched.status === "planned" ? (
                        <button
                          type="button"
                          disabled={busyKey === sched.id}
                          onClick={() => void togglePause(sched.id, "pause", sched.version)}
                          className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1 text-amber-900 hover:bg-amber-100"
                        >
                          当天暂停
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey === sched.id}
                          onClick={() => void togglePause(sched.id, "resume", sched.version)}
                          className="rounded border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-emerald-900 hover:bg-emerald-100"
                        >
                          恢复安排
                        </button>
                      )}
                    </div>
                  ) : null}
                </div>

                {/* Carry-over candidates ("今天发这篇") */}
                {row.carryOverCandidates.length > 0 && sched?.status !== "published" ? (
                  <div className="space-y-1.5 rounded border border-indigo-100 bg-indigo-50/50 p-3 text-xs">
                    <p className="font-medium text-indigo-950">
                      此前已定稿、仍待发布的稿件（沿用原定稿日期、配图与顺序）：
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {row.carryOverCandidates.map((cand) => (
                        <div
                          key={cand.taskId}
                          className="flex items-center gap-2 rounded border border-indigo-200 bg-white px-2.5 py-1.5"
                        >
                          <span className="font-medium text-slate-900">{cand.title}</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            V{cand.activeReleaseNo} · {cand.activeReleaseApprovedDateBj}
                          </span>
                          <button
                            type="button"
                            disabled={busyKey === row.accountId}
                            onClick={() =>
                              void submitSchedule({
                                accountId: row.accountId,
                                taskId: cand.taskId,
                                sourceType: "carry_over",
                              })
                            }
                            className="rounded bg-indigo-700 px-2 py-0.5 font-medium text-white hover:bg-indigo-600 disabled:opacity-50"
                          >
                            今天发这篇
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {/* Schedule / Switch to another task ("今天另选题") */}
                {sched?.status !== "published" ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <select
                      value={pickedTaskId}
                      onChange={(e) =>
                        setSelectedTaskByAccount((prev) => ({
                          ...prev,
                          [row.accountId]: e.target.value,
                        }))
                      }
                      className="min-w-56 flex-1 rounded border border-slate-300 px-2.5 py-1.5 text-xs"
                    >
                      {row.availableTasks.length === 0 ? (
                        <option value="">暂无可选未完成任务</option>
                      ) : (
                        row.availableTasks.map((t) => (
                          <option key={t.taskId} value={t.taskId}>
                            [{t.workStatus}] {t.title}
                          </option>
                        ))
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={!pickedTaskId || busyKey === row.accountId}
                      onClick={() =>
                        void submitSchedule({
                          accountId: row.accountId,
                          taskId: pickedTaskId,
                          sourceType: "new_today",
                        })
                      }
                      className="studio-btn-primary px-3.5 py-1.5 text-xs disabled:opacity-50"
                    >
                      {sched ? "切换今日排期" : "安排今日新稿"}
                    </button>
                    <Link
                      href="/tasks"
                      className="studio-btn-secondary px-3 py-1.5 text-xs"
                    >
                      去建新稿
                    </Link>
                  </div>
                ) : null}
              </article>
            );
          })}
          </div>
        )}
      </section>

      {/* Immutable daily_schedule_events audit table */}
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-sm font-semibold text-slate-900">
          当日排期变更审计日志（{selectedDateBj} · 共 {events.length} 条）
        </h2>
        {events.length === 0 ? (
          <p className="text-xs text-slate-500">该日期暂无排期变更记录。</p>
        ) : (
          <div className="overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">时间</th>
                  <th className="py-2 pr-3">动作</th>
                  <th className="py-2 pr-3">账号</th>
                  <th className="py-2 pr-3">任务变更</th>
                  <th className="py-2 pr-3">设备 / 原因</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {events.map((ev) => {
                  const badge = EVENT_BADGE[ev.eventType] ?? {
                    label: ev.eventType,
                    cls: "bg-slate-100 text-slate-700",
                  };
                  return (
                    <tr key={ev.id}>
                      <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">
                        {new Date(ev.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3">
                        <span className={`rounded px-1.5 py-0.5 text-[11px] ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-2 pr-3 font-medium text-slate-800">
                        {ev.accountNickname}（<code className="font-mono">{ev.accountPlatformCode}</code>）
                      </td>
                      <td className="py-2 pr-3 text-slate-700">
                        {ev.oldTaskTitle ? `${ev.oldTaskTitle} → ` : ""}
                        {ev.newTaskTitle ?? "—"}
                      </td>
                      <td className="py-2 text-slate-600">
                        {ev.actorDeviceName ?? "PC"}
                        {ev.reason ? ` · ${ev.reason}` : ""}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
