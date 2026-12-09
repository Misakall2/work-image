# P2B-04 执行报告：候选推荐、旧帖回流工作流与今日工作台首页闭环

> 任务编号：`P2B-04`（Phase 2B 候选推荐与首页回流全栈任务包）
> 关联 Issue：`#49`
> 任务分支：`feature/patrol-candidates-home-025`
> 基线提交：`develop @ eef32ed`（`P2B-03` 已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与业务闭环落实

对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md)（V1.2 第 3.1 / 3.3 / 7.1 节）、[技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 2.6 节）、[详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.2 / 8 节与 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，本任务包完成今日候选推荐、旧帖回流聚合、多账号勾选评论建任务与首页闭环工作台 UI：

1. **候选推荐与首页总览共享契约**（[packages/shared/src/contracts/patrol-candidates.ts](../../packages/shared/src/contracts/patrol-candidates.ts)）：
   - 定义 `PatrolHomepageOverviewSchema`、`PatrolCandidateCardSchema`、`GetPatrolCandidatesQuerySchema`、`PatrolCandidatesDashboardResponseSchema` 及 `SelectTasksFromCandidateRequestSchema` / `ResponseSchema`。
2. **候选推荐、旧帖回流与多账号选题 API**（[apps/api/src/patrol/candidates-service.ts](../../apps/api/src/patrol/candidates-service.ts)、[candidates-routes.ts](../../apps/api/src/patrol/candidates-routes.ts)）：
   - `GET /api/patrol/candidates`：
     - 严格只读，**打开或刷新首页绝不产生人工已读记录**（PRD §3.3.6）；
     - 首页总览分别展示公司账号总数、已绑主页数、待补主页数、固定发帖数，以及**近期巡查（`scheduled_0900`/`manual_boot`）与历史补录（`history_backfill`）双轨进度**和可一键单号重试的失败/部分可读账号列表；
     - 近 `14` 天作品按同账号同北京自然日龄计算中位数基线（支持 `?ratioThreshold=1.5` / `2.0`），满足 `>=5` 样本且达倍数门槛进入「高于平时」，其余进入「值得看看」；
     - 超过 `14` 天旧帖首次收录永不进首页；仅当相对人工已读快照（未读则首次收录快照）达到 `+20` 赞、`+3` 评或 `>=1` 条可追溯新增询价评论（附原句 `newInquiryHighlights`）时进入「旧帖回流」；
     - 已看/暂不选的卡片默认收起（可通过 `?includeRead=true` 查看近期已读），后台刷新不吞未读增量，再次达门槛后自动重新回流；零候选时返回可读 `emptyStateReason`。
   - `POST /api/patrol/candidates/:postId/select-tasks`：
     - 校验参考作品、目标账号与勾选评论归属权，在同一事务内以共享 `topicGroupId` 为每个目标账号创建完全隔离的独立任务（写入各自 `accountProfileSnapshot` 与 `selectedComments`），并可选同步锁定 `detail_viewed` 精确 `baselineSnapshotId`。
3. **今日工作台首页闭环 UI**（[apps/web/src/components/PatrolCandidatesWorkbench.tsx](../../apps/web/src/components/PatrolCandidatesWorkbench.tsx)、[apps/web/src/app/page.tsx](../../apps/web/src/app/page.tsx)）：
   - 保留全站导航与系统健康状态，登录后展示公司巡查总览、一键启动近期巡查/历史补录、待补主页跳转、失败账号单号重试、平台与 `1.5x / 2.0x` 倍数切换、三栏候选卡片（「高于平时」「旧帖回流」「值得看看」）；
   - 点击「看过，暂不选」或打开「查看详情与选题」抽屉时，严格传入卡片当屏渲染的 `latestSnapshotId` 锁定人工阅读基准；抽屉内支持查看原文（缺正文时引导去参考作品库补录）、勾选业主评论、多选目标账号一键生成独立任务。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#49` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/patrol-candidates.ts](../../packages/shared/src/contracts/patrol-candidates.ts)、[index.ts](../../packages/shared/src/contracts/index.ts) | 新增候选推荐、首页总览与多账号选题 Zod 契约 | 允许范围内 |
| [apps/api/src/patrol/candidates-service.ts](../../apps/api/src/patrol/candidates-service.ts)、[candidates-routes.ts](../../apps/api/src/patrol/candidates-routes.ts)、[candidates.integration.ts](../../apps/api/src/patrol/candidates.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts) | 实现 `GET /api/patrol/candidates` 与 `POST /api/patrol/candidates/:postId/select-tasks` 及 7 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/web/src/components/PatrolCandidatesWorkbench.tsx](../../apps/web/src/components/PatrolCandidatesWorkbench.tsx)、[apps/web/src/app/page.tsx](../../apps/web/src/app/page.tsx) | 升级今日工作台首页为巡查进度 + 三栏候选 + 详情抽屉多账号选题闭环 UI | 允许范围内 |
| [apps/api/package.json](../../apps/api/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `patrol:candidates:test` 脚本并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/reports/P2B-04-report.md](./P2B-04-report.md) | 归档 `P2B-04` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 30 passed (30)`，`Tests 86 passed (86)`**
- `pnpm build`（5/5 workspace，含 Next.js 15 生产构建 `/` 首页）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (88 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 集成测试与回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm patrol:candidates:test && pnpm patrol:metrics:test && pnpm patrol:test && pnpm worker:patrol:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/7]: /api/patrol/candidates & /select-tasks enforce 401 & 403 CSRF.
PASS [2/7]: Homepage patrol overview separated recent vs history runs, pending_profile count & failedAccounts.
PASS [3/7]: Recent candidates sorted into aboveNormal (1.5x) vs worthWatching (2.0x / <5 peers) with zero auto read states.
PASS [4/7]: Old post with +20 likes & traceable inquiry reflowed with quotes; stagnant high-likes old post excluded.
PASS [5/7]: Dismiss collapsed cards & locked exact snapshot (120 vs bg 125 -> +5), then 140 re-surfaced cleanly.
PASS [6/7]: POST /select-tasks created 2 isolated tasks (贵阳瓦工 / 成都水电) with checked comments & detail_viewed lock.
PASS [7/7]: Cross-user isolation enforced on /api/patrol/candidates & /select-tasks.
ALL 7 PG 16 PATROL CANDIDATES & HOMEPAGE REFLOW CHECKS PASSED.

ALL 8 PG 16 PATROL METRICS, COMMENT DEDUP & READ BASELINE CHECKS PASSED.
ALL 5 PG 16 PATROL RUNS & COVERAGE API CHECKS PASSED.
ALL 5 PG 16 + PG-BOSS PATROL MOCK & COVERAGE CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响（ADR-0001 诚实边界）

- **数据库迁移**：无新增 SQL 迁移（复用已冻结 `accounts`、`patrol_runs`、`patrol_account_results`、`reference_posts`、`post_metric_snapshots`、`post_comments`、`post_user_read_states`、`tasks`、`task_copy_drafts`），未触碰任何历史迁移文件。
- **ADR-0001 诚实声明**：本任务包基于 `P2B-01` / `P2B-03` 与真实 PostgreSQL 16 跑通候选推荐、旧帖回流、精确快照已读锁与首页 UI；真实外部小红书/抖音公开作品巡查数据源（`P0-02` / `P2B-02`）继续留待外部接口就绪后即插即用，未虚报真实外部数据源已实测。

---

## 5. 未解决问题、后续衔接与回退位置

- **后续任务衔接**：下一步可按路线图推进 **`P2B-05`（漏发多版本匹配：V1/V2 历史 Release 匹配与「确认是这篇」归属校验）**，随后进入 **Phase 2C（同源批量、Skill 与 MCP 安全网关）**；外部真实巡查数据源备妥后可随时接入 `P2B-02`。
- **回退提交位置**：`develop @ eef32ed`。
