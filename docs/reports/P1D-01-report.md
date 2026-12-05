# 任务执行报告 · P1D-01（Issue #29）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1D-01]` 审核对照、定稿前严格门禁与不可变 Release 快照（全栈）（GitHub Issue `#29`，<https://github.com/Misakall2/work-image/issues/29>） |
| **任务分支** | `feature/review-release-015`（基于合并 PR `#28` 后的 `develop @ e7fd0ba` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-05 |
| **基线回退 SHA** | `develop @ e7fd0ba` |
| **当前状态** | 已完成全栈实现、本地全量静态检查、单测、构建、OpenAPI 校验（53 paths / 12 schemas）与 12 套 PG 16 / `pg-boss` 真实集成回归测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1D 首项核心任务包（`P1D-01`：审核与不可变 Release 定稿，全栈），完整落地 PRD §3.4 / §6 与技术架构 §2.3 / §2.4 约定的**“只有有效版本可以定稿”**全链门禁、不可变 `task_releases` + `release_assets` 冻结、以及电脑发起修订立即挂起旧 Release（`active -> suspended`，保留 `was_ever_claimable = true`）的防串版熔断机制。

| 验收项（来自 Issue #29 / PRD §3.4 & §6 / 技术架构 §2.3 & §2.4） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享审核与不可变 Release Zod 契约（21 类 `ReviewBlockerCode`、3 项人工复核 `ReviewWarning`、双端版本一致性字段、3 项强制人工勾选与不可变 `TaskReleaseSummary`） | 通过 | [review-releases.ts](../../packages/shared/src/contracts/review-releases.ts)、[review-releases.test.ts](../../packages/shared/src/contracts/review-releases.test.ts)（2 条单测全过） |
| 审核汇总与送审/退回流程：`GET /api/tasks/:taskId/review`、`POST .../review/submit`（生成 `submitted_review` 快照）、`POST .../review/reject`（内部意见绝不渗入发布快照） | 通过 | [service.ts](../../apps/api/src/reviews/service.ts)、[routes.ts](../../apps/api/src/reviews/routes.ts)、`reviews:test` `PASS [1/8]`–`PASS [2/8]` |
| 定稿硬门禁：拦截缺失/按 `content_hash` 过期的内置检查与零客查词、未清待填项/必改风险词、未核齐报价、未完成当前 `quote_version` 整图确认的报价图、缺选图/封面/前后图 | 通过 | `reviews:test` `PASS [3/8]`、`PASS [6/8]`（[reviews.integration.ts](../../apps/api/src/reviews/reviews.integration.ts)） |
| 并发旧页保护（`409 CONFLICT`）与不可变 Release 冻结（`release_no` 递增、`active`、`was_ever_claimable = true`、`Asia/Shanghai` `approved_date_bj`、按序 `release_assets`） | 通过 | `reviews:test` `PASS [4/8]` |
| 电脑发起修订立即熔断（`V1: active -> suspended`，清空 `active_release_id`，任务转 `editing`）及新版 V2 审核通过后将 V1 转为 `superseded` 且保持 V1 不可变快照完整 | 通过 | `reviews:test` `PASS [5/8]`、`PASS [7/8]` |
| 跨用户 404/401/403 鉴权隔离与 OpenAPI 3.1.0 契约校验（53 条路径、12 个组件 Schema） | 通过 | `reviews:test` `PASS [1/8]`、`PASS [8/8]`、`pnpm openapi:check` |
| Web 审核对照与定稿工作台（`/review` 独立页 + 首页导航入口），支持任务切换、阻止/提醒清单、图文报价核对、提交审核/退回/定稿/发起修订与历史 Release 列表 | 通过 | [page.tsx](../../apps/web/src/app/review/page.tsx)、[ReviewWorkbench.tsx](../../apps/web/src/components/ReviewWorkbench.tsx)、`apps/web` `next build` 通过 |

---

## 2. 变更文件清单（全部在 Issue #29 允许范围内）

- `packages/shared/src/contracts/review-releases.ts`、`review-releases.test.ts`、`index.ts`：审核汇总、阻止/提醒枚举、送审/退回/定稿/修订请求及不可变 Release 契约与单测
- `apps/api/src/reviews/service.ts`、`routes.ts`、`reviews.integration.ts`：审核门禁评估器、不可变 Release 冻结事务、发起修订立即挂起旧 Release、6 条 REST 路由与 8 项 PG 16 集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`apps/api/package.json`、`package.json`、`.github/workflows/ci.yml`：挂载审核路由、扩展 OpenAPI 路径校验至 53 条并接入 `pnpm reviews:test` CI 门禁
- `apps/web/src/app/review/page.tsx`、`apps/web/src/components/ReviewWorkbench.tsx`、`apps/web/src/app/page.tsx`：审核对照与不可变定稿工作台页面及首页导航入口
- `docs/reports/P1D-01-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 23 passed (23), Tests 64 passed (64)
$ pnpm build -> 5/5 workspace projects Done (exit 0, Next.js /review 5.22 kB)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (53 paths, 12 component schemas).
$ pnpm worker:relay:test -> ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.

$ docker compose up -d --wait postgres && DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" sh -c 'pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test && pnpm images:test && pnpm reviews:test && pnpm worker:queue:test && pnpm worker:compose:test'
PASS [1/8]: /api/tasks/:taskId/review/* enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/8]: Submit -> blockers detection -> reject to editing flow verified.
PASS [3/8]: Unconfirmed quote_card blocked release approval (400 QUOTE_IMAGE_UNCONFIRMED).
PASS [4/8]: Stale-view guard (409) & immutable Release V1 freeze (active, BJ date 2026-12-06, 3 ordered assets) passed.
PASS [5/8]: Starting revision immediately suspended Release V1 (active -> suspended, was_ever_claimable=true).
PASS [6/8]: Editing copy & quote price instantly surfaced BUILTIN_CHECK_STALE, LINGKE_CHECK_STALE, COPY_QUOTE_NOT_VERIFIED & QUOTE_IMAGE_STALE.
PASS [7/8]: Approving Release V2 transitioned V1 suspended -> superseded while keeping V1 immutable snapshot intact.
PASS [8/8]: Cross-user isolation verified (404 on foreign task review & release actions).
ALL 8 PG 16 REVIEW GATES & IMMUTABLE RELEASE CHECKS PASSED.

ALL 12 PG 16 / PG-BOSS INTEGRATION SUITES PASSED (0 failures), docker compose down -v clean.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增 SQL 迁移；直接复用 `0000` / `0001` 中 `task_copy_versions`、`task_releases`（含 `uq_task_releases_active_task` 与 `was_ever_claimable`）、`release_assets`（含 `ON DELETE RESTRICT` 与 `uq_release_assets_cover`）及 `tasks.active_release_id` 延迟复合外键。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 追加 `pnpm reviews:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 未实测声明（ADR-0001）**：零客查词默认沿用 `lingke_manual`（强绑定 `content_hash`）；真实零客接口、线上 `chatgpt2api`、真实手机取稿与 10 篇人工提效基线仍待 Phase 0 现场实测，本 PR 不对其做已验证声明。
- **范围边界**：`ClaimGuard` 跨日含价确认守卫（`P1D-02`）、手机取稿 `/m/*` 与电脑发布包（`P1D-03`）、发布确认与旧版本归属（`P1D-04`）按计划留待后续任务包依次交付。
- **回退位置**：基线提交为 `develop @ e7fd0ba`；如需整体撤销，可基于 `develop @ e7fd0ba` 恢复或对合并提交执行 `git revert`。
