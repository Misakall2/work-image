# 任务执行报告 · P1C-04（Issue #25）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1C-04]` 生图队列、活动尝试幂等锁、超时人工重试与 `generation_epoch` 迟到回包隔离（GitHub Issue `#25`，<https://github.com/Misakall2/work-image/issues/25>） |
| **任务分支** | `feature/image-queue-013`（基于合并 PR `#24` 后的 `develop @ 06dda87` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-04 |
| **基线回退 SHA** | `develop @ 06dda87` |
| **当前状态** | 已完成本地全量静态检查、单测、构建、OpenAPI 校验与 10 套 PG 16 / `pg-boss` 真实集成回归测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1C 第四项核心能力（`P1C-04`：任务生图槽位与尝试管理 API、基于 `uq_active_image_attempt` 的单槽位活动尝试幂等锁、`uncertain_timeout` 超时人工重试保护、`pg-boss` v10 队列无盲目自动重试消费、以及 `generation_epoch` 迟到回包隔离 `succeeded_stale`）。严格遵守 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)：队列与处理器通过 `ImageRelayAdapter` 解耦执行，**不对未实测的真实线上 `chatgpt2api` 实例做已验证声明**，也不提前引入清单渲染/改图交互（`P1C-05`）或审核发布（`P1D-01`）。

| 验收项（来自 Issue #25 / 技术架构 §2.5 & §2.5B / PRD §5.5） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享生图槽位、尝试提交、选图与 `image-generation` 队列任务载荷 Zod 契约 | 通过 | [image-slots.ts](../../packages/shared/src/contracts/image-slots.ts)、[image-slots.test.ts](../../packages/shared/src/contracts/image-slots.test.ts)（2 条单测全过） |
| `POST /api/tasks/:taskId/image-slots/:slotId/attempts` 幂等锁：连点/刷新复用活动 `queued`/`running` 尝试返回 `200 OK (reused: true)` 且仅入队一次，新建返回 `202 Accepted (reused: false)` | 通过 | `PASS [2/6]`（[images.integration.ts](../../apps/api/src/images/images.integration.ts)） |
| `uncertain_timeout` 人工重试保护：默认拦截盲目重试（返回 `requiresManualRetryConfirm: true`），显式传 `forceNewAttempt: true` 才递增 `attempt_no` 新建尝试 | 通过 | `PASS [3/6]`（[images.integration.ts](../../apps/api/src/images/images.integration.ts)） |
| 槽位输入修改（prompt/params 等）与上游 `before` 换图级联：`generation_epoch += 1` 并将子槽位（`parent_slot_id`）标记 `needs_recheck = true` | 通过 | `PASS [4/6]`、`PASS [5/6]`（[images.integration.ts](../../apps/api/src/images/images.integration.ts)） |
| 真实 `pg-boss` v10 + PG 16 队列消费：`generations` & `edits` 端到端落盘 `media_assets`、`retryLimit: 0` 禁止自动重试超时任务、畸形图失败不污染资产表 | 通过 | `PASS [1/5]`–`PASS [4/5]`（[queue.integration.ts](../../apps/worker/src/jobs/queue.integration.ts)） |
| `generation_epoch` 迟到回包隔离：生图进行期间 `generation_epoch` 递增后，事务内 `FOR UPDATE` 判定旧回包落为 `succeeded_stale`，绝不覆写槽位 `selected_asset_id` | 通过 | `PASS [5/5]`（[queue.integration.ts](../../apps/worker/src/jobs/queue.integration.ts)） |
| OpenAPI 3.1.0 契约校验（40 条路径、12 个组件 Schema）与跨用户 404/401/403 鉴权隔离 | 通过 | `pnpm openapi:check` 与 `PASS [1/6]`、`PASS [6/6]` |

---

## 2. 变更文件清单（全部在 Issue #25 允许范围内）

- `packages/shared/src/contracts/image-slots.ts`、`index.ts`、`image-slots.test.ts`：生图槽位、选图、提交尝试与 `IMAGE_GENERATION_QUEUE_NAME` / `ImageGenerationJobPayloadSchema` 契约及单测
- `apps/api/src/images/service.ts`、`routes.ts`、`images.integration.ts`：槽位 CRUD、`generation_epoch` 递增与子槽位 `needs_recheck` 级联、`uq_active_image_attempt` 幂等锁、`uncertain_timeout` 人工重试保护及 6 项 PG 16 集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`package.json`：挂载生图槽位路由与 `enqueueImageJob` 注入点、补齐 4 条 OpenAPI 路径校验及 `images:test` 脚本
- `apps/worker/src/jobs/image-generation-processor.ts`、`queue.ts`、`queue.integration.ts`：`pg-boss` v10 队列注册（`retryLimit: 0`、`singletonKey: attemptId`）、原子认领执行器、`FOR UPDATE` 迟到回包 `succeeded_stale` 隔离及 5 项 PG 16 + `pg-boss` 集成测试
- `apps/worker/package.json`、`package.json`、`pnpm-lock.yaml`、`.github/workflows/ci.yml`：补齐 `apps/worker` 的 `drizzle-orm` 依赖并接入 `images:test` 与 `worker:queue:test` CI 门禁
- `docs/reports/P1C-04-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 20 passed (20), Tests 57 passed (57)
$ pnpm build -> 5/5 workspace projects Done (exit 0)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (40 paths, 12 component schemas).
$ pnpm worker:relay:test -> ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.

$ docker compose up -d --wait postgres && DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" sh -c 'pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test && pnpm images:test && pnpm worker:queue:test'
PASS [1/6]: /api/tasks/:taskId/image-slots enforces 401 and 403 CSRF_INVALID.
PASS [2/6]: Double-click / refresh reused active attempt (202 -> 200 reused=true, single enqueue).
PASS [3/6]: uncertain_timeout guarded against blind retry and allowed explicit forceNewAttempt=true (attemptNo=2).
PASS [4/6]: Updating slot prompt incremented generation_epoch 1 -> 2.
PASS [5/6]: Switching parent before-slot asset bumped child after-slot epoch (1 -> 2) and flagged needs_recheck=true.
PASS [6/6]: Cross-user isolation verified (404 on foreign task image slots & attempts).
ALL 6 PG 16 IMAGE SLOTS & ATTEMPT IDEMPOTENCY CHECKS PASSED.

PASS [1/5]: Real pg-boss queue consumed generations attempt, persisted media_asset, and auto-selected first asset.
PASS [2/5]: Real pg-boss queue consumed edits attempt reading reference binary from private storage.
PASS [3/5]: Timeout error transitioned attempt to uncertain_timeout with retryLimit=0.
PASS [4/5]: Invalid relay image failed cleanly without polluting media_assets.
PASS [5/5]: Mid-flight epoch bump quarantined late result as succeeded_stale without overwriting selected_asset_id.
ALL 5 PG 16 + PG-BOSS IMAGE QUEUE & LATE-RESULT ISOLATION CHECKS PASSED.

ALL 10 PG 16 / PG-BOSS INTEGRATION SUITES PASSED (0 failures), docker compose down -v clean.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增 SQL 迁移；直接复用 `0000` / `0001` 已建立的 `task_image_slots`、`image_generation_attempts`（含部分唯一索引 `uq_active_image_attempt`）与 `media_assets` 表结构。`pg-boss` v10 在其独立 `pgboss` schema 下初始化队列表，不影响业务迁移历史。
- **依赖变更**：`apps/worker` 新增 `drizzle-orm@^0.43.1`（与工作区已有版本一致），已锁定至 `pnpm-lock.yaml`。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 集成测试步骤追加 `pnpm images:test` 与 `pnpm worker:queue:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 未实测声明（ADR-0001）**：本任务在本地真实 PG 16 + `pg-boss` v10 环境下使用模拟/Mock 中转适配器完成队列、幂等锁与迟到回包隔离实测；真实线上 `chatgpt2api` 实例的超时阈值、并发限流与同机位生成质量仍待运营者提供真实部署后完成 `P0-01` 实测。
- **范围边界**：程序化报价清单图渲染、二次编辑/局部改图交互与生图工作台前端页面按计划留待下一任务包 `P1C-05`；审稿发布与版本留档留待 `P1D-01`。
- **回退位置**：基线提交为 `develop @ 06dda87`；如需整体撤销，可基于 `develop @ 06dda87` 恢复或对合并提交执行 `git revert`。
