# 任务执行报告 · P1B-03（Issue #15）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1B-03]` 任务创建、双层草稿乐观锁冲突备份与跨账号复用参考作品（GitHub Issue `#15`，<https://github.com/Misakall2/work-image/issues/15>） |
| **任务分支** | `feature/tasks-drafts-008`（基于合并 PR `#14` 后的 `develop @ 8c6131c` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-11-27 |
| **基线回退 SHA** | `develop @ 8c6131c` |
| **当前状态** | 已完成本地全量静态检查、构建与 5 套 PG 16 实库集成测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1B 核心任务与双层文案草稿闭环（`P1B-03`：`tasks` + `task_copy_drafts` + `task_copy_versions`）：运营者可为自有目标账号创建任务（支持跨账号/跨平台复用同运营者下的参考作品并锁定具体修订版本、快照账号默认资料、换账号复用同一选题），支持防丢稿乐观锁草稿保存与手动不可变版本快照，在双端并发写草稿时按冻结契约返回 `409 DRAFT_REVISION_CONFLICT` 并持久落库 `conflict_backup` 副本。

| 验收项（来自 Issue #15 / PRD §3.2 & §3.4 / 技术架构 §2.4 & §2.9） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享任务、双层草稿与版本快照 Zod 契约及单测 | 通过 | [tasks.ts](../../packages/shared/src/contracts/tasks.ts)、[tasks.test.ts](../../packages/shared/src/contracts/tasks.test.ts)（3 条单测全过） |
| 跨账号/跨平台复用参考作品（XHS 参考文 -> 抖音任务）、锁定参考修订版与隔离账号快照 | 通过 | `PASS [2/7]`（[tasks.integration.ts](../../apps/api/src/tasks/tasks.integration.ts)） |
| 草稿保存递增 `revision`、计算 `sha256(title \| body \| sorted_hashtags)` 并自动从 `pending_copy` 进入 `editing` | 通过 | `PASS [3/7]` |
| 双端过期 `expectedRevision` 保存触发 `409 DRAFT_REVISION_CONFLICT` 并持久提交 `conflict_backup` 版本 | 通过 | `PASS [4/7]`（严格通过 `DraftRevisionConflictErrorSchema` 校验且重查可完整读回冲突副本） |
| 手动不可变版本快照（`manual_checkpoint`）与单 `is_current=true` 约束 | 通过 | `PASS [5/7]` |
| 换账号复制选题（共享 `topicGroupId`、新账号快照、空白草稿与 `hasPrice=false`）及 30 天软删除隔离 | 通过 | `PASS [6/7]` |
| 401 未登录、403 CSRF 与跨用户读写/跨用户引用参考作品返回 `404 NOT_FOUND` | 通过 | `PASS [1/7]`、`PASS [7/7]` |
| 电脑端 `/tasks` 任务与草稿工作台（含 409 冲突并排处理、跨账号复制与同源 `/api/tasks*` 转发） | 通过 | [page.tsx](../../apps/web/src/app/tasks/page.tsx)、[TasksWorkbench.tsx](../../apps/web/src/components/TasksWorkbench.tsx)、[next.config.ts](../../apps/web/next.config.ts) |
| OpenAPI 3.1 收录全部 5 条 `/api/tasks*` 路径并声明 409 `DraftRevisionConflictErrorSchema` | 通过 | [openapi-check.ts](../../apps/api/src/openapi-check.ts)（实测 17 条路径与 12 个组件 Schema 通过） |

---

## 2. 变更文件清单（全部在 Issue #15 允许范围内）

- `packages/shared/src/contracts/tasks.ts`、`index.ts`、`tasks.test.ts`：任务、账号资料快照、锁定参考文摘要、草稿与版本快照 Zod 契约及单测
- `apps/api/src/tasks/service.ts`、`routes.ts`、`tasks.integration.ts`：任务管理、双层草稿乐观锁与冲突备份服务、8 条 OpenAPI 路由及 7 项 PG 16 实库集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`package.json`：挂载任务路由、`openapi-check` 路径校验与 `tasks:test` 脚本
- `apps/web/next.config.ts`、`src/app/tasks/page.tsx`、`src/components/TasksWorkbench.tsx`、`src/app/page.tsx`、`src/app/accounts/page.tsx`、`src/app/reference-posts/page.tsx`：同源 `/api/tasks*` 转发、电脑端任务/草稿编辑器与导航入口
- `package.json`、`.github/workflows/ci.yml`：根脚本与 CI 接入 `pnpm tasks:test`
- `docs/reports/P1B-03-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 11 passed (11), Tests 36 passed (36)
$ pnpm build -> 5/5 workspace projects Done (Next.js /tasks, /reference-posts, /accounts, /login compiled cleanly)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (17 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && docker compose down -v
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.
ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.
PASS [1/7]: /api/tasks enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/7]: Cross-account/cross-platform reference reuse, locked revision, and isolated account snapshot verified.
PASS [3/7]: Draft save incremented revision 1 -> 2, updated contentHash, and promoted to editing.
PASS [4/7]: Dual-device stale save returned 409 DRAFT_REVISION_CONFLICT and durably persisted conflict_backup.
PASS [5/7]: Immutable manual_checkpoint versions & single is_current invariant verified.
PASS [6/7]: Cross-account topic clone & soft delete exclusion verified.
PASS [7/7]: Cross-user isolation verified (404 on foreign task read/draft write and foreign referencePostId).
ALL 7 PG 16 TASKS & DRAFTS INTEGRATION CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移，严格复用 `P1A-04` 已冻结的 `tasks`、`task_copy_drafts`、`task_copy_versions` 表、跨账号参考复用复合外键 `fk_tasks_reference_post_owner` 及唯一当前版部分索引 `uq_task_copy_versions_current_task`。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 服务容器阶段追加自动执行 `pnpm tasks:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **范围边界**：模板版本管理与豆包指令渲染/批量回填按计划留待 `P1B-04`，内置文案检查/5% 查重与报价明细联动留待 `P1C-01` / `P1C-02`；Phase 0 外部依赖降级边界遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)。
- **回退位置**：基线提交为 `develop @ 8c6131c`；如需整体撤销，可基于 `develop @ 8c6131c` 恢复或对合并提交执行 `git revert`。
