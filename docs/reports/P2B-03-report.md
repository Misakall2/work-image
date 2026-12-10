# P2B-03 执行报告：指标快照、评论去重、同日龄确定性选样与人工阅读基准

> 任务编号：`P2B-03`（Phase 2B 核心指标与阅读基准任务包）
> 关联 Issue：`#47`
> 任务分支：`feature/patrol-metrics-baseline-024`
> 基线提交：`develop @ 50c549f`（`P2B-01` 已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与核心业务口径落实

对照 [技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 2.6 节）、[装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md) 第 3.3 / 7.1 节、[详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.2 节与 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，本任务包完成巡查指标计算引擎、评论幂等去重、人工阅读基准锁定与后端 REST API：

1. **共享纯函数指标与基准计算引擎**（[packages/shared/src/patrol-metrics.ts](../../packages/shared/src/patrol-metrics.ts)、[packages/shared/src/patrol-metrics.test.ts](../../packages/shared/src/patrol-metrics.test.ts)）：
   - **同日龄确定性选样**：严格按 `ORDER BY observed_at DESC, observation_attempt_no DESC, id DESC` 针对单篇对比作品与单个指标（点赞、评论各自独立）选取唯一非 `NULL` 观测值，绝不跨日龄借用、绝不把 `NULL` 当 `0`、同时完整保留实测 `0`；
   - **同账号同日龄中位数基线（PRD §7.1）**：不足 `5` 篇同日龄样本强制降级 `worth_watching`；中位数 `M = 0` 时仅展示实测值、不触发倍数比较；满足 `>= 5` 样本且 `M > 0` 时，点赞 `>= ratioThreshold * M`（默认 `1.5` 倍、支持参数配置）或评论 `>= ratioThreshold * M` 且 `(评论 - M) >= 3` 触发 `above_normal`；
   - **评论规范化与询价意图识别**：统一 `normalizePatrolComment` / `detectInquiryComment` / `buildUntraceableCommentKey`，`is_traceable` 仅在 `platform_comment_id` 与有效 `commented_at` 同时具备时为 `true`；
   - **旧帖增量与双口径基准计算**：已人工查看/忽略时以锁定快照（`human_read`）为基线，未人工打开时以首次收录快照（`initial_ingest`）为基线；首次收录本身绝不触发回流；任一侧为 `NULL` 时增量诚实返回 `NULL`；新增询价评论仅在 `is_traceable === true && platform_comment_id !== null && commented_at > baseline_observed_at` 时计入触发条件。
2. **Worker 侧与 API 侧评论幂等去重入库**（[apps/worker/src/patrol/comments.ts](../../apps/worker/src/patrol/comments.ts)、[apps/api/src/patrol/metrics-service.ts](../../apps/api/src/patrol/metrics-service.ts)）：
   - 具备 `platform_comment_id` 的评论复用 PostgreSQL 局部唯一索引 `uq_post_comments_post_platform_comment`（`ON CONFLICT (post_id, platform_comment_id) WHERE platform_comment_id IS NOT NULL DO NOTHING`）幂等去重；
   - 缺失 `platform_comment_id` 的不可追踪评论按 `(author_name, content)` 作品内去重并强制写入 `is_traceable = false`，杜绝虚假询价回流告警。
3. **指标快照、评论写入与人工阅读基准 API**（[packages/shared/src/contracts/patrol-metrics.ts](../../packages/shared/src/contracts/patrol-metrics.ts)、[apps/api/src/patrol/metrics-routes.ts](../../apps/api/src/patrol/metrics-routes.ts)）：
   - `GET /api/reference-posts/:postId/metrics`：返回作品全部快照、去重评论、人工阅读状态、同日龄中位数基线评估（支持 `?ratioThreshold=`）与旧帖增量评估；
   - `POST /api/reference-posts/:postId/comments/ingest`：幂等写入评论并返回 `receivedCount` / `insertedCount` / `deduplicatedCount` / `traceableInquiryCount`；
   - `POST /api/reference-posts/:postId/read-state`：严格校验 `baselineSnapshotId` 归属于当前作品与当前操作者，将 `post_user_read_states` 锁定到运营者**当屏实际看到的精确快照 ID**（即使后台并发巡查已写入更新快照，也不会吞掉未读增量），支持 `detail_viewed` 与 `dismissed` 两种人工已读动作。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#47` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/patrol-metrics.ts](../../packages/shared/src/patrol-metrics.ts)、[patrol-metrics.test.ts](../../packages/shared/src/patrol-metrics.test.ts)、[packages/shared/src/index.ts](../../packages/shared/src/index.ts) | 新增纯函数同日龄确定性选样、中位数评估、评论规范化/询价识别与旧帖增量引擎及 6 项单元测试 | 允许范围内 |
| [packages/shared/src/contracts/patrol-metrics.ts](../../packages/shared/src/contracts/patrol-metrics.ts)、[packages/shared/src/contracts/index.ts](../../packages/shared/src/contracts/index.ts) | 新增指标详情、评论入库、人工阅读基准 Zod 契约 | 允许范围内 |
| [apps/worker/src/patrol/comments.ts](../../apps/worker/src/patrol/comments.ts) | 新增 Worker 巡查评论幂等去重入库模块（局部唯一索引 + 不可追踪评论防护） | 允许范围内 |
| [apps/api/src/patrol/metrics-service.ts](../../apps/api/src/patrol/metrics-service.ts)、[metrics-routes.ts](../../apps/api/src/patrol/metrics-routes.ts)、[metrics-baseline.integration.ts](../../apps/api/src/patrol/metrics-baseline.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts) | 新增指标查询、评论去重写入、人工阅读基准锁定 API 及 8 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/api/package.json](../../apps/api/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `patrol:metrics:test` 脚本并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/reports/P2B-03-report.md](./P2B-03-report.md) | 归档 `P2B-03` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 30 passed (30)`，`Tests 86 passed (86)`**（含 `patrol-metrics.test.ts` 6/6）
- `pnpm build`（5/5 workspace）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (86 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 集成测试与回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm patrol:metrics:test && pnpm patrol:test && pnpm worker:patrol:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/8]: /api/reference-posts/:postId/metrics, comments/ingest & read-state enforce 401 & 403 CSRF.
PASS [2/8]: Beijing 23:50->09:00 dayAge=2, measured 0 preserved, deterministic attempt selection, and <5 peer guard verified.
PASS [3/8]: PRD §7.1 5-peer median (20->30 likes, 4->6/7 comments), configurable ratioThreshold, and median=0 guard verified.
PASS [4/8]: Comment ingestion deduplicated traceable (PG partial unique index) & untraceable comments idempotently.
PASS [5/8]: Unread old post initial ingest silent, then cumulative +12 -> +20 likes triggered reflow.
PASS [6/8]: Human-locked baselineSnapshotId (100 vs bg 105 -> +5 -> 120 reflow) & dismissed reset verified.
PASS [7/8]: Only traceable new inquiry (commentedAt > baselineObservedAt) triggered reflow; historical & untraceable ignored.
PASS [8/8]: Cross-user isolation enforced (404) on metrics, comment ingest, and read-state.
ALL 8 PG 16 PATROL METRICS, COMMENT DEDUP & READ BASELINE CHECKS PASSED.

ALL 5 PG 16 PATROL RUNS & COVERAGE API CHECKS PASSED.
ALL 5 PG 16 + PG-BOSS PATROL MOCK & COVERAGE CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响（ADR-0001 诚实边界）

- **数据库迁移**：无新增 SQL 迁移（复用已冻结的 `post_metric_snapshots`、`post_comments` 含局部唯一索引 `uq_post_comments_post_platform_comment`、`post_user_read_states` 含复合外键 `fk_post_user_read_states_snapshot`），未触碰任何历史迁移文件。
- **ADR-0001 诚实声明**：本任务包基于 `P2B-01` 解耦模型与真实 PostgreSQL 16 验通指标计算、评论去重与人工阅读基准；真实外部小红书/抖音公开巡查数据源（`P0-02` / `P2B-02`）仍留待后续接入，未宣称外部真实数据源已实测。

---

## 5. 未解决问题、后续衔接与回退位置

- **后续任务衔接**：可按路线图继续推进 **`P2B-04`（今日候选推荐、旧帖回流工作流与首页闭环 UI）**，复用本任务包的同日龄中位数评估、旧帖增量回流与精确 `baselineSnapshotId` 已读锁定能力；待真实巡查数据源就绪后，可随时即插即用接入 `P2B-02`。
- **回退提交位置**：`develop @ 50c549f`。
