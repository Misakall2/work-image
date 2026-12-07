"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  ConfirmDailyPriceResponseSchema,
  GenericApiErrorSchema,
  type PriceConfirmRequiredError,
  PriceConfirmRequiredErrorSchema,
  type ReadyReleaseItem,
  ReadyReleaseListResponseSchema,
  type ReleaseClaimCopyResponse,
  ReleaseClaimCopyResponseSchema,
  type ReleaseClaimError,
  ReleaseClaimErrorSchema,
} from "@work-image/shared";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type DetailState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; data: ReleaseClaimCopyResponse }
  | { kind: "price_confirm_required"; err: PriceConfirmRequiredError }
  | { kind: "release_blocked"; err: ReleaseClaimError }
  | { kind: "error"; message: string; requiresRelogin?: boolean };

export function MobileClaimWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [todayDateBj, setTodayDateBj] = useState<string>("");
  const [enforcedPhoneGroupId, setEnforcedPhoneGroupId] = useState<string | null>(null);
  const [items, setItems] = useState<ReadyReleaseItem[]>([]);
  const [selectedReleaseId, setSelectedReleaseId] = useState<string | null>(null);
  const [detail, setDetail] = useState<DetailState>({ kind: "idle" });

  const [confirmingPrice, setConfirmingPrice] = useState(false);
  const [copyToast, setCopyToast] = useState<string | null>(null);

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
      setSelectedReleaseId((prev) => prev ?? parsed.data.items[0]?.releaseId ?? null);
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
      void loadReadyList();
    }
  }, [session, loadReadyList]);

  useEffect(() => {
    if (session && selectedReleaseId) {
      void loadReleaseDetail(selectedReleaseId);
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

  async function handleCopy(label: string, text: string) {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopyToast(`已复制「${label}」（如目标手机浏览器拦截剪贴板，可在下方文本框长按手动全选复制）`);
        return;
      }
    } catch {
      // Fall through to manual copy instruction (ADR-0001)
    }
    setCopyToast(`当前浏览器未授予剪贴板权限，请直接长按选中下方「${label}」手动复制`);
  }

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在检查登录会话与设备分组...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        请先登录工作台后领取待发定稿。{" "}
        <Link href="/login" className="font-medium underline">
          前往登录
        </Link>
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
              服务端锁定分组：{enforcedPhoneGroupId.slice(0, 8)}
            </span>
          )}
          {todayDateBj && (
            <span className="font-mono text-slate-500">北京自然日：{todayDateBj}</span>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            void loadReadyList();
            if (selectedReleaseId) void loadReleaseDetail(selectedReleaseId);
          }}
          className="rounded border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
        >
          刷新待发列表
        </button>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <aside className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs lg:col-span-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-900">
            待发布定稿（{items.length}）
          </h2>
          {items.length === 0 ? (
            <p className="text-xs text-slate-500">
              当前设备范围下暂无可领取的待发定稿。请先在电脑端完成审核定稿。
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
                        <span
                          className={
                            active ? "text-slate-300" : "text-slate-500"
                          }
                        >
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
                  <li key={`${q.itemName}-${i}`} className="flex items-center justify-between py-2">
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
                <button
                  type="button"
                  onClick={() => void loadReadyList()}
                  className="rounded-md border border-rose-300 bg-white px-3 py-2 text-xs font-medium text-rose-800 hover:bg-rose-100"
                >
                  刷新待发列表
                </button>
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
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
