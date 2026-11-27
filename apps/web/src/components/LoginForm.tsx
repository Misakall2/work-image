"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";

export function LoginForm() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState("电脑工作台");
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      try {
        const res = await fetch("/api/auth/me", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!active) return;
        if (res.ok) {
          const parsed = AuthSessionResponseSchema.safeParse(await res.json());
          if (parsed.success) {
            setSession(parsed.data);
            // Synchronizer CSRF token is kept strictly in memory state (never localStorage/Cookie).
            setCsrfToken(parsed.data.csrfToken);
          }
        }
      } catch {
        // Ignore offline probe errors on initial mount
      } finally {
        if (active) setChecking(false);
      }
    }
    void restoreSession();
    return () => {
      active = false;
    };
  }, []);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          username: username.trim(),
          password,
          deviceName: deviceName.trim() || undefined,
        }),
      });

      const body: unknown = await res.json();
      if (!res.ok) {
        const parsedErr = GenericApiErrorSchema.safeParse(body);
        setErrorMessage(
          parsedErr.success ? parsedErr.data.message : "登录失败，请检查账号密码或稍后再试",
        );
        return;
      }

      const parsedSession = AuthSessionResponseSchema.parse(body);
      setSession(parsedSession);
      setCsrfToken(parsedSession.csrfToken);
      setPassword("");
    } catch {
      setErrorMessage("无法连接到工作台认证服务，请确认 API 服务已启动");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleLogout() {
    if (!csrfToken) return;
    setSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await fetch("/api/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "x-csrf-token": csrfToken,
        },
      });
      if (!res.ok) {
        setErrorMessage("退出登录失败，请刷新页面重试");
        return;
      }
      setSession(null);
      setCsrfToken(null);
    } catch {
      setErrorMessage("网络异常，退出登录失败");
    } finally {
      setSubmitting(false);
    }
  }

  if (checking) {
    return <p className="text-sm text-slate-500">正在检查当前会话状态...</p>;
  }

  if (session) {
    return (
      <div className="space-y-4">
        <div className="rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          <p className="font-medium">已登录私人工作台</p>
          <p className="mt-1 text-xs text-emerald-800">
            运营者：<span className="font-mono">{session.user.username}</span> · 设备：
            {session.device.deviceName}（{session.device.deviceType}）
          </p>
          <p className="mt-1 text-xs text-emerald-700">
            Synchronizer CSRF 令牌已加载至页面内存态（不写入本地存储）。
          </p>
        </div>

        {errorMessage ? (
          <p className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {errorMessage}
          </p>
        ) : null}

        <div className="flex flex-col gap-2">
          <Link
            href="/accounts"
            className="w-full rounded-md bg-slate-900 px-4 py-2 text-center text-sm font-medium text-white hover:bg-slate-800"
          >
            进入账号资料卡管理
          </Link>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleLogout()}
            className="w-full rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {submitting ? "退出中..." : "退出当前会话"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
      <div>
        <label htmlFor="username" className="block text-sm font-medium text-slate-700">
          工作台账号
        </label>
        <input
          id="username"
          name="username"
          type="text"
          required
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
          placeholder="请输入运营者账号"
        />
      </div>

      <div>
        <label htmlFor="password" className="block text-sm font-medium text-slate-700">
          登录密码
        </label>
        <input
          id="password"
          name="password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
          placeholder="请输入密码"
        />
      </div>

      <div>
        <label htmlFor="deviceName" className="block text-sm font-medium text-slate-700">
          当前设备名称
        </label>
        <input
          id="deviceName"
          name="deviceName"
          type="text"
          value={deviceName}
          onChange={(e) => setDeviceName(e.target.value)}
          className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-900 focus:outline-none"
        />
      </div>

      {errorMessage ? (
        <p className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {errorMessage}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="w-full rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
      >
        {submitting ? "登录中..." : "登录工作台"}
      </button>
    </form>
  );
}
