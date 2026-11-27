# 任务执行报告 · P1A-04（Issue #7）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1A-04]` Drizzle 核心业务 Schema、顺序 SQL 迁移与 PG 16 冻结闸门验证（GitHub Issue `#7`，<https://github.com/Misakall2/work-image/issues/7>） |
| **任务分支** | `db/p1a-04-initial-schema`（基于合并 PR `#6` 后的 `develop @ c796d57` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-11-27 |
| **基线回退 SHA** | `develop @ c796d57` |
| **当前状态** | 已完成本地全量检查与真实 PostgreSQL 16 §3.3 冻结闸门 8 项验证，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

严格依据 [技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md) 第 3 节（V2.4）在 `packages/db` 完整实现全部 5 个业务域、共 **37 张表** 的 PostgreSQL 16 Drizzle Schema 与首版顺序 SQL 迁移文件（`0000_initial_schema.sql` + `0001_deferred_fks_and_indexes.sql`），并在真实 PostgreSQL 16 实库跑通全部 §3.3 DDL 冻结闸门验证与 GitHub Actions CI 迁移门禁。

| 验收项（来自 Issue #7 / 技术方案 §3.3） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 全量 37 张业务表 Drizzle Schema 与首版顺序 SQL 迁移 | 通过 | `packages/db/src/schema/{core,devices,patrol,tasks,releases-schedules,index}.ts`、`packages/db/drizzle/0000_initial_schema.sql` |
| 8 条循环延迟复合外键、`uq_active_image_attempt` 表达式部分唯一索引与快照采样索引 | 通过 | `packages/db/drizzle/0001_deferred_fks_and_indexes.sql` |
| 空库全量迁移、幂等重跑与 37 表创建验证 | 通过 | `PASS [1/8]`（实库 `information_schema.tables` 核验 37 张基表） |
| 设备 `CHECK` 约束与跨用户设备/会话复合外键拦截 | 通过 | `PASS [2/8]`（拒绝无分组手机 `23514`、跨用户绑组与会话 `23503`） |
| `reference_posts` 四列 `ON CONFLICT` 与延迟回指外键 | 通过 | `PASS [3/8]`（实测重入不覆盖 `manual_filled` 正文、`current_revision_id`/`first_snapshot_id`/`latest_snapshot_id` 生效） |
| 同运营者跨账号/跨平台参考作品复用 vs 跨用户拒绝 | 通过 | `PASS [4/8]`（`accA1 xhs` 参考文成功复用到 `accA2 xhs` 与 `accADouyin douyin`，`userB` 被 `23503` 拦截） |
| `uq_active_image_attempt` 在途防重、`uncertain_timeout` 显式重试放行与循环资产外键 | 通过 | `PASS [5/8]`（并发在途命中 `23505`，转 `uncertain_timeout` 后 `attempt_no = 2` 放行） |
| `daily_schedules` 唯一约束与 `daily_schedule_events` 审计外键 | 通过 | `PASS [6/8]`（同号同日冲突 `23505`、事件审计链路通过） |
| `release_assets` 双复合外键、`ON DELETE RESTRICT` 与 `publish_records` 三条唯一约束 | 通过 | `PASS [7/8]`（跨任务资产挂接 `23503`、删已定稿图 `23503`、三条发布唯一约束与 `is_primary=false` 次发布扩展均验证通过） |
| `publish_match_candidates` 同账号严格匹配外键与 `button_bindings` 互斥 `CHECK` | 通过 | `PASS [8/8]`（异号 `matched_post_id` 被 `23503` 拦截、双向绑定被 `23514` 拦截） |
| CI 接入 PostgreSQL 16 服务容器并自动执行 `pnpm db:migrate:test` | 通过 | [.github/workflows/ci.yml](../../.github/workflows/ci.yml) |

---

## 2. 变更文件清单（全部在 Issue #7 允许范围内）

- `packages/db/src/schema/core.ts`：`bytea` 自定义类型与 `users`、`phone_groups`、`templates`、`template_versions`、`risk_word_rule_versions`、`tool_connections`、`accounts`、`template_account_bindings`（8 张表）
- `packages/db/src/schema/devices.ts`：`device_bind_tokens`、`devices`、`user_sessions`、`device_group_audit_logs`（4 张表）
- `packages/db/src/schema/patrol.ts`：`patrol_runs`、`patrol_account_results`、`reference_posts`、`reference_post_revisions`、`post_metric_snapshots`、`post_comments`、`post_user_read_states`（7 张表）
- `packages/db/src/schema/tasks.ts`：`tasks`、`task_copy_drafts`、`task_copy_versions`、`task_quote_items`、`task_image_slots`、`image_generation_attempts`、`media_assets`（7 张表）
- `packages/db/src/schema/releases-schedules.ts`：`daily_schedules`、`daily_schedule_events`、`check_runs`、`task_releases`、`release_assets`、`release_daily_price_confirmations`、`publish_records`、`publish_match_candidates`、`button_bindings`、`tool_invocation_logs`、`backup_runs`（11 张表）
- `packages/db/src/schema/index.ts`：统一导出 37 张表与聚合 `schema`
- `packages/db/drizzle/0000_initial_schema.sql`、`packages/db/drizzle/0001_deferred_fks_and_indexes.sql` 及 `packages/db/drizzle/meta/{0000_snapshot.json,0001_snapshot.json,_journal.json}`
- `packages/db/src/migrate-runner.ts`、`packages/db/src/migrate.ts`、`packages/db/src/reset.ts`、`packages/db/src/freeze-gate.integration.ts`、`packages/db/src/index.ts`、`packages/db/package.json`
- `package.json`：新增 `db:reset`、`db:migrate:test` 根脚本
- `.github/workflows/ci.yml`：为 `workspace-quality-gate` 挂载 `postgres:16-alpine` 服务容器，追加 `pnpm openapi:check` 与 `pnpm db:migrate:test`
- `docs/reports/P1A-04-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 7 passed (7), Tests 22 passed (22)
$ pnpm build -> 5/5 workspace projects Done (exit 0)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (2 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && docker compose down -v
PASS [1/8]: Fresh empty DB migration created all 37 tables cleanly.
PASS [2/8]: Device CHECK & cross-user device/session composite FKs verified.
PASS [3/8]: reference_posts 4-col ON CONFLICT & deferred back-pointer FKs verified.
PASS [4/8]: Cross-account & cross-platform reference reuse allowed; cross-user reuse blocked.
PASS [5/8]: uq_active_image_attempt concurrency guard, uncertain_timeout retry & circular asset FKs verified.
PASS [6/8]: daily_schedules uniqueness & daily_schedule_events audit FK verified.
PASS [7/8]: release_assets dual composite FKs, ON DELETE RESTRICT & publish_records 3 uniques verified.
PASS [8/8]: publish_match_candidates strict same-account FK & button_bindings XOR CHECK verified.
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **升级影响**：本迁移为仓库首版初始化迁移（`0000` + `0001`），仅在空库创建 37 张业务表、约束与索引，无破坏性数据迁移。
- **迁移原则与回滚方式**：严格遵守向前迁移规范，未改动任何历史迁移（此前无历史迁移）；后续如需结构变更，均通过新增 `0002_*` 向前迁移文件实现，禁止重写或删除已推送的 `0000` / `0001`。开发环境可通过 `pnpm db:reset` 重建空库（代码硬阻断 `NODE_ENV=production`）。
- **CI 变更**：`.github/workflows/ci.yml` 新增 PostgreSQL 16 服务容器，每次 PR 均自动在洁净 PG 16 中执行全量迁移与 8 项冻结闸门校验。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 边界维持不变**：遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，未实现业务接口、认证逻辑或外部适配器。
- **下一步依赖**：合并本 PR 到 `develop` 后，即可推进 `P1A-05`（登录、`argon2id`、Cookie Session、Synchronizer CSRF、Origin 校验与限流）。
- **回退位置**：基线提交为 `develop @ c796d57`；如需整体撤销，可基于 `develop @ c796d57` 恢复或对合并提交执行 `git revert`。
