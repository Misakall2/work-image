"use client";

import {
  type AuthSessionResponse,
  AuthSessionResponseSchema,
  CreateRiskWordRuleVersionResponseSchema,
  GenericApiErrorSchema,
  type RiskWordRuleItem,
  type RiskWordRuleVersion,
  RiskWordRuleVersionsResponseSchema,
  type RiskWordSeverity,
} from "@work-image/shared";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useState } from "react";

export function RiskWordRulesWorkbench() {
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);

  const [activeVersion, setActiveVersion] = useState<RiskWordRuleVersion | null>(null);
  const [versions, setVersions] = useState<RiskWordRuleVersion[]>([]);
  const [draftItems, setDraftItems] = useState<RiskWordRuleItem[]>([]);

  const [newWord, setNewWord] = useState("");
  const [newSeverity, setNewSeverity] = useState<RiskWordSeverity>("must_fix");
  const [newReason, setNewReason] = useState("");
  const [newSuggestion, setNewSuggestion] = useState("");

  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadRules = useCallback(async () => {
    const res = await fetch("/api/risk-word-rules", {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = RiskWordRuleVersionsResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setActiveVersion(parsed.data.activeVersion);
      setVersions(parsed.data.versions);
      setDraftItems(parsed.data.activeVersion?.items ?? []);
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
      void loadRules();
    }
  }, [session, loadRules]);

  function handleAddLocalItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const word = newWord.trim();
    const reason = newReason.trim();
    if (!word || !reason) return;
    if (draftItems.some((item) => item.word.toLowerCase() === word.toLowerCase())) {
      setFeedback({ kind: "err", text: `词条「${word}」已存在，请勿重复添加` });
      return;
    }
    const suggestion = newSuggestion.trim() || undefined;
    setDraftItems([
      ...draftItems,
      suggestion
        ? { word, severity: newSeverity, reason, suggestion }
        : { word, severity: newSeverity, reason },
    ]);
    setNewWord("");
    setNewReason("");
    setNewSuggestion("");
    setFeedback(null);
  }

  function handleRemoveLocalItem(word: string) {
    setDraftItems((prev) => prev.filter((item) => item.word !== word));
  }

  async function handlePublishVersion() {
    if (!csrfToken) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/risk-word-rules/versions", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ items: draftItems }),
      });
      const body: unknown = await res.json();
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(body);
        setFeedback({ kind: "err", text: err.success ? err.data.message : "发布词表版本失败" });
        return;
      }
      const created = CreateRiskWordRuleVersionResponseSchema.parse(body).version;
      setFeedback({
        kind: "ok",
        text: `已发布并生效个人风险词规则 v${created.versionNo}（共 ${created.items.length} 条）`,
      });
      await loadRules();
    } finally {
      setSaving(false);
    }
  }

  if (authLoading) {
    return <p className="text-sm text-slate-500">正在校验登录会话...</p>;
  }

  if (!session) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-6 text-sm text-amber-900">
        <p className="font-medium">请先登录私人工作台后再维护个人风险词规则。</p>
        <Link
          href="/login"
          className="mt-4 inline-block rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
        >
          前往登录页
        </Link>
      </div>
    );
  }

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <section className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-7">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-medium text-slate-900">
              当前编辑词表（{activeVersion ? `基于生效版 v${activeVersion.versionNo}` : "空表起步"}）
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              按 PRD §5.3 从空表起步；「必须修改」会阻断内置检查，「提醒看上下文」仅提醒并支持人工核对保留。
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handlePublishVersion()}
            className="shrink-0 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {saving ? "发布中..." : `发布生效新版本 v${(activeVersion?.versionNo ?? 0) + 1}`}
          </button>
        </div>

        <form onSubmit={handleAddLocalItem} className="grid gap-2.5 rounded-md bg-slate-50 p-3.5 text-xs">
          <div className="grid grid-cols-3 gap-2">
            <input
              type="text"
              required
              value={newWord}
              onChange={(e) => setNewWord(e.target.value)}
              placeholder="风险词（如：全贵阳最低价 / 漏水）"
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5"
            />
            <select
              value={newSeverity}
              onChange={(e) => setNewSeverity(e.target.value as RiskWordSeverity)}
              className="rounded border border-slate-300 bg-white px-2 py-1.5"
            >
              <option value="must_fix">必须修改 (must_fix)</option>
              <option value="context_warn">提醒看上下文 (context_warn)</option>
            </select>
            <input
              type="text"
              required
              value={newReason}
              onChange={(e) => setNewReason(e.target.value)}
              placeholder="命中原因（如：绝对化价格承诺）"
              className="rounded border border-slate-300 bg-white px-2.5 py-1.5"
            />
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={newSuggestion}
              onChange={(e) => setNewSuggestion(e.target.value)}
              placeholder="建议改写表述（可选，如：按实际施工项目透明报价）"
              className="flex-1 rounded border border-slate-300 bg-white px-2.5 py-1.5"
            />
            <button
              type="submit"
              className="rounded bg-slate-800 px-3 py-1.5 font-medium text-white hover:bg-slate-700"
            >
              + 加入待发布词表
            </button>
          </div>
        </form>

        {feedback ? (
          <p
            className={`rounded border px-3 py-2 text-xs ${
              feedback.kind === "ok"
                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                : "border-rose-200 bg-rose-50 text-rose-800"
            }`}
          >
            {feedback.text}
          </p>
        ) : null}

        {draftItems.length === 0 ? (
          <p className="rounded border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
            当前词表为空。可上方添加常用违禁词或语境词后点击「发布生效新版本」。
          </p>
        ) : (
          <ul className="divide-y divide-slate-100 rounded border border-slate-100 text-xs">
            {draftItems.map((item) => (
              <li key={item.word} className="flex items-start justify-between gap-3 px-3.5 py-2.5">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-900">{item.word}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                        item.severity === "must_fix"
                          ? "bg-rose-100 text-rose-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {item.severity === "must_fix" ? "必须修改" : "提醒看上下文"}
                    </span>
                  </div>
                  <p className="text-slate-600">
                    原因：{item.reason}
                    {item.suggestion ? ` · 建议：${item.suggestion}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveLocalItem(item.word)}
                  className="text-rose-600 hover:underline"
                >
                  移除
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-5 lg:col-span-5">
        <h2 className="border-b border-slate-100 pb-3 text-base font-medium text-slate-900">
          历史规则版本（共 {versions.length} 版）
        </h2>
        {versions.length === 0 ? (
          <p className="text-xs text-slate-500">尚未发布过个人风险词规则版本。</p>
        ) : (
          <ul className="space-y-2.5 text-xs">
            {versions.map((ver) => (
              <li
                key={ver.id}
                className={`rounded border p-3 ${
                  ver.isActive
                    ? "border-emerald-300 bg-emerald-50/40"
                    : "border-slate-200 bg-slate-50/40"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-white">
                      v{ver.versionNo}
                    </span>
                    {ver.isActive ? (
                      <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">
                        当前生效
                      </span>
                    ) : null}
                    <span className="text-slate-500">{ver.items.length} 条词规</span>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    {new Date(ver.createdAt).toLocaleString("zh-CN")}
                  </span>
                </div>
                <p className="mt-1.5 text-slate-600">
                  {ver.items.map((i) => i.word).join("、") || "（空词表）"}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
