# P2C-02 执行报告：Skill 导入、依赖校验、试运行、业务按钮绑定与版本快照执行器

> 任务编号：`P2C-02`（Phase 2C 第二个全栈任务包）
> 关联 Issue：`#55`
> 任务分支：`feature/skills-executor-028`
> 基线提交：`develop @ 9141c49`（`P2C-01` 已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与核心业务口径落实

对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md)（V1.2 第 3.5 / 4 / 7.1 节 PRD-12）与 [详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.3 节，本任务包基于已冻结的 `templates(kind='skill')`、`template_versions` 与 `button_bindings` 表，交付导入型 Skill 全栈闭环：

1. **Skill 依赖校验与步骤执行纯函数引擎**（[packages/shared/src/skills.ts](../../packages/shared/src/skills.ts)、[skills.test.ts](../../packages/shared/src/skills.test.ts)、[contracts/skills.ts](../../packages/shared/src/contracts/skills.ts)）：
   - `validateSkillDependencies`：对照首版支持的步骤（`fill_fields`、`render_prompt`、`invoke_tool`）与当前活跃 `tool_connections`，遇到 `local_script` / `external_model` 或缺失工具连接时，准确输出 `dependencyStatus = "missing_dep"` 及逐项 `missingDependencies` 明细；
   - `executeSkillTemplate`：按 `extraVars > fieldMapping / sourceField > defaultValue` 确定性解析变量，缺少必填变量时输出 `missingRequiredVariables` 与步骤追踪 `stepTrace` 而不抛异常破坏状态。
2. **Skill 管理、试运行与业务按钮执行 API**（[apps/api/src/skills/service.ts](../../apps/api/src/skills/service.ts)、[routes.ts](../../apps/api/src/skills/routes.ts)）：
   - `POST /api/skills/import`、`GET /api/skills`、`GET /api/skills/:skillId`、`POST /api/skills/:skillId/versions`：导入与不可变版本追加；当追加的新版本降级为 `missing_dep` 时，自动停用已绑定的业务按钮；
   - `POST /api/skills/:skillId/dry-run`：读取真实任务与账号资料快照试运行生成预览，**绝不修改 `task_copy_drafts` 或 `tasks`**；
   - `GET /api/button-bindings`、`PUT /api/button-bindings/:buttonKey/skill`：将 Skill 绑定至 `prepare_doubao` / `prepare_images` / `check_copy`；若实时依赖为 `missing_dep`，**严禁启用并返回 `400` 列出全部缺失依赖**；
   - `POST /api/tasks/:taskId/skills/run`：从业务按钮正式运行 Skill，写入指令预览、`batch_token` 与 `template_version_id` 快照；**旧任务永久保留旧版本与原指令，新任务使用新版本；执行失败或缺少必填变量时绝不清空任务已有正文、图片或检查结果**。
3. **模板与工具页前端升级**（[apps/web/src/components/SkillsWorkbenchSection.tsx](../../apps/web/src/components/SkillsWorkbenchSection.tsx)、[TemplatesWorkbench.tsx](../../apps/web/src/components/TemplatesWorkbench.tsx)）：
   - 在 `/templates` 页面新增「Skill 导入、依赖校验、试运行与按钮绑定」完整工作区，支持导入（含模拟缺依赖测试）、查看依赖状态、选任务试运行预览、启用/停用按钮绑定、从按钮正式运行与发布不可变新版本。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#55` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/skills.ts](../../packages/shared/src/skills.ts)、[skills.test.ts](../../packages/shared/src/skills.test.ts)、[contracts/skills.ts](../../packages/shared/src/contracts/skills.ts)、[index.ts](../../packages/shared/src/index.ts)、[contracts/index.ts](../../packages/shared/src/contracts/index.ts) | 新增 Skill 依赖校验、步骤执行纯函数引擎、2 项单元测试与全套 Zod 契约 | 允许范围内 |
| [apps/api/src/skills/service.ts](../../apps/api/src/skills/service.ts)、[routes.ts](../../apps/api/src/skills/routes.ts)、[skills.integration.ts](../../apps/api/src/skills/skills.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts) | 实现 8 个 Skill 与业务按钮绑定 API 及 7 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/web/src/components/SkillsWorkbenchSection.tsx](../../apps/web/src/components/SkillsWorkbenchSection.tsx)、[TemplatesWorkbench.tsx](../../apps/web/src/components/TemplatesWorkbench.tsx) | 在 `/templates` 页面集成导入型 Skill 校验、试运行、版本升级与按钮绑定工作区 | 允许范围内 |
| [apps/api/package.json](../../apps/api/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `skills:test` 脚本并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/reports/P2C-02-report.md](./P2C-02-report.md) | 归档 `P2C-02` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 32 passed (32)`，`Tests 94 passed (94)`**（含 `skills.test.ts` 2/2）
- `pnpm build`（5/5 workspace，含 Next.js 15 `/templates` 生产构建）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (103 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 集成测试与回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm skills:test && pnpm topic-batch:test && pnpm templates-doubao:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/7]: /api/skills* & /api/button-bindings* enforce 401 & 403 CSRF.
PASS [2/7]: Skill with unsupported local_script marked missing_dep and blocked from enabling on prepare_doubao (400).
PASS [3/7]: Dry-run validated missing required var & rendered preview without mutating task draft.
PASS [4/7]: Executing Skill via prepare_doubao button saved v1 prompt snapshot & preserved existing copy.
PASS [5/7]: Skill v2 upgrade preserved task1's v1 prompt snapshot while task2 executed with v2.
PASS [6/7]: Missing required var failed cleanly without wiping draft, and broken v3 auto-disabled button binding.
PASS [7/7]: Cross-user isolation enforced (404) on Skills, dry-run & button bindings.
ALL 7 PG 16 SKILL IMPORT, VALIDATION, DRY-RUN & BUTTON BINDING CHECKS PASSED.

ALL 7 PG 16 TOPIC-GROUP BATCH & DOUBAO HANDOFF CHECKS PASSED.
ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库迁移**：无新增 SQL 迁移（复用已冻结 `templates`、`template_versions`、`template_account_bindings`、`button_bindings`、`tool_connections` 与 `task_copy_drafts`），未触碰任何历史迁移文件。
- **外部配置与安全边界**：本任务包仅执行受控本地字段填充与指令模板渲染，不发起未授权远程网络调用（远程 MCP 安全网关留待 `P2C-03`）。

---

## 5. 未解决问题、后续衔接与回退位置

- **后续任务衔接**：下一步推进 Phase 2C 收官任务包 **`P2C-03`（MCP 安全网关：Host Allowlist、SSRF 防护、契约哈希变化自动暂停、输出 Schema 校验、脱敏调用日志与 Worker 侧执行）**。
- **回退提交位置**：`develop @ 9141c49`。
