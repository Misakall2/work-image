"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
} from "@work-image/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";

export function LoginForm() {
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [deviceName, setDeviceName] = useState("电脑创作台");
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
      router.push("/");
      router.refresh();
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
    return (
      <div className="flex items-center gap-2.5 py-6 text-sm text-[#7d7267]">
        <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#e0533c]/30 border-t-[#e0533c]" />
        正在校验登录状态...
      </div>
    );
  }

  if (session) {
    return (
      <div className="space-y-4">
        <div className="rounded-2xl border border-[#cde6d7] bg-[#eef7f1] p-4 text-sm text-[#1d5e3c]">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#1d5e3c] text-xs font-semibold text-white">
              {session.user.username.slice(0, 2).toUpperCase()}
            </span>
            <div>
              <p className="font-semibold">已登录工作台</p>
              <p className="mt-0.5 text-xs text-[#2b724d]">
                {session.user.username} · {session.device.deviceName}
              </p>
            </div>
          </div>
        </div>

        {errorMessage ? (
          <p className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
            {errorMessage}
          </p>
        ) : null}

        <div className="flex flex-col gap-2.5">
          <Link
            href="/"
            className="studio-btn-primary w-full px-4 py-2.5 text-center text-sm"
          >
            进入今日工作台
          </Link>
          <Link
            href="/accounts"
            className="studio-btn-secondary w-full px-4 py-2.5 text-center text-sm"
          >
            前往账号资料卡
          </Link>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleLogout()}
            className="w-full rounded-xl px-4 py-2 text-xs font-medium text-[#7d7267] hover:bg-[#f3eee7] hover:text-[#231f1c] disabled:opacity-50"
          >
            {submitting ? "退出中..." : "退出当前账号"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void handleLogin(e)} className="space-y-4">
      <div>
        <label htmlFor="username" className="block text-xs font-medium text-[#574d44]">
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
          className="mt-1.5 block w-full border px-3.5 py-2.5 text-sm text-[#231f1c] placeholder:text-[#a89d91]"
          placeholder="请输入运营者账号"
        />
      </div>

      <div>
        <label htmlFor="password" className="block text-xs font-medium text-[#574d44]">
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
          className="mt-1.5 block w-full border px-3.5 py-2.5 text-sm text-[#231f1c] placeholder:text-[#a89d91]"
          placeholder="请输入密码"
        />
      </div>

      <div>
        <label htmlFor="deviceName" className="block text-xs font-medium text-[#574d44]">
          当前设备名称
        </label>
        <input
          id="deviceName"
          name="deviceName"
          type="text"
          value={deviceName}
          onChange={(e) => setDeviceName(e.target.value)}
          className="mt-1.5 block w-full border px-3.5 py-2.5 text-sm text-[#231f1c]"
        />
      </div>

      {errorMessage ? (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
          {errorMessage}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={submitting}
        className="studio-btn-primary mt-2 w-full px-4 py-2.5 text-sm disabled:opacity-50"
      >
        {submitting ? "登录中..." : "进入创作工作台"}
      </button>
    </form>
  );
}
