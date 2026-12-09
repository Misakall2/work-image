import type {
  SkillDependencyDef,
  SkillMissingDependency,
  SkillStepDef,
  SkillStepTraceItem,
  SkillValidationReport,
  SkillVariableDef,
} from "./contracts/skills.js";

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export function extractTemplatePlaceholders(contentBody: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of contentBody.matchAll(PLACEHOLDER_RE)) {
    const key = match[1]?.trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      found.push(key);
    }
  }
  return found;
}

/**
 * Validate Skill steps and dependencies against V1 workbench capabilities and active tool connections
 * (PRD §4 & §7.3: unsupported local_script / external_model or missing tool connections MUST mark `missing_dep`).
 */
export function validateSkillDependencies(params: {
  contentBody: string;
  variables: SkillVariableDef[];
  steps: SkillStepDef[];
  dependencies: SkillDependencyDef[];
  availableToolKinds: string[];
}): SkillValidationReport {
  const missingDependencies: SkillMissingDependency[] = [];
  const availableSet = new Set(params.availableToolKinds);

  for (const step of params.steps) {
    if (step.kind === "local_script" || step.kind === "external_model") {
      missingDependencies.push({
        code: "UNSUPPORTED_STEP",
        name: step.label,
        message: `步骤「${step.label}」依赖 ${step.kind}，工作台首版不支持本地脚本或未登记外部模型步骤`,
      });
    } else if (
      step.kind === "invoke_tool" &&
      step.requiredToolKind &&
      !availableSet.has(step.requiredToolKind)
    ) {
      missingDependencies.push({
        code: "MISSING_TOOL_CONNECTION",
        name: step.requiredToolKind,
        message: `步骤「${step.label}」需要已启用的 ${step.requiredToolKind} 工具连接`,
      });
    }
  }

  for (const dep of params.dependencies) {
    if (dep.kind === "local_script" || dep.kind === "external_model") {
      missingDependencies.push({
        code: "UNSUPPORTED_DEPENDENCY",
        name: dep.name,
        message: `依赖「${dep.name}」（${dep.kind}）暂未受当前工作台执行器支持`,
      });
    } else if (
      dep.kind === "tool_connection" &&
      dep.requiredToolKind &&
      !availableSet.has(dep.requiredToolKind)
    ) {
      missingDependencies.push({
        code: "MISSING_TOOL_CONNECTION",
        name: dep.name,
        message: `缺少已启用的工具连接「${dep.name}」（${dep.requiredToolKind}）`,
      });
    }
  }

  const detectedPlaceholders = extractTemplatePlaceholders(params.contentBody);
  const declaredKeys = new Set(params.variables.map((v) => v.key));
  const undeclaredPlaceholders = detectedPlaceholders.filter((p) => !declaredKeys.has(p));

  return {
    dependencyStatus: missingDependencies.length === 0 ? "ready" : "missing_dep",
    missingDependencies,
    detectedPlaceholders,
    undeclaredPlaceholders,
  };
}

export interface ExecuteSkillResult {
  ok: boolean;
  dependencyStatus: "ready" | "missing_dep";
  missingDependencies: SkillMissingDependency[];
  missingRequiredVariables: Array<{ key: string; label: string }>;
  unresolvedPlaceholders: string[];
  resolvedVariables: Record<string, string>;
  renderedOutput: string;
  stepTrace: SkillStepTraceItem[];
}

/**
 * Pure deterministic Skill step executor:
 * - Resolves variables with priority `extraVars > fieldMapping / sourceField in taskContext > defaultValue`.
 * - Flags missing required variables cleanly without throwing.
 * - Executes supported steps (`fill_fields`, `render_prompt`, `invoke_tool`) and traces outcomes.
 */
export function executeSkillTemplate(params: {
  contentBody: string;
  variables: SkillVariableDef[];
  steps: SkillStepDef[];
  dependencies: SkillDependencyDef[];
  availableToolKinds: string[];
  taskContext: Record<string, string>;
  fieldMapping?: Record<string, string>;
  extraVars?: Record<string, string>;
}): ExecuteSkillResult {
  const validation = validateSkillDependencies({
    contentBody: params.contentBody,
    variables: params.variables,
    steps: params.steps,
    dependencies: params.dependencies,
    availableToolKinds: params.availableToolKinds,
  });

  const fieldMapping = params.fieldMapping ?? {};
  const extraVars = params.extraVars ?? {};

  // Start with all built-in task context keys so undeclared standard task vars also work seamlessly
  const resolvedVariables: Record<string, string> = { ...params.taskContext };
  const missingRequiredVariables: Array<{ key: string; label: string }> = [];

  for (const def of params.variables) {
    const mappedField = fieldMapping[def.key] ?? def.sourceField ?? def.key;
    const fromExtra = extraVars[def.key];
    const fromContext = params.taskContext[mappedField];

    const resolved =
      fromExtra !== undefined && fromExtra.trim().length > 0
        ? fromExtra.trim()
        : fromContext !== undefined && fromContext.trim().length > 0
          ? fromContext.trim()
          : def.defaultValue !== undefined && def.defaultValue.trim().length > 0
            ? def.defaultValue.trim()
            : "";

    if (resolved) {
      resolvedVariables[def.key] = resolved;
    } else if (def.required) {
      missingRequiredVariables.push({ key: def.key, label: def.label });
      delete resolvedVariables[def.key];
    } else {
      resolvedVariables[def.key] = "";
    }
  }

  for (const [k, v] of Object.entries(extraVars)) {
    if (v.trim().length > 0) {
      resolvedVariables[k] = v.trim();
    }
  }

  const unresolvedSet = new Set<string>();
  const renderedOutput = params.contentBody.replace(PLACEHOLDER_RE, (fullMatch, rawKey: string) => {
    if (Object.prototype.hasOwnProperty.call(resolvedVariables, rawKey)) {
      return resolvedVariables[rawKey] ?? "";
    }
    unresolvedSet.add(rawKey);
    return fullMatch;
  });

  const stepTrace: SkillStepTraceItem[] = params.steps.map((step) => {
    if (step.kind === "local_script" || step.kind === "external_model") {
      return {
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: "blocked",
        detail: `缺少执行器依赖 (${step.kind})`,
      };
    }
    if (step.kind === "invoke_tool") {
      const hasTool =
        !step.requiredToolKind || params.availableToolKinds.includes(step.requiredToolKind);
      return {
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: hasTool ? "ok" : "blocked",
        detail: hasTool
          ? `工具连接就绪 (${step.requiredToolKind ?? "builtin"})`
          : `缺少已启用工具连接 (${step.requiredToolKind})`,
      };
    }
    if (step.kind === "fill_fields") {
      return {
        stepId: step.id,
        kind: step.kind,
        label: step.label,
        status: missingRequiredVariables.length === 0 ? "ok" : "blocked",
        detail:
          missingRequiredVariables.length === 0
            ? `已填充 ${Object.keys(resolvedVariables).length} 项字段变量`
            : `缺少必填变量：${missingRequiredVariables.map((m) => m.label).join("、")}`,
      };
    }
    return {
      stepId: step.id,
      kind: step.kind,
      label: step.label,
      status: validation.dependencyStatus === "ready" ? "ok" : "blocked",
      detail: `已拼接指令（${renderedOutput.length} 字）`,
    };
  });

  const ok =
    validation.dependencyStatus === "ready" && missingRequiredVariables.length === 0;

  return {
    ok,
    dependencyStatus: validation.dependencyStatus,
    missingDependencies: validation.missingDependencies,
    missingRequiredVariables,
    unresolvedPlaceholders: Array.from(unresolvedSet),
    resolvedVariables,
    renderedOutput,
    stepTrace,
  };
}
