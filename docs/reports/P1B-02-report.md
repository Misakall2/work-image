# 任务执行报告 · P1B-02（Issue #13）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1B-02]` 参考作品人工收录与不可变正文修订历史（GitHub Issue `#13`，<https://github.com/Misakall2/work-image/issues/13>） |
| **任务分支** | `feature/reference-posts-007`（基于合并 PR `#12` 后的 `develop @ fdfee19` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-11-27 |
| **基线回退 SHA** | `develop @ fdfee19` |
| **当前状态** | 已完成本地全量静态检查、构建与 PG 16 实库集成测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1B 第二项核心业务能力（`P1B-02`）：参考作品人工收录与不可变正文修订闭环（`reference_posts` + `reference_post_revisions`）。运营者可为自有来源账号人工收录参考作品（支持带正文直接生成 `v1`，或先建条占位标记 `missing` 后补录正文），每次补录或校对正文均在事务行锁内追加带 `SHA-256` 哈希的不可变修订版本并更新 `current_revision_id`，严格按 `owner_user_id` 隔离，为后续跨账号/跨平台任务引用与 5% 查重提供永久可复现的参考基准。

| 验收项（来自 Issue #13 / PRD §1 & §3.3 / 技术架构 §2.1B & §3.2B） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享参考作品与不可变修订 Zod 契约及单测 | 通过 | [reference-posts.ts](../../packages/shared/src/contracts/reference-posts.ts)、[reference-posts.test.ts](../../packages/shared/src/contracts/reference-posts.test.ts)（4 条单测全过） |
| 带正文人工收录在单事务内生成 `v1`、`content_hash`（SHA-256）、回填 `currentRevisionId` 并按 `Asia/Shanghai` 转换 `publishedDateBj` | 通过 | `PASS [2/6]`（[reference-posts.integration.ts](../../apps/api/src/reference-posts/reference-posts.integration.ts)） |
| 缺正文建条（`missing`）-> 首次补录（`manual_fill`, `v1`）-> 二次校对（`manual_edit`, `v2`）完整保留历史正文与哈希不可篡改 | 通过 | `PASS [3/6]` |
| 同 `(owner, platform, accountId, platformPostId)` 重复收录返回 `409 CONFLICT` | 通过 | `PASS [4/6]` |
| 按 `accountId`、`bodyFetchStatus`、`platform`、`sourceType` 与关键词筛选查询 | 通过 | `PASS [5/6]` |
| 401 未登录拦截、403 CSRF 拦截与跨用户读写/盗用他人 `accountId` 返回 `404 NOT_FOUND` | 通过 | `PASS [1/6]`、`PASS [6/6]` |
| 电脑端 `/reference-posts` 参考作品库页面与同源 `/api/reference-posts*` 转发 | 通过 | [page.tsx](../../apps/web/src/app/reference-posts/page.tsx)、[ReferencePostsWorkbench.tsx](../../apps/web/src/components/ReferencePostsWorkbench.tsx)、[next.config.ts](../../apps/web/next.config.ts) |
| OpenAPI 3.1 收录 `/api/reference-posts`、`/{postId}`、`/{postId}/revisions` | 通过 | [openapi-check.ts](../../apps/api/src/openapi-check.ts)（实测 12 条路径与 12 个组件 Schema 通过） |

---

## 2. 变更文件清单（全部在 Issue #13 允许范围内）

- `packages/shared/src/contracts/reference-posts.ts`、`index.ts`、`reference-posts.test.ts`：参考作品与不可变修订历史 Zod 契约、分页查询与单测
- `apps/api/src/reference-posts/service.ts`、`routes.ts`、`reference-posts.integration.ts`：参考作品人工收录、事务行锁追加修订服务、4 条 OpenAPI 路由与 6 项 PG 16 实库集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`package.json`：挂载参考作品路由、`openapi-check` 路径校验与 `reference-posts:test` 脚本
- `apps/web/next.config.ts`、`src/app/reference-posts/page.tsx`、`src/components/ReferencePostsWorkbench.tsx`、`src/app/page.tsx`、`src/app/accounts/page.tsx`：同源 `/api/reference-posts*` 转发、电脑端参考作品库与不可变修订历史界面及导航入口
- `package.json`、`.github/workflows/ci.yml`：根脚本与 CI 接入 `pnpm reference-posts:test`
- `docs/reports/P1B-02-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 10 passed (10), Tests 33 passed (33)
$ pnpm build -> 5/5 workspace projects Done (Next.js /reference-posts, /accounts, /login compiled cleanly)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (12 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && docker compose down -v
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.
PASS [1/6]: /api/reference-posts enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/6]: Manual ingest with body creates v1 revision, links currentRevisionId, and converts publishedDateBj in Asia/Shanghai.
PASS [3/6]: Missing body -> manual_fill (v1) -> manual_edit (v2) preserves immutable revision history & hashes.
PASS [4/6]: Duplicate platformPostId under same account rejected with 409 CONFLICT.
PASS [5/6]: List filtering by accountId, bodyFetchStatus, and keyword verified.
PASS [6/6]: Cross-user owner isolation verified (404 on cross-read, cross-revision, and foreign accountId).
ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移，严格复用 `P1A-04` 已冻结的 `reference_posts`、`reference_post_revisions` 表、四列唯一键 `uq_reference_posts_owner_platform_account_post` 及延迟回指复合外键 `fk_reference_posts_current_revision`。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 服务容器阶段追加自动执行 `pnpm reference-posts:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **范围边界**：自动巡查适配器、指标快照（`post_metric_snapshots`）与推荐算法按计划留待 `P2B`，任务草稿、模板版本与 5% 查重留待 `P1B-03` / `P1B-04`；Phase 0 外部依赖降级边界遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)。
- **回退位置**：基线提交为 `develop @ fdfee19`；如需整体撤销，可基于 `develop @ fdfee19` 恢复或对合并提交执行 `git revert`。
