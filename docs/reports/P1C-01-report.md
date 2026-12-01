# 任务执行报告 · P1C-01（Issue #19）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1C-01]` 内置文案检查（字数、待填/必留、个人风险词版本、5% 并集查重）与 `content_hash` 自动失效（GitHub Issue `#19`，<https://github.com/Misakall2/work-image/issues/19>） |
| **任务分支** | `feature/copy-check-010`（基于合并 PR `#18` 后的 `develop @ 512b7ec` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-01 |
| **基线回退 SHA** | `develop @ 512b7ec` |
| **当前状态** | 已完成本地全量静态检查、构建与 7 套 PG 16 实库集成测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1C 首项核心能力（`P1C-01`：`risk_word_rule_versions` + `check_runs`）：运营者可维护个人风险词规则版本（按 PRD §5.3 从空表起步、支持 `must_fix` 与 `context_warn`），在任务页运行内置文案检查（900 字可见字符计数、`【待填】` 占位符阻断、必留项核对、风险词定位整句、排除本任务历史版本的 12 字连续片段 5% 区间并集查重）及记录遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md) 的零客手动复查结果；全部检查强绑定草稿 `content_hash`，改动一个标点即自动标记旧检查 `isStale = true`。

| 验收项（来自 Issue #19 / PRD §5.2 & §5.3 / 技术架构 §2.4 & §2.6） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享风险词规则与文案检查 Zod 契约及单测 | 通过 | [checks.ts](../../packages/shared/src/contracts/checks.ts)、[checks.test.ts](../../packages/shared/src/contracts/checks.test.ts)（2 条单测全过） |
| 纯函数检查引擎（可见字数、待填、风险词整句定位、跨源重叠区间精确并集 5% 查重）单测 | 通过 | [engine.ts](../../apps/api/src/checks/engine.ts)、[engine.test.ts](../../apps/api/src/checks/engine.test.ts)（3 条单测全过） |
| 个人风险词表从空表起步与生效版本切换 `v1 -> v2`（单 `is_active=true`） | 通过 | `PASS [2/7]`（[checks.integration.ts](../../apps/api/src/checks/checks.integration.ts)） |
| `【待填】` 与 `must_fix` 阻断检查（`blocked`）且拒绝人工覆盖（400） | 通过 | `PASS [3/7]` |
| 排除当前任务历史版本的 5% 并集查重仅提醒（`warn`）且允许人工核对理由覆盖 | 通过 | `PASS [4/7]` |
| 零客手动复查记录（`lingke_manual`）绑定 `content_hash`，正文改一个标点即全量 `isStale=true` | 通过 | `PASS [5/7]`、`PASS [6/7]` |
| 401/403 鉴权与跨用户检查/覆盖 404 隔离 | 通过 | `PASS [1/7]`、`PASS [7/7]` |
| 电脑端 `/rules` 风险词版本管理页与 `/tasks` 内置文案检查面板 | 通过 | [page.tsx](../../apps/web/src/app/rules/page.tsx)、[RiskWordRulesWorkbench.tsx](../../apps/web/src/components/RiskWordRulesWorkbench.tsx)、[TasksWorkbench.tsx](../../apps/web/src/components/TasksWorkbench.tsx) |
| OpenAPI 3.1 收录全部 6 条规则与检查路径 | 通过 | [openapi-check.ts](../../apps/api/src/openapi-check.ts)（实测 31 条路径与 12 个组件 Schema 通过） |

---

## 2. 变更文件清单（全部在 Issue #19 允许范围内）

- `packages/shared/src/contracts/checks.ts`、`index.ts`、`checks.test.ts`：个人风险词版本、内置检查、零客手动复查与人工覆盖 Zod 契约及单测
- `apps/api/src/checks/engine.ts`、`engine.test.ts`、`service.ts`、`routes.ts`、`checks.integration.ts`：内置文案检查引擎、服务层、6 条 OpenAPI 路由与 7 项 PG 16 实库集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`package.json`：挂载检查路由、`openapi-check` 路径校验与 `checks:test` 脚本
- `apps/web/next.config.ts`、`src/app/rules/page.tsx`、`src/components/RiskWordRulesWorkbench.tsx`、`src/components/TasksWorkbench.tsx`、`src/app/page.tsx`、`src/app/tasks/page.tsx`、`src/app/templates/page.tsx`：同源 `/api/risk-word-rules*` 转发、个人风险词页、任务页文案检查与过期状态提示面板及导航入口
- `package.json`、`.github/workflows/ci.yml`：根脚本与 CI 接入 `pnpm checks:test`
- `docs/reports/P1C-01-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 15 passed (15), Tests 45 passed (45)
$ pnpm build -> 5/5 workspace projects Done (Next.js /rules, /templates, /tasks, /reference-posts, /accounts, /login compiled cleanly)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (31 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && docker compose down -v
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.
ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.
ALL 7 PG 16 TASKS & DRAFTS INTEGRATION CHECKS PASSED.
ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.
PASS [1/7]: /api/risk-word-rules enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/7]: Personal risk-word lexicon starts empty and rotates active version v1 -> v2.
PASS [3/7]: Blocked check detected placeholder & must_fix word, and rejected override with 400.
PASS [4/7]: 5% union dedup excluded own copy versions, returned warn, and persisted reviewer overrides.
PASS [5/7]: Lingke manual check recorded and bound to current draft content_hash.
PASS [6/7]: Editing a single punctuation mark invalidated all prior builtin and lingke_manual checks (isStale=true).
PASS [7/7]: Cross-user isolation verified (404 on foreign task checks & overrides).
ALL 7 PG 16 COPY CHECKS & RISK-WORD RULES INTEGRATION CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移，严格复用 `P1A-04` 已冻结的 `risk_word_rule_versions`（含部分唯一索引 `uq_risk_word_rule_versions_active_owner`）与 `check_runs` 表及跨用户复合外键。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 服务容器阶段追加自动执行 `pnpm checks:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **范围边界**：零客查词按 [ADR-0001](../adr/0001-phase0-fallback-decisions.md) 采用「一键复制正文 + 手动登记 `lingke_manual`（绑定 `content_hash`）」降级路径，未接入未经实测的零客外部 API；下一任务包为 `P1C-02`（报价项目与报价版本联动）。
- **回退位置**：基线提交为 `develop @ 512b7ec`；如需整体撤销，可基于 `develop @ 512b7ec` 恢复或对合并提交执行 `git revert`。
