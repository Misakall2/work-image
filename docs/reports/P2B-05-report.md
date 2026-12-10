# P2B-05 执行报告：漏发多版本匹配（V1/V2 历史 Release 匹配、Worker 队列与确认归属校验）

> 任务编号：`P2B-05`（Phase 2B 收官任务包）
> 关联 Issue：`#51`
> 任务分支：`feature/publish-multi-version-match-026`
> 基线提交：`develop @ e0ae3ca`（`P2B-04` 已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与核心业务口径落实

对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md)（V1.2 第 3.6 / 7.1 节）、[技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 2.3 节）、[详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.2 节与 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，本任务包完成漏点发布确认的多版本历史 Release 匹配闭环：

1. **多版本历史 Release 匹配纯函数引擎与契约**（[packages/shared/src/publish-match.ts](../../packages/shared/src/publish-match.ts)、[publish-match.test.ts](../../packages/shared/src/publish-match.test.ts)、[contracts/publish-matches.ts](../../packages/shared/src/contracts/publish-matches.ts)）：
   - **严格时间门槛**：比对 `post.publishedAt >= release.approvedAt - 5min`（仅有 `publishedDateBj` 时按北京自然日兜底，时间全未知拒绝匹配），确保在 V1 发出后、V2 定稿前发布的帖子**只匹配 V1、绝不误配 V2**；
   - **标题 + 正文组合相似度评分**：去除 `#话题`、空白与标点后计算 bigram Dice 相似度与标题包含度加权分；遇到巡查缺正文（`body = null`）时自动按标题降级评分（且维持 `>= 0.45` 防噪声底线）。
2. **Worker `match-publish` 队列与幂等匹配器**（[apps/worker/src/patrol/match-publish.ts](../../apps/worker/src/patrol/match-publish.ts)、[match-publish.integration.ts](../../apps/worker/src/patrol/match-publish.integration.ts)）：
   - 扫描同账号（`owner_user_id + platform + account_id`）内全部 `was_ever_claimable = true` 且 `release_status != 'published'` 的 Release（含 `active`、`suspended`、`superseded` V1/V2）与未归属 `publish_records` 的作品；
   - 幂等写入 `publish_match_candidates`（复用 `uq_publish_match_candidates_quad`），严格保留既有人工 `confirmed` / `dismissed` 决定，并自动关闭已归属其他发布记录的陈旧 `pending` 线索；**严禁自动创建 `publish_records`**。
3. **漏发线索查询与人工「确认是这篇 / 不是这篇」API**（[apps/api/src/publish/matches-service.ts](../../apps/api/src/publish/matches-service.ts)、[matches-routes.ts](../../apps/api/src/publish/matches-routes.ts)）：
   - `POST /api/publish-matches/scan`：触发单账号或全平台多版本漏发扫描；
   - `GET /api/publish-matches`：列出待核对线索及 `competingCandidateCount`（支持同账号多篇相似稿对应一篇新帖时并排展示核对），手机端强制按服务端 `phone_group_id` 隔离；
   - `POST /api/publish-matches/:candidateId/confirm`（「确认是这篇」）：
     - 在单事务行锁内严格按 `candidate.matchedReleaseId`（如历史 V1）写入 `publish_records(confirm_method='patrol_match')`，强制执行全局 `(platform, platform_post_id)` 与主发布 `(task_id, platform)` 唯一约束；
     - 支持 `newerActiveReleaseAction`（`keep_active` 默认保留更新的 V2 待发，或 `supersede_and_complete` 作废 V2 并完结任务）；
     - 严格按实际平台发布北京日期（`effectivePublishDateBj`）同步 `daily_schedules`，**昨天漏发确认绝不修改今天排期发布数**；
     - 确认后立即将指向同一 `matchedPostId`（竞争任务）及同一 `taskId` 的其余 `pending` 线索置为 `dismissed`（`dismissedCompetingCount`）。
   - `POST /api/publish-matches/:candidateId/dismiss`（「不是这篇」）：标记线索忽略并保留任务待发状态，重扫不复活。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#51` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/publish-match.ts](../../packages/shared/src/publish-match.ts)、[publish-match.test.ts](../../packages/shared/src/publish-match.test.ts)、[packages/shared/src/index.ts](../../packages/shared/src/index.ts) | 新增多版本时间门槛与标题/正文相似度引擎及 5 项单元测试 | 允许范围内 |
| [packages/shared/src/contracts/publish-matches.ts](../../packages/shared/src/contracts/publish-matches.ts)、[contracts/index.ts](../../packages/shared/src/contracts/index.ts) | 新增 `match-publish` 队列载荷及扫描/列表/确认/忽略 REST Zod 契约 | 允许范围内 |
| [apps/worker/src/patrol/match-publish.ts](../../apps/worker/src/patrol/match-publish.ts)、[match-publish.integration.ts](../../apps/worker/src/patrol/match-publish.integration.ts)、[apps/worker/package.json](../../apps/worker/package.json) | 新增 `pg-boss` `match-publish` Worker 处理器及 4 项真实 PG 16 + `pg-boss` 集成测试 | 允许范围内 |
| [apps/api/src/publish/matches-service.ts](../../apps/api/src/publish/matches-service.ts)、[matches-routes.ts](../../apps/api/src/publish/matches-routes.ts)、[matches.integration.ts](../../apps/api/src/publish/matches.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts)、[apps/api/package.json](../../apps/api/package.json) | 实现 4 个漏发多版本匹配 API 及 7 项真实 PG 16 集成测试 | 允许范围内 |
| [package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `worker:match-publish:test` 与 `publish:matches:test` 脚本并接入 CI 门禁 | 允许范围内 |
| [docs/reports/P2B-05-report.md](./P2B-05-report.md) | 归档 `P2B-05` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 31 passed (31)`，`Tests 91 passed (91)`**（含 `publish-match.test.ts` 5/5）
- `pnpm build`（5/5 workspace）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (92 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 + 真实 `pg-boss` 集成测试与回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm worker:match-publish:test && pnpm publish:matches:test && pnpm publish:test && pnpm patrol:candidates:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/4]: Real pg-boss match-publish matched post (11:30 BJ) strictly to historical V1 (10:00) and excluded V2 (14:00).
PASS [2/4]: Account B with same topic had zero cross-account false match candidates.
PASS [3/4]: Worker match-publish created zero auto-published publish_records.
PASS [4/4]: Re-scan strictly preserved operator's dismissed decision.
ALL 4 PG 16 + PG-BOSS MATCH-PUBLISH WORKER CHECKS PASSED.

PASS [1/7]: /api/publish-matches* enforces 401 & 403 CSRF.
PASS [2/7]: Missed-publish scan isolated Account A (found V1 only, ignored V2) & left Account B untouched.
PASS [3/7]: Confirming V1 match attributed strictly to V1 (patrol_match) while preserving newer active V2.
PASS [4/7]: Yesterday's missed publish confirmation (2026-12-07) preserved today's (2026-12-08) planned schedule count.
PASS [5/7]: Competing same-account candidates (count=2), mobile group isolation (403), and single-post auto-dismiss verified.
PASS [6/7]: Dismiss ('不是这篇') preserved ready_to_publish and survived re-scan.
PASS [7/7]: Cross-user isolation enforced (404) on scan, list, confirm & dismiss.
ALL 7 PG 16 MULTI-VERSION PUBLISH MATCH API CHECKS PASSED.

ALL 8 PG 16 PUBLISH CONFIRMATION & HISTORICAL ATTRIBUTION CHECKS PASSED.
ALL 7 PG 16 PATROL CANDIDATES & HOMEPAGE REFLOW CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响（ADR-0001 诚实边界）

- **数据库迁移**：无新增 SQL 迁移（复用已冻结的 `publish_match_candidates`、`publish_records`、`task_releases`、`reference_posts`、`daily_schedules` 及全部复合外键与唯一索引），未触碰任何历史迁移文件。
- **ADR-0001 诚实声明**：Phase 2B 解耦核心（`P2B-01`、`P2B-03`、`P2B-04`、`P2B-05`）已全部经真实 PostgreSQL 16 与 `pg-boss` 验通；真实外部小红书/抖音公开作品巡查数据源（`P0-02` / `P2B-02`）继续留待外部接口就绪后即插即用，未虚报真实数据源已实测。

---

## 5. 未解决问题、后续衔接与回退位置

- **后续任务衔接**：Phase 2B 可解耦任务已全部完成，下一步可按路线图进入 **Phase 2C 首个任务包 `P2C-01`（同源批量任务：批量豆包指令 `batch_token`、乱序匹配、缺篇保留与单篇退回）**；待外部巡查数据源提供后可随时接入 `P2B-02`。
- **回退提交位置**：`develop @ e0ae3ca`。
