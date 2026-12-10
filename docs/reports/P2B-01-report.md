# P2B-01 执行报告：PatrolSourceAdapter 接口、Mock 适配器与巡查覆盖率口径

> 任务编号：`P2B-01`（Phase 2B 首个任务包）
> 关联 Issue：`#45`
> 任务分支：`feature/patrol-adapter-mock-023`
> 基线提交：`develop @ 78266ff`（Phase 2A 全部已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与严格覆盖率口径落实

对照 [技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 2.1 节）、[装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md) 第 3.3 / 7.1 节、[详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.2 节与 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，本任务包完成巡查解耦底座与严格覆盖率引擎：

1. **统一 `PatrolSourceAdapter` 契约与 `MockPatrolSourceAdapter`**（[packages/shared/src/contracts/patrol.ts](../../packages/shared/src/contracts/patrol.ts)、[apps/worker/src/patrol/adapter.ts](../../apps/worker/src/patrol/adapter.ts)）：
   - 完整实现 `PatrolAdapterCapabilities`、`FieldState<T>`（`ok` / `null_unknown` / `error`）、`PatrolPostItem`、`PatrolCommentItem` 与 `matchProfileByAccountCode` / `fetchAccountPosts` / `fetchPostDetail` 接口；
   - `MockPatrolSourceAdapter` 支持按账号配置多类仿真场景（正常作品、可核实空列表、未核实空列表、缺页、字段缺失、上游失败），用于自动化测试与算法开发。
2. **严格覆盖率判定引擎**（[apps/worker/src/patrol/coverage.ts](../../apps/worker/src/patrol/coverage.ts)）：
   - **`valid`**（计入有效分子）：`fetchStatus === "completed"`，且要么 `isEmptyVerified === true` 明确核实无作品，要么每条作品均满足 `platformPostId` 非空、`publishedAt.status === "ok"`、`observedAt` 有效且 `likesCount.status === "ok" || commentsCount.status === "ok"`（实测 `0` 为有效）；
   - **`partial`**（不计入有效分子）：`partial_pages` 缺页、未核实空列表或任意作品缺少必填字段，明细写入 `patrol_account_results.missing_fields`；
   - **`failed` / `pending_profile`**（计入总分母、不计入有效分子）：失败支持单号重试；缺主页链接直接落 `pending_profile`；
   - **正文缺失解耦**：`body.status !== "ok"` 不降级账号覆盖状态，作品以 `body_fetch_status = "missing"` 正常入库并单独统计 `bodyAvailabilityRatio`。
3. **`pg-boss` 巡查处理器与防重/防覆盖护栏**（[apps/worker/src/patrol/processor.ts](../../apps/worker/src/patrol/processor.ts)、[queue.ts](../../apps/worker/src/patrol/queue.ts)）：
   - 严禁覆盖运营者已人工补录（`body_fetch_status = "manual_filled"`）的作品正文；
   - `post_metric_snapshots` 严格区分实测 `0` 与 `NULL`（未知），跨北京午夜（如 `23:50` → 次日 `09:00`）按 `calculateBeijingDayAge` 计为第 `2` 天，首次收录标记 `is_initial_ingest = true` 且绝不产生人工已读记录（`post_user_read_states`）；
   - `patrol_runs` 汇总计数在 `SELECT ... FOR UPDATE` 行锁事务内更新，保障并发 Worker 安全。
4. **后端巡查任务与覆盖率查询 API**（[apps/api/src/patrol/service.ts](../../apps/api/src/patrol/service.ts)、[routes.ts](../../apps/api/src/patrol/routes.ts)）：
   - 提供 `POST /api/patrol/runs`、`GET /api/patrol/runs`、`GET /api/patrol/runs/:runId`、`POST /api/patrol/runs/:runId/retry-account`（单号重试自动递增 `observation_attempt_no`，对 `pending_profile` 账号返回 `409`）。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#45` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/patrol.ts](../../packages/shared/src/contracts/patrol.ts)、[index.ts](../../packages/shared/src/contracts/index.ts) | 新增 `PatrolSourceAdapter` 共享数据结构、`patrol-account` 队列载荷与巡查运行/覆盖率 REST Zod 契约 | 允许范围内 |
| [apps/worker/src/patrol/adapter.ts](../../apps/worker/src/patrol/adapter.ts)、[coverage.ts](../../apps/worker/src/patrol/coverage.ts)、[coverage.test.ts](../../apps/worker/src/patrol/coverage.test.ts) | 实现 `PatrolSourceAdapter` 接口、`MockPatrolSourceAdapter`、纯函数覆盖率评估器与 5 项单元测试 | 允许范围内 |
| [apps/worker/src/patrol/processor.ts](../../apps/worker/src/patrol/processor.ts)、[queue.ts](../../apps/worker/src/patrol/queue.ts)、[patrol.integration.ts](../../apps/worker/src/patrol/patrol.integration.ts) | 实现 `pg-boss` 巡查处理器、队列注册及 50 账号真实 PG 16 + `pg-boss` 集成测试 | 允许范围内 |
| [apps/api/src/patrol/service.ts](../../apps/api/src/patrol/service.ts)、[routes.ts](../../apps/api/src/patrol/routes.ts)、[patrol.integration.ts](../../apps/api/src/patrol/patrol.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts) | 实现巡查启动、列表、详情与单号重试 REST API 及 5 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/worker/package.json](../../apps/worker/package.json)、[apps/api/package.json](../../apps/api/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `worker:patrol:test` 与 `patrol:test` 脚本并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/reports/P2B-01-report.md](./P2B-01-report.md) | 归档 `P2B-01` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 29 passed (29)`，`Tests 80 passed (80)`**（含 `coverage.test.ts` 5/5）
- `pnpm build`（5/5 workspace）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (83 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 + 真实 `pg-boss` 集成测试与回归

```bash
docker compose up -d --wait postgres && \
DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm worker:patrol:test && pnpm patrol:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/5]: Real pg-boss processed 50 accounts with exact 44 valid (incl. 3 empty_verified + 2 missing_body), 3 partial, 2 failed, 1 pending_profile.
PASS [2/5]: Verified empty list marked valid & partial accounts recorded exact missing_fields.
PASS [3/5]: Missing body decoupled (body_fetch_status=missing), measured 0 vs NULL & dayAge=2 verified with zero auto read states.
PASS [4/5]: Patrol refresh strictly preserved operator's manual_filled body.
PASS [5/5]: Single-account retry upgraded account #48 failed->valid (44/50 -> 45/50) cleanly via pg-boss.
ALL 5 PG 16 + PG-BOSS PATROL MOCK & COVERAGE CHECKS PASSED.

PASS [1/5]: /api/patrol/* enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/5]: POST /api/patrol/runs immediately recorded pending_profile (1/3) & enqueued bound accounts (2/3).
PASS [3/5]: GET /api/patrol/runs & /:runId computed validCoverageRatio & decoupled bodyAvailabilityRatio (0.5).
PASS [4/5]: Single-account retry blocked pending_profile (409) & enqueued bound account with attemptNo=2.
PASS [5/5]: Cross-user isolation enforced on patrol runs & single-account retry (404).
ALL 5 PG 16 PATROL RUNS & COVERAGE API CHECKS PASSED.

ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响（ADR-0001 诚实边界）

- **数据库迁移**：无新增 SQL 迁移（复用已冻结 `patrol_runs`、`patrol_account_results`、`reference_posts`、`reference_post_revisions`、`post_metric_snapshots`），未触碰任何历史迁移文件。
- **ADR-0001 诚实声明**：本任务包落地的是 **`MockPatrolSourceAdapter` 与巡查核心引擎**；真实外部小红书/抖音公开作品巡查数据源（`P0-02` / `P2B-02`）**尚未接入且尚未完成现场实测**，不存在任何虚报真实巡查能力的情形。

---

## 5. 未解决问题、后续衔接与回退位置

- **后续任务衔接**：由于真实外部巡查数据源尚未在 `P0-02` 现场提供与签阅，建议后续优先按 ADR-0001 解耦路径推进 **`P2B-03`（指标、评论去重、同日龄中位数基准与人工阅读基准）** 与 **`P2B-04`（候选推荐与旧帖首页回流）**，或如已备妥真实巡查数据源接口则接入 `P2B-02`。
- **回退提交位置**：`develop @ 78266ff`。
