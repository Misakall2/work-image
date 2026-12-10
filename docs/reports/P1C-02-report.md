# 任务执行报告 · P1C-02（Issue #21）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1C-02]` 报价项目明细、空金额预设导入与 `quote_version` 失效联动（GitHub Issue `#21`，<https://github.com/Misakall2/work-image/issues/21>） |
| **任务分支** | `feature/quotes-versioning-011`（基于合并 PR `#20` 后的 `develop @ 54c2815` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-01 |
| **基线回退 SHA** | `develop @ 54c2815` |
| **当前状态** | 已完成本地全量静态检查、构建与 8 套 PG 16 实库集成测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1C 第二项核心能力（`P1C-02`：`task_quote_items` + `tasks.quote_version` + `task_copy_drafts.quote_verified_version` + 涉价图精准失效联动）：新任务从账号预设导入报价项目时强制以空金额（`NULL`）起步，绝不沿用前篇价格；任意报价增删改在同一事务行锁内递增 `tasks.quote_version` 并同步维护 `has_price`，令旧正文核价确认与涉价图（`bound_quote_version IS NOT NULL`）自动进入待复核状态，同时保持未涉价的空间底图（`bound_quote_version IS NULL`）持续有效。

| 验收项（来自 Issue #21 / PRD §3.2 & §7.1 / 技术架构 §2.4 & §3.2C） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享报价金额校验与状态契约及单测 | 通过 | [quotes.ts](../../packages/shared/src/contracts/quotes.ts)、[quotes.test.ts](../../packages/shared/src/contracts/quotes.test.ts)（2 条单测全过） |
| 前篇有价时，新任务导入相同账号预设仍强制 `amount = null`、`hasPrice = false` | 通过 | `PASS [2/6]`（[quotes.integration.ts](../../apps/api/src/quotes/quotes.integration.ts)） |
| 未填金额阻断核价确认（400）、过期 `expectedQuoteVersion` 冲突拦截（409）与核价通过后 `isCopyQuoteStale = false` | 通过 | `PASS [3/6]` |
| 改价/改单位同事务递增 `quote_version`、令正文与涉价图（`bound_quote_version < newVersion`）置 `needs_recheck = true`，且空间底图保持 `needs_recheck = false` | 通过 | `PASS [4/6]` |
| 删除全部报价项自动重置 `hasPrice = false` 与 `isCopyQuoteStale = false` | 通过 | `PASS [5/6]` |
| 401/403 鉴权与跨用户读写报价返回 `404 NOT_FOUND` | 通过 | `PASS [1/6]`、`PASS [6/6]` |
| 电脑端 `/tasks` 内置报价明细、空金额预设导入、改价与涉价图失效提示面板 | 通过 | [TasksWorkbench.tsx](../../apps/web/src/components/TasksWorkbench.tsx) |
| OpenAPI 3.1 收录全部 5 条报价路径 | 通过 | [openapi-check.ts](../../apps/api/src/openapi-check.ts)（实测 36 条路径与 12 个组件 Schema 通过） |

---

## 2. 变更文件清单（全部在 Issue #21 允许范围内）

- `packages/shared/src/contracts/quotes.ts`、`index.ts`、`quotes.test.ts`：报价金额小数校验、任务报价状态、涉价图失效摘要与单测
- `apps/api/src/quotes/service.ts`、`routes.ts`、`quotes.integration.ts`：报价明细 CRUD、空金额预设导入、`quote_version` 原子递增与涉价图精准失效服务、6 条 OpenAPI 路由及 6 项 PG 16 实库集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`package.json`：挂载报价路由、`openapi-check` 校验与 `quotes:test` 脚本
- `apps/web/src/components/TasksWorkbench.tsx`：在任务编辑页集成报价明细、预设一键导入（空金额）、金额行内修改、正文核价确认与涉价图过期提醒
- `package.json`、`.github/workflows/ci.yml`：根脚本与 CI 接入 `pnpm quotes:test`
- `docs/reports/P1C-02-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 16 passed (16), Tests 47 passed (47)
$ pnpm build -> 5/5 workspace projects Done (Next.js compiled cleanly)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (36 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test && docker compose down -v
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.
ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.
ALL 7 PG 16 TASKS & DRAFTS INTEGRATION CHECKS PASSED.
ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.
ALL 7 PG 16 COPY CHECKS & RISK-WORD RULES INTEGRATION CHECKS PASSED.
PASS [1/6]: /api/tasks/:taskId/quotes enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/6]: New task preset import starts with NULL amounts regardless of prior task prices.
PASS [3/6]: Unfilled-amount guard, 409 version guard, and copy quote verification passed.
PASS [4/6]: Price/unit edit incremented quote_version 4 -> 5, invalidated copy & quote-bound image, and kept spatial base image valid.
PASS [5/6]: Deleting quote items decrements list cleanly, resets hasPrice=false, and bumps quoteVersion.
PASS [6/6]: Cross-user isolation verified (404 on foreign task quote read/write).
ALL 6 PG 16 QUOTES & VERSION INVALIDATION INTEGRATION CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移，严格复用 `P1A-04` 已冻结的 `task_quote_items`、`tasks.quote_version`、`tasks.has_price`、`task_copy_drafts.quote_verified_version`、`media_assets.bound_quote_version` 与 `task_image_slots.needs_recheck`。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 服务容器阶段追加自动执行 `pnpm quotes:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **范围边界**：生图中转适配器、异步队列与清单图片渲染按计划留待 `P1C-03` ~ `P1C-05`，审核定稿与跨日核价留待 `P1D-01` / `P1D-02`；Phase 0 外部依赖降级边界遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)。
- **回退位置**：基线提交为 `develop @ 54c2815`；如需整体撤销，可基于 `develop @ 54c2815` 恢复或对合并提交执行 `git revert`。
