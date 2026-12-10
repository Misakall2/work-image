# 任务执行报告 · P1B-04（Issue #17）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1B-04]` 写作模板不可变版本管理与豆包单篇/批量指令生成和回填（GitHub Issue `#17`，<https://github.com/Misakall2/work-image/issues/17>） |
| **任务分支** | `feature/templates-doubao-009`（基于合并 PR `#16` 后的 `develop @ 22462f0` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-11-28 |
| **基线回退 SHA** | `develop @ 22462f0` |
| **当前状态** | 已完成本地全量静态检查、构建与 6 套 PG 16 实库集成测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

完成 Phase 1B 最后一项任务包（`P1B-04`）：实现写作模板不可变版本管理（`templates` + `template_versions` + `template_account_bindings`）及豆包单篇/批量指令生成、解析预览与回填闭环（`task_copy_drafts` + `task_copy_versions`），支持账号适用范围隔离、刷新恢复渲染指令、乱序/缺篇/歧义段落的人工配对预览以及带 409 乐观锁保护的 `doubao_import` 不可变版本快照。

| 验收项（来自 Issue #17 / PRD §3.4, §3.5, §4, §5.1, §5.3, §7.1） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享模板与豆包单篇/批量交接 Zod 契约及单测 | 通过 | [templates.ts](../../packages/shared/src/contracts/templates.ts)、[doubao.ts](../../packages/shared/src/contracts/doubao.ts)、[templates-doubao.test.ts](../../packages/shared/src/contracts/templates-doubao.test.ts)（2 条单测全过） |
| 占位符渲染器与批量 `[TASK_TOKEN]` 乱序/无标识解析器单测 | 通过 | [parser.ts](../../apps/api/src/doubao/parser.ts)、[parser.test.ts](../../apps/api/src/doubao/parser.test.ts)（2 条单测全过） |
| 不可变模板 `v1`/`v2`、非通用模板账号绑定校验与旧任务历史指令保留 | 通过 | `PASS [2/7]`（[templates-doubao.integration.ts](../../apps/api/src/doubao/templates-doubao.integration.ts)） |
| 单篇豆包回填生成 `doubao_import` 不可变快照并保留原渲染指令与 `templateVersionId` | 通过 | `PASS [3/7]` |
| 单篇回填过期 `expectedRevision` 触发 `409 DRAFT_REVISION_CONFLICT` 并落库 `conflict_backup` | 通过 | `PASS [4/7]` |
| 批量指令生成独立 `TASK_TOKEN`、乱序匹配、缺篇保留 `missingTasks`、无标识/未知标识归入 `ambiguousBlocks` 且确认提交不破坏未回填任务原稿 | 通过 | `PASS [5/7]`、`PASS [6/7]` |
| 401/403 鉴权与跨用户模板/账号绑定/豆包指令 404 隔离 | 通过 | `PASS [1/7]`、`PASS [7/7]` |
| 电脑端 `/templates` 模板版本管理页与 `/tasks` 内置豆包指令生成/复制/回填界面 | 通过 | [page.tsx](../../apps/web/src/app/templates/page.tsx)、[TemplatesWorkbench.tsx](../../apps/web/src/components/TemplatesWorkbench.tsx)、[TasksWorkbench.tsx](../../apps/web/src/components/TasksWorkbench.tsx) |
| OpenAPI 3.1 收录全部模板与豆包交接路径 | 通过 | [openapi-check.ts](../../apps/api/src/openapi-check.ts)（实测 25 条路径与 12 个组件 Schema 通过） |

---

## 2. 变更文件清单（全部在 Issue #17 允许范围内）

- `packages/shared/src/contracts/templates.ts`、`doubao.ts`、`index.ts`、`templates-doubao.test.ts`：模板版本、PRD 5.1 默认模板常量、单篇/批量豆包交接契约与单测
- `apps/api/src/templates/service.ts`、`routes.ts`：模板 CRUD、账号绑定管理与不可变版本追加服务及 5 条 OpenAPI 路由
- `apps/api/src/doubao/parser.ts`、`parser.test.ts`、`service.ts`、`routes.ts`、`templates-doubao.integration.ts`：模板占位符渲染、批量豆包乱序/缺篇/歧义解析、5 条豆包交接路由与 7 项 PG 16 实库集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`package.json`：挂载模板与豆包路由、`openapi-check` 校验与 `templates-doubao:test` 脚本
- `apps/web/next.config.ts`、`src/app/templates/page.tsx`、`src/components/TemplatesWorkbench.tsx`、`src/components/TasksWorkbench.tsx`、`src/app/page.tsx`、`src/app/accounts/page.tsx`、`src/app/reference-posts/page.tsx`、`src/app/tasks/page.tsx`：同源 `/api/templates*` 转发、模板版本管理页、任务页豆包指令生成/复制/回填与全站导航
- `package.json`、`.github/workflows/ci.yml`：根脚本与 CI 接入 `pnpm templates-doubao:test`
- `docs/reports/P1B-04-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 13 passed (13), Tests 40 passed (40)
$ pnpm build -> 5/5 workspace projects Done (Next.js /templates, /tasks, /reference-posts, /accounts, /login compiled cleanly)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (25 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && docker compose down -v
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.
ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.
ALL 7 PG 16 TASKS & DRAFTS INTEGRATION CHECKS PASSED.
PASS [1/7]: /api/templates enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/7]: Immutable template v1/v2, account binding enforcement, and historical prompt preservation verified.
PASS [3/7]: Single Doubao copy import persisted draft rev 2 and immutable doubao_import snapshot.
PASS [4/7]: Stale Doubao import returned 409 DRAFT_REVISION_CONFLICT with conflict_backup.
PASS [5/7]: Batch Doubao instruction prepared with unique TASK_TOKEN per task.
PASS [6/7]: Batch parse (out-of-order, missing task, ambiguous blocks) & partial confirmed commit preserved missing task copy.
PASS [7/7]: Cross-user isolation verified across templates and Doubao prepare endpoints.
ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移，严格复用 `P1A-04` 已冻结的 `templates`、`template_versions`、`template_account_bindings`、`task_copy_drafts`、`task_copy_versions` 表与全部跨用户复合外键。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 服务容器阶段追加自动执行 `pnpm templates-doubao:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **范围边界**：Phase 1B（`P1B-01` ~ `P1B-04`）已全部交付完毕；下一阶段将进入 Phase 1C：`P1C-01`（内置文案检查、风险词规则版本、5% 并集查重与 `content_hash` 失效）及 `P1C-02`（报价项目与报价版本联动）。Phase 0 外部依赖边界遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)。
- **回退位置**：基线提交为 `develop @ 22462f0`；如需整体撤销，可基于 `develop @ 22462f0` 恢复或对合并提交执行 `git revert`。
