import { describe, expect, it } from "vitest";
import { executeSkillTemplate, validateSkillDependencies } from "./skills.js";

describe("Skill dependency validator and step executor (P2C-02)", () => {
  it("flags unsupported local_script / external_model steps and missing tool connections as missing_dep", () => {
    const report = validateSkillDependencies({
      contentBody: "用{{city}}口吻写{{topic_angle}}",
      variables: [
        { key: "city", label: "城市", required: true },
        { key: "topic_angle", label: "选题角度", required: true },
      ],
      steps: [
        { id: "s1", kind: "fill_fields", label: "填充字段" },
        { id: "s2", kind: "local_script", label: "运行本地Python脚本" },
        { id: "s3", kind: "invoke_tool", label: "调用远程MCP", requiredToolKind: "remote_mcp" },
      ],
      dependencies: [
        { kind: "tool_connection", name: "远程合规审稿MCP", requiredToolKind: "remote_mcp" },
      ],
      availableToolKinds: ["image_relay"],
    });

    expect(report.dependencyStatus).toBe("missing_dep");
    expect(report.missingDependencies.length).toBeGreaterThanOrEqual(3);
    expect(report.missingDependencies.some((d) => d.code === "UNSUPPORTED_STEP")).toBe(true);
    expect(report.missingDependencies.some((d) => d.code === "MISSING_TOOL_CONNECTION")).toBe(true);
  });

  it("executes ready writing Skill with fieldMapping, defaults, and reports missing required vars cleanly", () => {
    const variables = [
      { key: "target_city", label: "目标城市", required: true, sourceField: "city" },
      { key: "offer_note", label: "本篇报价口径", required: true },
      { key: "closing_cta", label: "结尾引导", required: false, defaultValue: "私信发户型图免费算" },
    ];
    const steps = [
      { id: "fill", kind: "fill_fields" as const, label: "读取任务字段" },
      { id: "render", kind: "render_prompt" as const, label: "拼接豆包指令" },
    ];
    const dependencies = [{ kind: "builtin_executor" as const, name: "内置执行器" }];

    // Missing required offer_note -> ok=false with explicit missingRequiredVariables
    const missingRes = executeSkillTemplate({
      contentBody: "地区：{{target_city}}；报价：{{offer_note}}；结尾：{{closing_cta}}",
      variables,
      steps,
      dependencies,
      availableToolKinds: [],
      taskContext: { city: "贵阳" },
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.missingRequiredVariables).toEqual([
      { key: "offer_note", label: "本篇报价口径" },
    ]);
    expect(missingRes.stepTrace[0]?.status).toBe("blocked");

    // Supply offer_note via extraVars -> ok=true and renders cleanly
    const okRes = executeSkillTemplate({
      contentBody: "地区：{{target_city}}；报价：{{offer_note}}；结尾：{{closing_cta}}",
      variables,
      steps,
      dependencies,
      availableToolKinds: [],
      taskContext: { city: "贵阳" },
      extraVars: { offer_note: "全包880元/平起" },
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.renderedOutput).toBe("地区：贵阳；报价：全包880元/平起；结尾：私信发户型图免费算");
    expect(okRes.unresolvedPlaceholders).toEqual([]);
    expect(okRes.stepTrace.every((s) => s.status === "ok")).toBe(true);
  });
});
