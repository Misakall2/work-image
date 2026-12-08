"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  BindDeviceResponseSchema,
  ClaimHistoryListResponseSchema,
  type ClaimHistoryReleaseItem,
  ConfirmDailyPriceResponseSchema,
  ConfirmPublishResponseSchema,
  GenericApiErrorSchema,
  type NewerActiveReleaseAction,
  type PriceConfirmRequiredError,
  PriceConfirmRequiredErrorSchema,
  PublishRecordResponseSchema,
  type ReadyReleaseItem,
  ReadyReleaseListResponseSchema,
  type ReleaseClaimCopyResponse,
  ReleaseClaimCopyResponseSchema,
  type ReleaseClaimError,
  ReleaseClaimErrorSchema,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";

type DetailState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; data: ReleaseClaimCopyResponse }
  | { kind: "price_confirm_required"; err: PriceConfirmRequiredError }
  | { kind: "release_blocked"; err: ReleaseClaimError }
  | { kind: "error"; message: string; requiresRelogin?: boolean };

const HISTORY_STATUS_LABEL: Record<string, string> = {
  active: "待发布（当前有效）",
  suspended: "已挂起（旧版）",
  superseded: "已被新版替代",
  published: "已发布",
};

export function MobileClaimWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [activeTab, setActiveTab] = useState<"ready" | "history">("ready");
  const [todayDateBj, setTodayDateBj] = useState<string>("");
  const [enforcedPhoneGroupId, setEnforcedPhoneGroupId] = useState<string | null>(null);
  const [items, setItems] = useState<ReadyReleaseItem[]>([]);
  const [historyItems, setHistoryItems] = useState<ClaimHistoryReleaseItem[]>([]);
  const [selectedReleaseId, setSelectedReleaseId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailState>({ kind: "idle" });

  const [confirmingPrice, setConfirmingPrice] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishUrlInput, setPublishUrlInput] = useState("");
  const [publishTimeInput, setPublishTimeInput] = useState("");
  const [backfillUrlByRecord, setBackfillUrlByRecord] = useState<Record<string, string>>({});
  const [newerActionByRelease, setNewerActionByRelease] = useState<
    Record<string, NewerActiveReleaseAction>
  >({});

  const [copyToast, setCopyToast] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );

  // P2A-02: Single-use bind code login / group rebind flow
  const [bindPanelOpen, setBindPanelOpen] = useState(false);
  const [bindCodeInput, setBindCodeInput] = useState("");
  const [bindDeviceName, setBindDeviceName] = useState("发布手机");
  const [bindUsername, setBindUsername] = useState("");
  const [bindPassword, setBindPassword] = useState("");
  const [binding, setBinding] = useState(false);
  const [boundGroupName, setBoundGroupName] = useState<string | null>(null);

  const loadReadyList = useCallback(async () => {
    const res = await fetch("/api/claims/ready", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = ReadyReleaseListResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setTodayDateBj(parsed.data.todayDateBj);
      setEnforcedPhoneGroupId(parsed.data.enforcedPhoneGroupId);
      setItems(parsed.data.items);
      setSelectedReleaseId((prev) => {
        if (prev && parsed.data.items.some((i) => i.releaseId === prev)) {
          return prev;
        }
        return parsed.data.items[0]?.releaseId ?? null;
      });
    }
  }, []);

  const loadHistory = useCallback(async () => {
    const res = await fetch("/api/claims/history", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = ClaimHistoryListResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setHistoryItems(parsed.data.items);
    }
  }, []);

  const loadReleaseDetail = useCallback(async (releaseId: string) => {
    setDetail({ kind: "loading" });
    setCopyToast(null);
    const res = await fetch(`/api/releases/${releaseId}/copy`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    const json: unknown = await res.json();

    if (res.ok) {
      const parsed = ReleaseClaimCopyResponseSchema.safeParse(json);
      if (parsed.success) {
        setDetail({ kind: "ready", data: parsed.data });
        return;
      }
    }

    if (res.status === 428) {
      const parsed428 = PriceConfirmRequiredErrorSchema.safeParse(json);
      if (parsed428.success) {
        setDetail({ kind: "price_confirm_required", err: parsed428.data });
        return;
      }
    }

    if (res.status === 409) {
      const parsed409 = ReleaseClaimErrorSchema.safeParse(json);
      if (parsed409.success) {
        setDetail({ kind: "release_blocked", err: parsed409.data });
        return;
      }
    }

    const generic = GenericApiErrorSchema.safeParse(json);
    const requiresRelogin =
      typeof json === "object" &&
      json !== null &&
      "requiresRelogin" in json &&
      Boolean((json as { requiresRelogin?: unknown }).requiresRelogin);
    setDetail({
      kind: "error",
      message: generic.success ? generic.data.message : `读取定稿失败（HTTP ${res.status}）`,
      requiresRelogin,
    });
  }, []);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      const code = params.get("bindCode");
      if (code) {
        setBindCodeInput(code);
        setBindPanelOpen(true);
      }
    }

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
      void Promise.all([loadReadyList(), loadHistory()]);
    }
  }, [session, loadReadyList, loadHistory]);

  useEffect(() => {
    if (session && selectedReleaseId) {
      setPublishUrlInput("");
      setPublishTimeInput("");
      void loadReleaseDetail(selectedReleaseId);
    } else if (!selectedReleaseId) {
      setDetail({ kind: "idle" });
    }
  }, [session, selectedReleaseId, loadReleaseDetail]);

  async function handleConfirmDailyPrice(err: PriceConfirmRequiredError) {
    if (!csrfToken) return;
    setConfirmingPrice(true);
    try {
      const res = await fetch(`/api/releases/${err.releaseId}/confirm-daily-price`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({
          expectedQuoteVersion: err.quoteVersion,
          confirmPriceStillValid: true,
        }),
      });
      if (res.ok) {
        const parsed = ConfirmDailyPriceResponseSchema.safeParse(await res.json());
        if (parsed.success) {
          await Promise.all([loadReadyList(), loadReleaseDetail(err.releaseId)]);
          return;
        }
      }
      await loadReleaseDetail(err.releaseId);
    } finally {
      setConfirmingPrice(false);
    }
  }

  async function handleConfirmPublish(params: {
    releaseId: string;
    platformPostUrl?: string;
    platformPublishedAtLocal?: string;
    newerActiveReleaseAction?: NewerActiveReleaseAction;
  }) {
    if (!csrfToken) return;
    setPublishing(true);
    setActionFeedback(null);
    try {
      const isoPublishedAt =
        params.platformPublishedAtLocal && params.platformPublishedAtLocal.trim()
          ? new Date(params.platformPublishedAtLocal).toISOString()
          : null;

      const res = await fetch(`/api/releases/${params.releaseId}/publish`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({
          platformPostUrl: params.platformPostUrl?.trim() || null,
          platformPublishedAt: isoPublishedAt,
          newerActiveReleaseAction: params.newerActiveReleaseAction ?? "keep_active",
        }),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(json);
        setActionFeedback({
          kind: "err",
          text: err.success ? err.data.message : `标记已发布失败（HTTP ${res.status}）`,
        });
        return;
      }
      const parsed = ConfirmPublishResponseSchema.safeParse(json);
      if (parsed.success) {
        setActionFeedback({
          kind: "ok",
          text: `已归档发布记录：V${parsed.data.record.releaseNo}（归属日期 ${parsed.data.record.effectivePublishDateBj}）${
            parsed.data.hasActiveNewerRelease ? "；新版仍保留在待发列表" : ""
          }`,
        });
        setPublishUrlInput("");
        setPublishTimeInput("");
        await Promise.all([loadReadyList(), loadHistory()]);
      }
    } finally {
      setPublishing(false);
    }
  }

  async function handleBackfillLink(recordId: string) {
    if (!csrfToken) return;
    const url = backfillUrlByRecord[recordId]?.trim() ?? "";
    if (!url) return;
    setPublishing(true);
    setActionFeedback(null);
    try {
      const res = await fetch(`/api/publish-records/${recordId}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrfToken,
        },
        body: JSON.stringify({ platformPostUrl: url }),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(json);
        setActionFeedback({
          kind: "err",
          text: err.success ? err.data.message : `补录链接失败（HTTP ${res.status}）`,
        });
        return;
      }
      const parsed = PublishRecordResponseSchema.safeParse(json);
      if (parsed.success) {
        setActionFeedback({
          kind: "ok",
          text: `已补录作品链接（平台作品 ID：${parsed.data.record.platformPostId ?? "已记录 URL"}）`,
        });
        await loadHistory();
      }
    } finally {
      setPublishing(false);
    }
  }

  async function handleCopy(label: string, text: string) {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopyToast(
          `已复制「${label}」（如目标手机浏览器拦截剪贴板，可在下方文本框长按手动全选复制）`,
        );
        return;
      }
    } catch {
      // Fall through to manual copy instruction (ADR-0001)
    }
    setCopyToast(`当前浏览器未授予剪贴板权限，请直接长按选中下方「${label}」手动复制`);
  }

  async function handleBindWithCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBinding(true);
    setActionFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        bindCode: bindCodeInput.trim(),
        deviceName: bindDeviceName.trim() || "发布手机",
        rebindCurrentDevice: true,
      };
      if (!session) {
        payload.username = bindUsername.trim();
        payload.password = bindPassword;
      }

      const res = await fetch("/api/devices/bind", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const json: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(json);
        setActionFeedback({
          kind: "err",
          text: parsedErr.success ? parsedErr.data.message : "绑定手机分组失败，请核对绑定码",
        });
        return;
      }
      const parsed = BindDeviceResponseSchema.parse(json);
      setSession(parsed);
      setCsrfToken(parsed.csrfToken);
      setBoundGroupName(parsed.phoneGroupName);
      setBindCodeInput("");
      setBindPassword("");
      setBindPanelOpen(false);
      setActionFeedback({
        kind: "ok",
        text: `已将本机（${parsed.device.deviceName}）绑定至手机分组「${parsed.phoneGroupName}」`,
      });
      if (typeof window !== "undefined" && window.location.search.includes("bindCode=")) {
        window.history.replaceState({}, "", "/m");
      }
    } catch {
      setActionFeedback({ kind: "err", text: "网络异常，绑定手机分组失败" });
    } finally {
      setBinding(false);
    }
  }

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在检查登录会话与设备分组...</p>;
  }

  if (!session) {
    return (
      <div className="mx-auto max-w-md space-y-4">
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          尚未登录工作台。可使用下方「电脑端签发的 10 分钟一次性绑定码」一步登录并绑定本机分组，或{" "}
          <Link href="/login" className="font-medium underline">
            前往普通登录页
          </Link>
          。
        </div>

        <form
          onSubmit={(e) => void handleBindWithCode(e)}
          className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 text-xs shadow-xs"
        >
          <h2 className="text-sm font-semibold text-slate-900">手机端绑定分组并登录</h2>
          <div>
            <label className="block font-medium text-slate-700">一次性绑定码 *</label>
            <input
              type="text"
              required
              value={bindCodeInput}
              onChange={(e) => setBindCodeInput(e.target.value)}
              placeholder="粘贴电脑端签发的 10 分钟绑定码"
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
          <div>
            <label className="block font-medium text-slate-700">本机备注名称 *</label>
            <input
              type="text"
              required
              value={bindDeviceName}
              onChange={(e) => setBindDeviceName(e.target.value)}
              placeholder="如：主力发布手机 A"
              className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-medium text-slate-700">工作台账号 *</label>
              <input
                type="text"
                required
                value={bindUsername}
                onChange={(e) => setBindUsername(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700">密码 *</label>
              <input
                type="password"
                required
                value={bindPassword}
                onChange={(e) => setBindPassword(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs"
              />
            </div>
          </div>
          {actionFeedback ? (
            <p className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
              {actionFeedback.text}
            </p>
          ) : null}
          <button
            type="submit"
            disabled={binding}
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {binding ? "绑定中..." : "验证绑定码并进入本组待发"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 text-xs shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded bg-slate-900 px-2 py-0.5 font-medium text-white">
            {session.device.deviceType === "mobile" ? "手机发布端" : "电脑工作台"}
          </span>
          <span className="text-slate-700">{session.device.deviceName}</span>
          {enforcedPhoneGroupId && (
            <span className="rounded bg-blue-50 px-2 py-0.5 font-mono text-[11px] text-blue-800">
              服务端锁定分组：{boundGroupName ?? enforcedPhoneGroupId.slice(0, 8)}
            </span>
          )}
          {todayDateBj && (
            <span className="font-mono text-slate-500">北京自然日：{todayDateBj}</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setBindPanelOpen((v) => !v)}
            className="rounded border border-sky-300 bg-sky-50 px-2.5 py-1 font-medium text-sky-800 hover:bg-sky-100"
          >
            {bindPanelOpen ? "收起绑定码" : "输入绑定码绑组"}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("ready")}
            className={`rounded px-3 py-1 font-medium ${
              activeTab === "ready"
                ? "bg-slate-900 text-white"
                : "border border-slate-300 text-slate-700 hover:bg-slate-50"
            }`}
          >
            待发布（{items.length}）
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("history")}
            className={`rounded px-3 py-1 font-medium ${
              activeTab === "history"
                ? "bg-slate-900 text-white"
                : "border border-slate-300 text-slate-700 hover:bg-slate-50"
            }`}
          >
            历史版本与已发布（{historyItems.length}）
          </button>
          <button
            type="button"
            onClick={() => {
              void Promise.all([loadReadyList(), loadHistory()]);
              if (selectedReleaseId) void loadReleaseDetail(selectedReleaseId);
            }}
            className="rounded border border-slate-300 px-2.5 py-1 text-slate-700 hover:bg-slate-50"
          >
            刷新
          </button>
        </div>
      </div>

      {bindPanelOpen ? (
        <form
          onSubmit={(e) => void handleBindWithCode(e)}
          className="flex flex-wrap items-end gap-2 rounded-lg border border-sky-200 bg-sky-50/60 p-3 text-xs"
        >
          <div className="min-w-48 flex-1">
            <label className="block font-medium text-sky-950">电脑端 10 分钟一次性绑定码</label>
            <input
              type="text"
              required
              value={bindCodeInput}
              onChange={(e) => setBindCodeInput(e.target.value)}
              placeholder="粘贴绑定码将本机绑定/切换至指定手机分组"
              className="mt-1 w-full rounded border border-sky-300 bg-white px-2.5 py-1.5 font-mono text-xs"
            />
          </div>
          <div className="w-40">
            <label className="block font-medium text-sky-950">本机名称</label>
            <input
              type="text"
              value={bindDeviceName}
              onChange={(e) => setBindDeviceName(e.target.value)}
              className="mt-1 w-full rounded border border-sky-300 bg-white px-2.5 py-1.5 text-xs"
            />
          </div>
          <button
            type="submit"
            disabled={binding}
            className="rounded bg-slate-900 px-3.5 py-1.5 font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {binding ? "绑定中..." : "立即绑组"}
          </button>
        </form>
      ) : null}

      {actionFeedback && (
        <div
          className={`rounded-md border px-4 py-3 text-xs ${
            actionFeedback.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-900"
          }`}
        >
          {actionFeedback.text}
        </div>
      )}

      {activeTab === "history" ? (
        <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              曾可领取历史版本与已发布归档（{historyItems.length}）
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              若旧版（如 V1）已实际发到小红书但漏点确认，可在此选择当时版本登记归属，绝不用新版（V2）覆盖旧版记录；已发布作品可随时后补链接。
            </p>
          </div>

          {historyItems.length === 0 ? (
            <p className="text-xs text-slate-500">暂无历史定稿与发布记录。</p>
          ) : (
            <ul className="divide-y divide-slate-200">
              {historyItems.map((item) => {
                const pub = item.publishRecord;
                const actionChoice = newerActionByRelease[item.releaseId] ?? "supersede_and_complete";
                return (
                  <li key={item.releaseId} className="space-y-2 py-4 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-900 px-2 py-0.5 font-mono font-semibold text-white">
                          V{item.releaseNo}
                        </span>
                        <span className="font-semibold text-slate-900">{item.accountNickname}</span>
                        <span className="font-mono text-slate-500">
                          ({item.accountPlatformCode})
                        </span>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700">
                          {HISTORY_STATUS_LABEL[item.releaseStatus] ?? item.releaseStatus}
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-slate-500">
                        定稿日：{item.approvedDateBj} · 报价 V{item.quoteVersion}
                      </span>
                    </div>

                    <p className="text-sm font-medium text-slate-800">{item.titleSnapshot}</p>

                    {pub ? (
                      <div className="space-y-2 rounded border border-emerald-200 bg-emerald-50 p-3">
                        <p className="text-emerald-950">
                          已登记发布（归属日期{" "}
                          <strong className="font-mono">{pub.effectivePublishDateBj}</strong> · 确认时间{" "}
                          <span className="font-mono">{pub.confirmedAt.slice(0, 16)}</span>）
                          {pub.platformPostId ? ` · 作品ID：${pub.platformPostId}` : ""}
                        </p>
                        {pub.platformPostUrl && (
                          <p className="truncate font-mono text-[11px] text-emerald-800">
                            链接：{pub.platformPostUrl}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="url"
                            value={backfillUrlByRecord[pub.id] ?? pub.platformPostUrl ?? ""}
                            onChange={(e) =>
                              setBackfillUrlByRecord((prev) => ({
                                ...prev,
                                [pub.id]: e.target.value,
                              }))
                            }
                            placeholder="补录或更新小红书/抖音作品链接 (https://...)"
                            className="min-w-[260px] flex-1 rounded border border-emerald-300 bg-white px-2.5 py-1.5 text-xs"
                          />
                          <button
                            type="button"
                            disabled={publishing}
                            onClick={() => void handleBackfillLink(pub.id)}
                            className="rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-600 disabled:opacity-50"
                          >
                            保存链接
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2 rounded border border-slate-200 bg-slate-50 p-3">
                        {item.hasNewerActiveRelease && (
                          <select
                            value={actionChoice}
                            onChange={(e) =>
                              setNewerActionByRelease((prev) => ({
                                ...prev,
                                [item.releaseId]: e.target.value as NewerActiveReleaseAction,
                              }))
                            }
                            className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          >
                            <option value="supersede_and_complete">
                              归档此旧版并作废当前新版（任务完结）
                            </option>
                            <option value="keep_active">
                              归档此旧版但保留当前新版继续待发
                            </option>
                          </select>
                        )}
                        <button
                          type="button"
                          disabled={publishing}
                          onClick={() =>
                            void handleConfirmPublish({
                              releaseId: item.releaseId,
                              newerActiveReleaseAction: actionChoice,
                            })
                          }
                          className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                          {item.releaseStatus === "active"
                            ? "标记此版已发布"
                            : "确认实际发的是此旧版"}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <aside className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs lg:col-span-4">
            <h2 className="mb-3 text-sm font-semibold text-slate-900">
              待发布定稿（{items.length}）
            </h2>
            {items.length === 0 ? (
              <p className="text-xs text-slate-500">
                当前设备范围下暂无可领取的待发定稿。请先在电脑端完成审核定稿，或切换至「历史版本与已发布」补录链接。
              </p>
            ) : (
              <ul className="space-y-2.5">
                {items.map((item) => {
                  const active = item.releaseId === selectedReleaseId;
                  return (
                    <li key={item.releaseId}>
                      <button
                        type="button"
                        onClick={() => setSelectedReleaseId(item.releaseId)}
                        className={`w-full rounded-lg border p-3 text-left transition ${
                          active
                            ? "border-slate-900 bg-slate-900 text-white"
                            : "border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold">{item.accountNickname}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${
                              active ? "bg-white/20 text-white" : "bg-slate-200 text-slate-800"
                            }`}
                          >
                            V{item.releaseNo}
                          </span>
                        </div>
                        <p
                          className={`mt-1 font-mono text-xs ${
                            active ? "text-amber-300" : "text-slate-600"
                          }`}
                        >
                          账号号：{item.accountPlatformCode}
                        </p>
                        <p
                          className={`mt-1 truncate text-xs ${
                            active ? "text-slate-200" : "text-slate-700"
                          }`}
                        >
                          {item.titleSnapshot}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className={active ? "text-slate-300" : "text-slate-500"}>
                            {item.approvedDateBj} · {item.assetCount} 图
                          </span>
                          {item.needsDailyPriceConfirm && (
                            <span className="rounded bg-amber-500 px-1.5 py-0.5 font-medium text-white">
                              需跨日核价
                            </span>
                          )}
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          <section className="space-y-4 lg:col-span-8">
            {detail.kind === "idle" && (
              <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
                请在左侧选择一条待发定稿，核对小红书昵称与小红书号后复制文案并按序保存原图。
              </div>
            )}

            {detail.kind === "loading" && (
              <div className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
                正在执行 ClaimGuard 校验并加载定稿...
              </div>
            )}

            {detail.kind === "price_confirm_required" && (
              <div className="rounded-lg border-2 border-amber-400 bg-amber-50 p-5 shadow-xs">
                <h3 className="text-base font-semibold text-amber-950">
                  跨日含价定稿确认（428 PRICE_CONFIRM_REQUIRED）
                </h3>
                <p className="mt-1 text-xs text-amber-900">{detail.err.message}</p>
                <p className="mt-1 font-mono text-xs text-amber-800">
                  定稿日期：{detail.err.approvedDateBj} → 今日北京日期：{detail.err.todayDateBj} ·
                  报价版本 V{detail.err.quoteVersion}
                </p>

                <ul className="mt-3 divide-y divide-amber-200 rounded border border-amber-200 bg-white px-3 text-xs">
                  {detail.err.quoteSnapshot.items.map((q, i) => (
                    <li
                      key={`${q.itemName}-${i}`}
                      className="flex items-center justify-between py-2"
                    >
                      <span className="text-slate-800">
                        {q.itemName}
                        {q.scopeNote ? `（${q.scopeNote}）` : ""}
                      </span>
                      <span className="font-mono font-semibold text-slate-900">
                        {q.amountText} {q.unit}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={confirmingPrice}
                    onClick={() => void handleConfirmDailyPrice(detail.err)}
                    className="rounded-md bg-amber-700 px-4 py-2 text-xs font-semibold text-white hover:bg-amber-600 disabled:opacity-50"
                  >
                    {confirmingPrice ? "确认中..." : "确认该版报价今天仍适用（全端当日复用）"}
                  </button>
                  <Link
                    href="/review"
                    className="rounded-md border border-amber-700 px-3 py-2 text-xs font-medium text-amber-900 hover:bg-amber-100"
                  >
                    如需改价，前往电脑端发起修订
                  </Link>
                </div>
              </div>
            )}

            {detail.kind === "release_blocked" && (
              <div className="rounded-lg border-2 border-rose-300 bg-rose-50 p-5 shadow-xs">
                <h3 className="text-base font-semibold text-rose-950">
                  {detail.err.code === "RELEASE_SUSPENDED"
                    ? "旧定稿已暂停领取（电脑端修订中）"
                    : "已有新版定稿替代此版本"}
                </h3>
                <p className="mt-1 text-xs text-rose-900">{detail.err.message}</p>
                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {detail.err.activeReleaseId && (
                    <button
                      type="button"
                      onClick={() => setSelectedReleaseId(detail.err.activeReleaseId)}
                      className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
                    >
                      切换领取最新定稿版本
                    </button>
                  )}
                  {detail.err.canArchiveOldRelease && (
                    <button
                      type="button"
                      onClick={() => setActiveTab("history")}
                      className="rounded-md border border-rose-400 bg-white px-3 py-2 text-xs font-medium text-rose-900 hover:bg-rose-100"
                    >
                      如旧版已发出，前往历史版本归档
                    </button>
                  )}
                </div>
              </div>
            )}

            {detail.kind === "error" && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-5 text-sm text-rose-900">
                <p>{detail.message}</p>
                {detail.requiresRelogin && (
                  <p className="mt-2">
                    <Link href="/login" className="font-semibold underline">
                      重新登录设备
                    </Link>
                  </p>
                )}
              </div>
            )}

            {detail.kind === "ready" && (
              <div className="space-y-4">
                <div className="rounded-lg border-2 border-slate-900 bg-white p-5 shadow-xs">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500">
                        发前核对目标账号（防串号）
                      </p>
                      <h2 className="mt-1 text-xl font-bold text-slate-900">
                        {detail.data.accountNickname}
                      </h2>
                      <p className="mt-1 inline-block rounded bg-amber-100 px-2.5 py-1 font-mono text-sm font-bold text-amber-950">
                        平台账号号：{detail.data.accountPlatformCode}
                      </p>
                    </div>
                    <div className="text-right text-xs text-slate-600">
                      <p className="font-mono font-semibold text-slate-900">
                        定稿版本 V{detail.data.releaseNo} · 报价 V{detail.data.quoteVersion}
                      </p>
                      <p className="mt-0.5 font-mono">定稿日：{detail.data.approvedDateBj}</p>
                      <a
                        href={detail.data.bundleDownloadPath}
                        download
                        className="mt-2 inline-block rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
                      >
                        下载同版发布包 (.zip)
                      </a>
                    </div>
                  </div>
                </div>

                {copyToast && (
                  <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
                    {copyToast}
                  </div>
                )}

                <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">纯净发布文案</h3>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopy("标题", detail.data.title)}
                        className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                      >
                        复制标题
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopy("正文", detail.data.body)}
                        className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50"
                      >
                        复制正文
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void handleCopy("带话题正文", detail.data.bodyWithHashtags)
                        }
                        className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800"
                      >
                        复制带话题正文
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] font-medium text-slate-500">标题</label>
                    <input
                      type="text"
                      readOnly
                      value={detail.data.title}
                      className="mt-1 w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] font-medium text-slate-500">
                      带话题正文（仅含发布内容，不含内部审核意见）
                    </label>
                    <textarea
                      readOnly
                      rows={8}
                      value={detail.data.bodyWithHashtags}
                      className="mt-1 w-full rounded border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-800"
                    />
                  </div>
                </div>

                <div className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-xs">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">
                      按序原图（{detail.data.assets.length} 张 · 与发布包顺序完全一致）
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      按顺序逐张查看原图并保存至相册
                    </span>
                  </div>

                  <ol className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {detail.data.assets.map((asset) => (
                      <li
                        key={asset.assetId}
                        className="overflow-hidden rounded-lg border border-slate-200 bg-slate-50"
                      >
                        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-3 py-2 text-xs">
                          <span className="font-mono font-semibold text-slate-900">
                            {asset.suggestedFilename}
                          </span>
                          {asset.isCover && (
                            <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-white">
                              封面
                            </span>
                          )}
                        </div>
                        <div className="aspect-[3/4] w-full overflow-hidden bg-slate-200">
                          <img
                            src={asset.downloadPath}
                            alt={asset.suggestedFilename}
                            className="h-full w-full object-contain"
                          />
                        </div>
                        <div className="flex items-center justify-between px-3 py-2 text-xs">
                          <span className="font-mono text-[11px] text-slate-500">
                            {asset.width}×{asset.height}
                          </span>
                          <div className="flex items-center gap-2">
                            <a
                              href={asset.downloadPath}
                              target="_blank"
                              rel="noreferrer"
                              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 hover:bg-slate-100"
                            >
                              打开原图
                            </a>
                            <a
                              href={asset.downloadPath}
                              download={asset.suggestedFilename}
                              className="rounded bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-slate-800"
                            >
                              保存原图
                            </a>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                </div>

                <div className="space-y-3 rounded-lg border-2 border-emerald-700 bg-emerald-50/60 p-5 shadow-xs">
                  <div>
                    <h3 className="text-sm font-semibold text-emerald-950">
                      实际发布后人工登记「已发布」
                    </h3>
                    <p className="mt-1 text-xs text-emerald-900">
                      系统绝不自动发帖；在小红书/抖音手动发布完成后点击下方按钮同步进度，作品链接可现在填写或稍后补录。
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="text-[11px] font-medium text-emerald-900">
                        作品链接（可选，可后补）
                      </label>
                      <input
                        type="url"
                        value={publishUrlInput}
                        onChange={(e) => setPublishUrlInput(e.target.value)}
                        placeholder="https://www.xiaohongshu.com/explore/..."
                        className="mt-1 w-full rounded border border-emerald-300 bg-white px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] font-medium text-emerald-900">
                        平台实际发布时间（可选，留空则按确认时间记）
                      </label>
                      <input
                        type="datetime-local"
                        value={publishTimeInput}
                        onChange={(e) => setPublishTimeInput(e.target.value)}
                        className="mt-1 w-full rounded border border-emerald-300 bg-white px-3 py-2 text-xs"
                      />
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={publishing}
                    onClick={() =>
                      void handleConfirmPublish({
                        releaseId: detail.data.releaseId,
                        platformPostUrl: publishUrlInput,
                        platformPublishedAtLocal: publishTimeInput,
                      })
                    }
                    className="rounded-md bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-600 disabled:opacity-50"
                  >
                    {publishing ? "登记中..." : `确认 V${detail.data.releaseNo} 已手动发布`}
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
