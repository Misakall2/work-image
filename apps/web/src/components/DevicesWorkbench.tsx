"use client";

import {
  type Account,
  AccountListResponseSchema,
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  type CreateDeviceBindTokenResponse,
  CreateDeviceBindTokenResponseSchema,
  DeviceAuditLogListResponseSchema,
  type DeviceDetail,
  type DeviceGroupAuditLog,
  DeviceListResponseSchema,
  GenericApiErrorSchema,
  type PhoneGroup,
  PhoneGroupListResponseSchema,
  PhoneGroupResponseSchema,
  RevokeDeviceResponseSchema,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";

const AUDIT_ACTION_BADGE: Record<string, { label: string; cls: string }> = {
  bind: { label: "首次绑定", cls: "bg-emerald-50 text-emerald-700" },
  rebind: { label: "重新绑组", cls: "bg-sky-50 text-sky-700" },
  revoke: { label: "吊销设备", cls: "bg-rose-50 text-rose-700" },
};

export function DevicesWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [phoneGroups, setPhoneGroups] = useState<PhoneGroup[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [devices, setDevices] = useState<DeviceDetail[]>([]);
  const [auditLogs, setAuditLogs] = useState<DeviceGroupAuditLog[]>([]);
  const [loading, setLoading] = useState(false);

  // Create / Edit phone group form
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [groupName, setGroupName] = useState("");
  const [groupNote, setGroupNote] = useState("");
  const [assignedAccountIds, setAssignedAccountIds] = useState<Set<string>>(new Set());
  const [groupSaving, setGroupSaving] = useState(false);

  // One-time bind token modal/card
  const [issuedToken, setIssuedToken] = useState<CreateDeviceBindTokenResponse | null>(null);
  const [tokenIssuingGroupId, setTokenIssuingGroupId] = useState<string | null>(null);

  // Revocation state
  const [revokeReasonById, setRevokeReasonById] = useState<Record<string, string>>({});
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [groupsRes, accountsRes, devicesRes, logsRes] = await Promise.all([
        fetch("/api/phone-groups", { credentials: "same-origin", cache: "no-store" }),
        fetch("/api/accounts?page=1&pageSize=100", { credentials: "same-origin", cache: "no-store" }),
        fetch("/api/devices", { credentials: "same-origin", cache: "no-store" }),
        fetch("/api/devices/audit-logs?page=1&pageSize=50", {
          credentials: "same-origin",
          cache: "no-store",
        }),
      ]);

      if (groupsRes.ok) {
        const parsed = PhoneGroupListResponseSchema.safeParse(await groupsRes.json());
        if (parsed.success) setPhoneGroups(parsed.data.items);
      }
      if (accountsRes.ok) {
        const parsed = AccountListResponseSchema.safeParse(await accountsRes.json());
        if (parsed.success) setAccounts(parsed.data.items);
      }
      if (devicesRes.ok) {
        const parsed = DeviceListResponseSchema.safeParse(await devicesRes.json());
        if (parsed.success) setDevices(parsed.data.items);
      }
      if (logsRes.ok) {
        const parsed = DeviceAuditLogListResponseSchema.safeParse(await logsRes.json());
        if (parsed.success) setAuditLogs(parsed.data.items);
      }
    } finally {
      setLoading(false);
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
      void loadAll();
    }
  }, [session, loadAll]);

  function resetGroupForm() {
    setEditingGroupId(null);
    setGroupName("");
    setGroupNote("");
    setAssignedAccountIds(new Set());
  }

  function startEditGroup(group: PhoneGroup) {
    setEditingGroupId(group.id);
    setGroupName(group.name);
    setGroupNote(group.note ?? "");
    setAssignedAccountIds(new Set(group.accounts.map((a) => a.id)));
    setFeedback(null);
  }

  async function handleSaveGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!csrfToken) return;
    setGroupSaving(true);
    setFeedback(null);
    try {
      const url = editingGroupId ? `/api/phone-groups/${editingGroupId}` : "/api/phone-groups";
      const method = editingGroupId ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          name: groupName.trim(),
          note: groupNote.trim() || null,
          accountIds: Array.from(assignedAccountIds),
        }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "保存手机分组失败",
        });
        return;
      }
      const saved = PhoneGroupResponseSchema.parse(body).phoneGroup;
      setFeedback({
        kind: "ok",
        text: editingGroupId
          ? `已更新手机分组「${saved.name}」（负责 ${saved.accountCount} 个账号）`
          : `已创建手机分组「${saved.name}」（负责 ${saved.accountCount} 个账号）`,
      });
      resetGroupForm();
      await loadAll();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，保存手机分组失败" });
    } finally {
      setGroupSaving(false);
    }
  }

  async function handleIssueBindToken(group: PhoneGroup) {
    if (!csrfToken) return;
    setTokenIssuingGroupId(group.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/phone-groups/${group.id}/bind-tokens`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "x-csrf-token": csrfToken,
        },
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "签发一次性绑定码失败",
        });
        return;
      }
      const issued = CreateDeviceBindTokenResponseSchema.parse(body);
      setIssuedToken(issued);
      setFeedback({
        kind: "ok",
        text: `已为「${issued.phoneGroupName}」签发 10 分钟一次性绑定码（仅显示本次，库内不保存明文）`,
      });
    } catch {
      setFeedback({ kind: "err", text: "网络异常，签发绑定码失败" });
    } finally {
      setTokenIssuingGroupId(null);
    }
  }

  async function handleRevokeDevice(device: DeviceDetail) {
    if (!csrfToken) return;
    setRevokingId(device.id);
    setFeedback(null);
    try {
      const reason = revokeReasonById[device.id]?.trim() || "电脑端手动吊销设备";
      const res = await fetch(`/api/devices/${device.id}/revoke`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ reason }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({
          kind: "err",
          text: err.success ? err.data.message : "吊销设备失败",
        });
        return;
      }
      const parsed = RevokeDeviceResponseSchema.parse(body);
      setFeedback({
        kind: "ok",
        text: `已吊销设备「${device.deviceName}」，级联失效 ${parsed.revokedSessionsCount} 个活跃会话并写入审计日志`,
      });
      await loadAll();
    } catch {
      setFeedback({ kind: "err", text: "网络异常，吊销设备失败" });
    } finally {
      setRevokingId(null);
    }
  }

  async function copyText(text: string, label: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setFeedback({ kind: "ok", text: `已复制${label}` });
        return;
      }
    } catch {
      // Fallback below
    }
    setFeedback({ kind: "ok", text: `请手动选中复制${label}` });
  }

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在校验登录会话...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        <p className="font-medium">请先从电脑端登录工作台后再管理手机分组与设备审计。</p>
        <Link
          href="/login"
          className="mt-4 inline-block rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          前往登录页
        </Link>
      </div>
    );
  }

  const isDesktop = session.device.deviceType === "pc";

  return (
    <div className="space-y-6">
      {!isDesktop ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
          当前以<strong>手机设备（{session.device.deviceName}）</strong>登录：按安全规范，手机端仅可只读查看分组与审计记录，严禁修改手机分组、签发绑定码或吊销设备，请回到电脑端操作。
        </div>
      ) : null}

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

      {/* One-time bind token banner (shown once until dismissed) */}
      {issuedToken ? (
        <section className="space-y-2 rounded-lg border border-sky-300 bg-sky-50 p-4 text-xs text-sky-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              一次性绑定码已签发 · 分组「{issuedToken.phoneGroupName}」
            </h2>
            <button
              type="button"
              onClick={() => setIssuedToken(null)}
              className="rounded border border-sky-300 bg-white px-2.5 py-1 text-[11px] text-sky-900 hover:bg-sky-100"
            >
              我已保存，关闭明文
            </button>
          </div>
          <p className="text-sky-900">
            有效期 10 分钟（截止 {new Date(issuedToken.expiresAt).toLocaleString()}），单次消费后立即作废。在目标手机打开下方链接或输入绑定码即可绑定至本分组：
          </p>
          <div className="flex flex-wrap items-center gap-2 rounded bg-white p-2.5 font-mono text-xs">
            <span className="break-all font-semibold text-slate-900">{issuedToken.bindCode}</span>
            <button
              type="button"
              onClick={() => void copyText(issuedToken.bindCode, "一次性绑定码")}
              className="ml-auto rounded bg-slate-900 px-2.5 py-1 font-sans text-[11px] text-white"
            >
              复制绑定码
            </button>
            <button
              type="button"
              onClick={() =>
                void copyText(
                  `${typeof window !== "undefined" ? window.location.origin : ""}${issuedToken.bindUrlPath}`,
                  "手机快捷绑定链接",
                )
              }
              className="rounded border border-slate-300 px-2.5 py-1 font-sans text-[11px] text-slate-800"
            >
              复制手机链接
            </button>
          </div>
        </section>
      ) : null}

      {/* Phone groups list + create/edit form */}
      <div className="grid gap-6 lg:grid-cols-12">
        <section className="space-y-3 lg:col-span-7">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              手机分组列表（{phoneGroups.length} 组）
            </h2>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50"
            >
              {loading ? "刷新中..." : "刷新"}
            </button>
          </div>

          {phoneGroups.length === 0 ? (
            <p className="rounded-lg border border-slate-200 bg-white p-6 text-sm text-slate-500">
              尚未创建手机分组。请在右侧新建分组（如「主发手机 A」「副发手机 B」）并勾选该手机负责的小红书/抖音账号。
            </p>
          ) : (
            <div className="space-y-3">
              {phoneGroups.map((group) => (
                <article
                  key={group.id}
                  className="space-y-2.5 rounded-lg border border-slate-200 bg-white p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="font-medium text-slate-900">{group.name}</h3>
                      {group.note ? (
                        <p className="text-xs text-slate-500">{group.note}</p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="rounded bg-emerald-50 px-2 py-0.5 text-emerald-700">
                        活跃手机：{group.activeDeviceCount}
                      </span>
                      <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-600">
                        负责账号：{group.accountCount}
                      </span>
                      {isDesktop ? (
                        <>
                          <button
                            type="button"
                            disabled={tokenIssuingGroupId === group.id}
                            onClick={() => void handleIssueBindToken(group)}
                            className="rounded bg-slate-900 px-2.5 py-1 text-white hover:bg-slate-800 disabled:opacity-50"
                          >
                            {tokenIssuingGroupId === group.id ? "签发中..." : "签发 10 分钟绑定码"}
                          </button>
                          <button
                            type="button"
                            onClick={() => startEditGroup(group)}
                            className="rounded border border-slate-300 px-2.5 py-1 text-slate-700 hover:bg-slate-50"
                          >
                            编辑/分号
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>

                  {group.accounts.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {group.accounts.map((acc) => (
                        <span
                          key={acc.id}
                          className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700"
                        >
                          {acc.nickname}（<code className="font-mono">{acc.platformAccountCode}</code>）
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-amber-700">该分组尚未分配发帖账号</p>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h2 className="text-sm font-semibold text-slate-900">
              {editingGroupId ? "编辑手机分组与负责账号" : "新建手机分组"}
            </h2>
            {editingGroupId ? (
              <button
                type="button"
                onClick={resetGroupForm}
                className="text-xs text-slate-500 hover:text-slate-900"
              >
                取消编辑
              </button>
            ) : null}
          </div>

          <form onSubmit={(e) => void handleSaveGroup(e)} className="space-y-3 text-xs">
            <div>
              <label className="block font-medium text-slate-700">分组名称 *</label>
              <input
                type="text"
                required
                disabled={!isDesktop}
                value={groupName}
                onChange={(e) => setGroupName(e.target.value)}
                placeholder="如：手机 A 组（主力瓦工号）"
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700">备注（可选）</label>
              <input
                type="text"
                disabled={!isDesktop}
                value={groupNote}
                onChange={(e) => setGroupNote(e.target.value)}
                placeholder="如：黑色 iPhone 15，专发贵阳老房卫生间账号"
                className="mt-1 w-full rounded-md border border-slate-300 px-2.5 py-1.5 text-sm disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-700">
                分配该分组负责的账号（已勾选 {assignedAccountIds.size} 个）
              </label>
              <div className="mt-1.5 max-h-56 space-y-1 overflow-auto rounded border border-slate-200 p-2">
                {accounts.length === 0 ? (
                  <p className="p-2 text-slate-500">暂无账号，请先前往「账号资料卡」建号或批量导入。</p>
                ) : (
                  accounts.map((acc) => (
                    <label
                      key={acc.id}
                      className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-slate-50"
                    >
                      <input
                        type="checkbox"
                        disabled={!isDesktop}
                        checked={assignedAccountIds.has(acc.id)}
                        onChange={(e) => {
                          const next = new Set(assignedAccountIds);
                          if (e.target.checked) next.add(acc.id);
                          else next.delete(acc.id);
                          setAssignedAccountIds(next);
                        }}
                      />
                      <span className="font-medium text-slate-800">{acc.nickname}</span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {acc.platformAccountCode}
                      </span>
                      {acc.isMyPostingAccount ? (
                        <span className="ml-auto rounded bg-emerald-50 px-1 text-[10px] text-emerald-700">
                          发帖名单
                        </span>
                      ) : null}
                    </label>
                  ))
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={!isDesktop || groupSaving}
              className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {groupSaving ? "保存中..." : editingGroupId ? "保存分组修改" : "创建手机分组"}
            </button>
          </form>
        </section>
      </div>

      {/* Bound Devices Inventory */}
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-base font-semibold text-slate-900">
          已登记终端设备（共 {devices.length} 台）
        </h2>
        <div className="overflow-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 text-slate-500">
              <tr>
                <th className="py-2 pr-3">设备名称 / 类型</th>
                <th className="py-2 pr-3">所属手机分组</th>
                <th className="py-2 pr-3">状态 / 活跃会话</th>
                <th className="py-2 pr-3">最近活跃</th>
                <th className="py-2">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {devices.map((dev) => (
                <tr key={dev.id}>
                  <td className="py-2.5 pr-3">
                    <span className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px]">
                      {dev.deviceType === "mobile" ? "手机" : "电脑"}
                    </span>
                    <span className="font-medium text-slate-900">{dev.deviceName}</span>
                    {dev.isCurrentDevice ? (
                      <span className="ml-1.5 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] text-sky-700">
                        当前终端
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-700">
                    {dev.phoneGroupName ?? (dev.deviceType === "pc" ? "全部分组（PC 视图）" : "未分组")}
                  </td>
                  <td className="py-2.5 pr-3">
                    {dev.revokedAt ? (
                      <span className="rounded bg-rose-50 px-2 py-0.5 text-rose-700">
                        已吊销{dev.revokedReason ? `（${dev.revokedReason}）` : ""}
                      </span>
                    ) : (
                      <span className="rounded bg-emerald-50 px-2 py-0.5 text-emerald-700">
                        活跃 · {dev.activeSessionCount} 会话
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-500">
                    {dev.lastSeenAt ? new Date(dev.lastSeenAt).toLocaleString() : "—"}
                  </td>
                  <td className="py-2.5">
                    {isDesktop && !dev.revokedAt && !dev.isCurrentDevice ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          value={revokeReasonById[dev.id] ?? ""}
                          onChange={(e) =>
                            setRevokeReasonById((prev) => ({ ...prev, [dev.id]: e.target.value }))
                          }
                          placeholder="吊销原因（可选）"
                          className="w-32 rounded border border-slate-300 px-2 py-1 text-[11px]"
                        />
                        <button
                          type="button"
                          disabled={revokingId === dev.id}
                          onClick={() => void handleRevokeDevice(dev)}
                          className="rounded bg-rose-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-600 disabled:opacity-50"
                        >
                          {revokingId === dev.id ? "吊销中..." : "立即吊销"}
                        </button>
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Immutable Device Group Audit Logs */}
      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5">
        <h2 className="text-base font-semibold text-slate-900">
          设备分组与吊销审计日志（最近 {auditLogs.length} 条）
        </h2>
        {auditLogs.length === 0 ? (
          <p className="text-xs text-slate-500">暂无手机绑定、换组或设备吊销审计记录。</p>
        ) : (
          <div className="overflow-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="py-2 pr-3">时间</th>
                  <th className="py-2 pr-3">动作</th>
                  <th className="py-2 pr-3">设备</th>
                  <th className="py-2 pr-3">原分组 → 新分组</th>
                  <th className="py-2">操作人</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => {
                  const badge = AUDIT_ACTION_BADGE[log.action] ?? {
                    label: log.action,
                    cls: "bg-slate-100 text-slate-700",
                  };
                  return (
                    <tr key={log.id}>
                      <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3">
                        <span className={`rounded px-1.5 py-0.5 text-[11px] ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-2 pr-3 font-medium text-slate-800">{log.deviceName}</td>
                      <td className="py-2 pr-3 text-slate-700">
                        {log.oldPhoneGroupName ?? "无"} → {log.newPhoneGroupName ?? "无"}
                      </td>
                      <td className="py-2 text-slate-600">{log.actorUsername}</td>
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
