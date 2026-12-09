"use client";

import {
  type ButtonBindingItem,
  ButtonBindingListResponseSchema,
  ButtonBindingResponseSchema,
  type ButtonKey,
  GenericApiErrorSchema,
  RunTaskSkillResponseSchema,
  type SkillDetail,
  SkillDetailResponseSchema,
  type SkillDryRunResponse,
  SkillDryRunResponseSchema,
  SkillListResponseSchema,
  type SkillOutputType,
  type SkillSummary,
  TaskListResponseSchema,
  type TaskSummary,
} from "@work-image/shared";
import { useCallback, useEffect, useState } from "react";

const BUTTON_LABEL: Record<ButtonKey, string> = {
  prepare_doubao: "准备豆包指令",
  prepare_images: "准备配图",
  check_copy: "检查成稿",
};

const STARTER_SKILL_BODY = [
  "请用{{city}}{{trade_role}}（{{public_title}}）第一人称写一篇小红书装修笔记。",
  "选题角度：{{topic_angle}}；开头切入：{{opening_hook}}；主卖点：{{main_selling_point}}。",
  "本篇补充说明：{{custom_note}}。",
  "已确认事实：{{confirmed_facts}}。",
  "请分别输出「标题：」「正文：」「话题：」，正文 900 字以内。",
].join("\n");

export function SkillsWorkbenchSection({ csrfToken }: { csrfToken: string | null }) {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [bindings, setBindings] = useState<ButtonBindingItem[]>([]);
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<SkillDetail | null>(null);

  // Import Skill form state
  const [importName, setImportName] = useState("工长透明拆解写稿 Skill");
  const [importButton, setImportButton] = useState<ButtonKey>("prepare_doubao");
  const [importOutputType, setImportOutputType] = useState<SkillOutputType>("doubao_prompt");
  const [importContentBody, setImportContentBody] = useState(STARTER_SKILL_BODY);
  const [includeUnsupportedStep, setIncludeUnsupportedStep] = useState(false);

  // New version editor
  const [nextVersionBody, setNextVersionBody] = useState("");

  // Dry-run & formal run state
  const [selectedTaskId, setSelectedTaskId] = useState("");
  const [extraCustomNote, setExtraCustomNote] = useState("透明合同清单，增项提前确认");
  const [dryRunResult, setDryRunResult] = useState<SkillDryRunResponse | null>(null);

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    const [skillsRes, bindingsRes, tasksRes] = await Promise.all([
      fetch("/api/skills", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/button-bindings", { credentials: "same-origin", cache: "no-store" }),
      fetch("/api/tasks?page=1&pageSize=30", { credentials: "same-origin", cache: "no-store" }),
    ]);

    if (skillsRes.ok) {
      const parsed = SkillListResponseSchema.safeParse(await skillsRes.json());
      if (parsed.success) setSkills(parsed.data.items);
    }
    if (bindingsRes.ok) {
      const parsed = ButtonBindingListResponseSchema.safeParse(await bindingsRes.json());
      if (parsed.success) setBindings(parsed.data.items);
    }
    if (tasksRes.ok) {
      const parsed = TaskListResponseSchema.safeParse(await tasksRes.json());
      if (parsed.success) {
        setTasks(parsed.data.items);
        setSelectedTaskId((prev) => prev || parsed.data.items[0]?.id || "");
      }
    }
  }, []);

  const openSkillDetail = useCallback(async (skillId: string) => {
    const res = await fetch(`/api/skills/${encodeURIComponent(skillId)}`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return;
    const parsed = SkillDetailResponseSchema.safeParse(await res.json());
    if (parsed.success) {
      setSelectedSkill(parsed.data.skill);
      setNextVersionBody(parsed.data.skill.versions[0]?.contentBody ?? "");
      setDryRunResult(null);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleImportSkill = async () => {
    if (!csrfToken) return;
    setBusyKey("import");
    setFeedback(null);
    try {
      const steps = includeUnsupportedStep
        ? [
            { id: "fill", kind: "fill_fields" as const, label: "读取任务字段" },
            { id: "local", kind: "local_script" as const, label: "调用本地脚本（首版不支持）" },
          ]
        : [
            { id: "fill", kind: "fill_fields" as const, label: "读取任务字段与账号资料" },
            { id: "render", kind: "render_prompt" as const, label: "拼接输出完整指令" },
          ];
      const dependencies = includeUnsupportedStep
        ? [{ kind: "local_script" as const, name: "local_helper.py" }]
        : [{ kind: "builtin_executor" as const, name: "工作台内置步骤执行器" }];

      const res = await fetch("/api/skills/import", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          name: importName,
          applicableButton: importButton,
          outputType: importOutputType,
          variables: [
            { key: "city", label: "目标城市", required: true, sourceField: "city" },
            { key: "trade_role", label: "工种身份", required: false, sourceField: "trade_role" },
            { key: "custom_note", label: "本篇补充说明", required: true },
          ],
          steps,
          dependencies,
          contentBody: importContentBody,
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "导入 Skill 失败。" });
        return;
      }
      const parsed = SkillDetailResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setSelectedSkill(parsed.data.skill);
        setNextVersionBody(parsed.data.skill.versions[0]?.contentBody ?? "");
        setFeedback({
          kind: parsed.data.skill.dependencyStatus === "ready" ? "ok" : "err",
          text:
            parsed.data.skill.dependencyStatus === "ready"
              ? `已导入 Skill「${parsed.data.skill.name}」v1，依赖校验通过（ready）。`
              : `已导入 Skill「${parsed.data.skill.name}」v1，但存在缺失依赖（missing_dep），暂禁止启用到业务按钮。`,
        });
        await loadAll();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleAppendVersion = async () => {
    if (!csrfToken || !selectedSkill || !nextVersionBody.trim()) return;
    setBusyKey("append-ver");
    setFeedback(null);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(selectedSkill.id)}/versions`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({ contentBody: nextVersionBody }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "追加新版本失败。" });
        return;
      }
      const parsed = SkillDetailResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setSelectedSkill(parsed.data.skill);
        setFeedback({
          kind: "ok",
          text: `已保存 Skill「${parsed.data.skill.name}」新版本 v${parsed.data.skill.latestVersionNo}（旧任务继续保留原版本快照）。`,
        });
        await loadAll();
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleDryRun = async () => {
    if (!csrfToken || !selectedSkill || !selectedTaskId) {
      setFeedback({ kind: "err", text: "请先选择一篇样稿任务再试运行。" });
      return;
    }
    setBusyKey("dry-run");
    setFeedback(null);
    try {
      const res = await fetch(`/api/skills/${encodeURIComponent(selectedSkill.id)}/dry-run`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          taskId: selectedTaskId,
          extraVars: extraCustomNote.trim() ? { custom_note: extraCustomNote.trim() } : {},
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "试运行失败。" });
        return;
      }
      const parsed = SkillDryRunResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setDryRunResult(parsed.data);
        setFeedback({
          kind: parsed.data.ok ? "ok" : "err",
          text: parsed.data.ok
            ? `试运行成功（v${parsed.data.versionNo}），未改动正式稿。`
            : "试运行发现缺失变量或缺失依赖（未改动正式稿），请核对下方提示。",
        });
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleBindButton = async (status: "enabled" | "disabled") => {
    if (!csrfToken || !selectedSkill) return;
    setBusyKey(`bind-${status}`);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/button-bindings/${encodeURIComponent(selectedSkill.applicableButton)}/skill`,
        {
          method: "PUT",
          credentials: "same-origin",
          headers: {
            "content-type": "application/json",
            "x-csrf-token": csrfToken,
          },
          body: JSON.stringify({
            skillId: selectedSkill.id,
            status,
          }),
        },
      );
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "更新按钮绑定失败。" });
        return;
      }
      const parsed = ButtonBindingResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setFeedback({
          kind: "ok",
          text: `业务按钮「${BUTTON_LABEL[parsed.data.binding.buttonKey]}」绑定状态已更新为 ${parsed.data.binding.status}。`,
        });
        await Promise.all([loadAll(), openSkillDetail(selectedSkill.id)]);
      }
    } finally {
      setBusyKey(null);
    }
  };

  const handleFormalRun = async () => {
    if (!csrfToken || !selectedSkill || !selectedTaskId) return;
    setBusyKey("formal-run");
    setFeedback(null);
    try {
      const res = await fetch(`/api/tasks/${encodeURIComponent(selectedTaskId)}/skills/run`, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "content-type": "application/json",
          "x-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          buttonKey: selectedSkill.applicableButton,
          extraVars: extraCustomNote.trim() ? { custom_note: extraCustomNote.trim() } : {},
        }),
      });
      if (!res.ok) {
        const err = GenericApiErrorSchema.safeParse(await res.json());
        setFeedback({ kind: "err", text: err.success ? err.data.message : "正式运行失败。" });
        return;
      }
      const parsed = RunTaskSkillResponseSchema.safeParse(await res.json());
      if (parsed.success) {
        setFeedback({
          kind: "ok",
          text: `已从「${BUTTON_LABEL[parsed.data.buttonKey]}」正式运行 Skill「${parsed.data.skillName}」v${parsed.data.versionNo}，指令与版本快照已写入任务。`,
        });
      }
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section className="mt-8 space-y-5 rounded-lg border border-slate-200 bg-white p-6 shadow-xs">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <p className="text-xs font-medium tracking-wider text-slate-500 uppercase">
            Phase 2C · 导入型 Skill 与业务按钮执行器
          </p>
          <h2 className="mt-1 text-lg font-semibold text-slate-900">
            Skill 导入、依赖校验、试运行与按钮绑定
          </h2>
          <p className="mt-1 text-xs text-slate-600">
            缺依赖禁止启用；试运行绝不修改正式稿；正式运行记录版本快照，失败保留原稿完整。
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          {bindings.map((b) => (
            <span
              key={b.id}
              className={`rounded border px-2.5 py-1 ${
                b.status === "enabled"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-slate-200 bg-slate-50 text-slate-600"
              }`}
            >
              {BUTTON_LABEL[b.buttonKey]} → {b.targetTemplateName || b.mcpToolName || "未指定"}（
              {b.status}）
            </span>
          ))}
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded border px-3.5 py-2 text-xs ${
            feedback.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Skill List + Import Form */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded border border-slate-200">
            <div className="border-b border-slate-100 bg-slate-50 px-3.5 py-2 text-xs font-medium text-slate-700">
              已导入 Skill（{skills.length}）
            </div>
            {skills.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">暂无已导入 Skill，可在下方导入首个 Skill。</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {skills.map((s) => (
                  <li
                    key={s.id}
                    className={`flex items-center justify-between gap-2 px-3.5 py-2.5 text-xs ${
                      selectedSkill?.id === s.id ? "bg-slate-50" : ""
                    }`}
                  >
                    <div>
                      <p className="font-medium text-slate-900">
                        {s.name} <span className="font-mono text-slate-500">v{s.latestVersionNo}</span>
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] ${
                            s.dependencyStatus === "ready"
                              ? "bg-emerald-50 text-emerald-800"
                              : "bg-rose-50 text-rose-800"
                          }`}
                        >
                          {s.dependencyStatus === "ready" ? "依赖就绪" : "缺少依赖"}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600">
                          {BUTTON_LABEL[s.applicableButton]}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void openSkillDetail(s.id)}
                      className="rounded border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      查看 / 试运行
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2.5 rounded border border-slate-200 bg-slate-50 p-4 text-xs">
            <p className="font-semibold text-slate-900">导入新 Skill</p>
            <input
              type="text"
              value={importName}
              onChange={(e) => setImportName(e.target.value)}
              placeholder="Skill 名称"
              className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <select
                value={importButton}
                onChange={(e) => setImportButton(e.target.value as ButtonKey)}
                className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                <option value="prepare_doubao">绑定：准备豆包指令</option>
                <option value="prepare_images">绑定：准备配图</option>
              </select>
              <select
                value={importOutputType}
                onChange={(e) => setImportOutputType(e.target.value as SkillOutputType)}
                className="rounded border border-slate-300 bg-white px-2 py-1.5 text-xs"
              >
                <option value="doubao_prompt">输出：豆包指令</option>
                <option value="image_prompt_plan">输出：配图计划</option>
              </select>
            </div>
            <textarea
              rows={5}
              value={importContentBody}
              onChange={(e) => setImportContentBody(e.target.value)}
              className="w-full rounded border border-slate-300 bg-white p-2 font-mono text-xs"
            />
            <label className="flex cursor-pointer items-center gap-2 text-slate-700">
              <input
                type="checkbox"
                checked={includeUnsupportedStep}
                onChange={(e) => setIncludeUnsupportedStep(e.target.checked)}
              />
              <span>模拟含本地脚本步骤（验证缺依赖禁止启用）</span>
            </label>
            <button
              type="button"
              disabled={busyKey === "import"}
              onClick={() => void handleImportSkill()}
              className="w-full rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {busyKey === "import" ? "导入校验中..." : "导入 Skill 并校验依赖"}
            </button>
          </div>
        </div>

        {/* Right: Selected Skill Detail, Dry-Run, Version Upgrade & Button Binding */}
        <div className="space-y-4 lg:col-span-7">
          {!selectedSkill ? (
            <div className="rounded border border-dashed border-slate-300 p-8 text-center text-xs text-slate-500">
              请在左侧选择或导入一个 Skill 进行依赖检查、试运行与按钮绑定。
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded border border-slate-200 p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      {selectedSkill.name}（v{selectedSkill.latestVersionNo}）
                    </h3>
                    <p className="mt-0.5 text-slate-500">
                      适用按钮：{BUTTON_LABEL[selectedSkill.applicableButton]} · 绑定状态：
                      {selectedSkill.boundButtonStatus ?? "未绑定"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleBindButton("enabled")}
                      className="rounded bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
                    >
                      绑定并启用
                    </button>
                    <button
                      type="button"
                      disabled={busyKey !== null}
                      onClick={() => void handleBindButton("disabled")}
                      className="rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      停用绑定
                    </button>
                  </div>
                </div>

                {selectedSkill.missingDependencies.length > 0 && (
                  <div className="mt-3 rounded border border-rose-200 bg-rose-50 p-2.5 text-rose-900">
                    <p className="font-semibold">缺失依赖（禁止启用）：</p>
                    <ul className="mt-1 list-disc pl-4">
                      {selectedSkill.missingDependencies.map((d, idx) => (
                        <li key={idx}>{d.message}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>

              {/* Dry-run & Formal Button Run */}
              <div className="space-y-2.5 rounded border border-slate-200 bg-slate-50 p-4 text-xs">
                <p className="font-semibold text-slate-900">选任务试运行预览 / 正式按钮执行</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <select
                    value={selectedTaskId}
                    onChange={(e) => setSelectedTaskId(e.target.value)}
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="">选择样稿任务</option>
                    {tasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.account.nickname} · {t.topicAngle || t.draftTitle || t.id.slice(0, 8)}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={extraCustomNote}
                    onChange={(e) => setExtraCustomNote(e.target.value)}
                    placeholder="必填变量 custom_note（留空可测试缺参提示）"
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyKey === "dry-run" || !selectedTaskId}
                    onClick={() => void handleDryRun()}
                    className="rounded border border-slate-900 bg-white px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
                  >
                    {busyKey === "dry-run" ? "试运行中..." : "试运行预览（不改正式稿）"}
                  </button>
                  <button
                    type="button"
                    disabled={busyKey === "formal-run" || !selectedTaskId}
                    onClick={() => void handleFormalRun()}
                    className="rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
                  >
                    {busyKey === "formal-run"
                      ? "执行中..."
                      : `从「${BUTTON_LABEL[selectedSkill.applicableButton]}」正式运行`}
                  </button>
                </div>

                {dryRunResult && (
                  <div className="mt-2 space-y-2 rounded border border-slate-200 bg-white p-3">
                    {dryRunResult.missingRequiredVariables.length > 0 && (
                      <p className="text-rose-700">
                        缺少必填变量：
                        {dryRunResult.missingRequiredVariables.map((m) => m.label).join("、")}
                      </p>
                    )}
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 font-mono text-[11px] text-slate-800">
                      {dryRunResult.renderedOutput}
                    </pre>
                  </div>
                )}
              </div>

              {/* Append Immutable New Version */}
              <div className="space-y-2 rounded border border-slate-200 p-4 text-xs">
                <p className="font-semibold text-slate-900">
                  追加新版本（v{selectedSkill.latestVersionNo + 1}，旧任务保持原版本快照）
                </p>
                <textarea
                  rows={4}
                  value={nextVersionBody}
                  onChange={(e) => setNextVersionBody(e.target.value)}
                  className="w-full rounded border border-slate-300 p-2 font-mono text-xs"
                />
                <button
                  type="button"
                  disabled={busyKey === "append-ver" || !nextVersionBody.trim()}
                  onClick={() => void handleAppendVersion()}
                  className="rounded bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
                >
                  {busyKey === "append-ver" ? "保存中..." : `发布 v${selectedSkill.latestVersionNo + 1}`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
