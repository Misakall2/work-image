# 任务执行报告 · P1D-04（Issue #35）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1D-04]` 发布确认、作品链接后补与历史旧版本归属（全栈）（GitHub Issue `#35`，<https://github.com/Misakall2/work-image/issues/35>） |
| **任务分支** | `feature/publish-confirm-018`（基于合并 PR `#34` 后的 `develop @ 3130d1e` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-08 |
| **基线回退 SHA** | `develop @ 3130d1e` |
| **当前状态** | 已完成全栈实现、本地全量静态检查、单测、构建、OpenAPI 校验（63 paths / 12 schemas）与 14 套 PG 16 / `pg-boss` 真实集成回归测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1D 最后一项功能开发任务包（`P1D-04`：发布确认与历史版本归属，全栈），完整落地 PRD §3.6 / §7.1 与技术架构 §2.3 规定的手动发布确认、后补平台作品链接与独立平台发布时间、重复确认幂等更新、全库单帖唯一归属，以及「V1 已发漏记 + V2 已定稿」场景下的历史旧版本精确归属。

| 验收项（来自 Issue #35 / PRD §3.6 & §7.1 / 技术架构 §2.3） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享发布确认与领取历史 Zod 契约（`ConfirmPublishRequestSchema`、`UpdatePublishRecordRequestSchema`、`PublishRecordSummarySchema`、`ClaimHistoryReleaseItemSchema`） | 通过 | [publish-records.ts](../../packages/shared/src/contracts/publish-records.ts)、[publish-records.test.ts](../../packages/shared/src/contracts/publish-records.test.ts)（2 条单测全过） |
| 手动确认已发布（`POST /api/releases/:releaseId/publish`）：仅人工显式确认（绝不自动发布），标记 `published`/`completed` 并立即从手机和电脑待发列表移除 | 通过 | [service.ts](../../apps/api/src/publish/service.ts)、[routes.ts](../../apps/api/src/publish/routes.ts)、`publish:test` `PASS [1/8]`–`PASS [2/8]` |
| 重复确认幂等更新与时间解耦：同 Release 重复确认原地更新同一条 `publish_records`（`reused: true`），独立保存 `platform_published_at` 与 `confirmed_at`，按平台发布时间归属 `effectivePublishDateBj` | 通过 | `publish:test` `PASS [3/8]`（[publish.integration.ts](../../apps/api/src/publish/publish.integration.ts)） |
| 作品链接后补与全库单帖唯一约束：`PATCH /api/publish-records/:recordId` 自动提取小红书/抖音作品 ID，跨任务复用同一 `(platform, platform_post_id)` 拦截返回 `409 CONFLICT` | 通过 | `publish:test` `PASS [4/8]` |
| 历史旧版本归属（`V1 漏点 + V2 active`）：允许对 `was_ever_claimable = true` 的历史 V1 登记发布，准确绑定 `release_id = V1` 并按选项处置 V2（`supersede_and_complete` / `keep_active`）；禁止用 V2 覆盖既有 V1 主发布记录（`409 CONFLICT`） | 通过 | `publish:test` `PASS [5/8]`、`PASS [6/8]` |
| 手机分组服务端强隔离与跨用户 404/401/403 隔离：`GET /api/publish-records` 与 `GET /api/claims/history` 对 `mobile` 设备严格锁定服务端 `devices.phone_group_id` | 通过 | `publish:test` `PASS [1/8]`、`PASS [7/8]`、`PASS [8/8]` |
| Web `/m` 集成：待发详情页新增「标记已发布（含可选链接与平台发布时间）」；新增「历史版本与已发布记录」标签页支持历史 V1 归属（含 V2 处置选择）与行内后补作品链接 | 通过 | [MobileClaimWorkbench.tsx](../../apps/web/src/components/MobileClaimWorkbench.tsx)、[page.tsx](../../apps/web/src/app/m/page.tsx)、`apps/web` `next build`（`/m` 6.4 kB） |
| OpenAPI 3.1.0 契约校验（63 条路径、12 个组件 Schema） | 通过 | `pnpm openapi:check` |

---

## 2. 变更文件清单（全部在 Issue #35 允许范围内）

- `packages/shared/src/contracts/publish-records.ts`、`publish-records.test.ts`、`index.ts`：发布确认、后补链接、已发布列表与曾可领取历史列表 Zod 契约及单测
- `apps/api/src/publish/service.ts`、`routes.ts`、`publish.integration.ts`：发布确认服务、URL 作品 ID 提取、三条唯一约束保护、历史 V1 归属与 V2 处置、4 条 REST 路由与 8 项 PG 16 集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`apps/api/package.json`、`package.json`、`.github/workflows/ci.yml`：挂载发布路由、扩展 OpenAPI 路径校验至 63 条并接入 `pnpm publish:test` CI 门禁
- `apps/web/src/components/MobileClaimWorkbench.tsx`、`apps/web/src/app/m/page.tsx`：集成手动发布确认卡片、历史版本与已发布记录标签页、旧版 V1 归属及行内补链交互
- `docs/reports/P1D-04-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 26 passed (26), Tests 70 passed (70)
$ pnpm build -> 5/5 workspace projects Done (exit 0, Next.js /m 6.4 kB)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (63 paths, 12 component schemas).
$ pnpm worker:relay:test -> ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.

$ docker compose up -d --wait postgres && DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" sh -c 'pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test && pnpm images:test && pnpm reviews:test && pnpm claims:test && pnpm publish:test && pnpm worker:queue:test && pnpm worker:compose:test'
PASS [1/8]: /api/releases/:id/publish enforces 401, 403 CSRF_INVALID, and 403 mobile phone-group isolation.
PASS [2/8]: Manual publish marked t1 completed/published and immediately removed it from ready list.
PASS [3/8]: Duplicate confirm on same release updated single record idempotently and separated platformPublishedAt (2026-12-06) from confirmedAt.
PASS [4/8]: PATCH backfill updated post ID and enforced global (platform, platform_post_id) uniqueness (409).
PASS [5/8]: Confirmed missed historical V1 release (releaseNo=1) accurately and closed newer active V2.
PASS [6/8]: Attempting to publish V2 on task already attributed to V1 blocked with 409 CONFLICT.
PASS [7/8]: /api/publish-records and /api/claims/history returned accurate V1/V2 history with mobile phone-group isolation.
PASS [8/8]: Cross-user isolation verified (404 on foreign publish confirmation & record backfill).
ALL 8 PG 16 PUBLISH CONFIRMATION & HISTORICAL ATTRIBUTION CHECKS PASSED.

ALL 14 PG 16 / PG-BOSS INTEGRATION SUITES PASSED (0 failures), docker compose down -v clean.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增 SQL 迁移；直接复用 `0000` / `0001` 中 `publish_records`（含 `uq_publish_records_release`、`uq_publish_records_platform_post`、`uq_publish_records_primary_task_platform` 三条唯一约束）与 `tasks.latest_published_release_id` 复合外键。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 追加 `pnpm publish:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 未实测声明（ADR-0001）**：系统严禁自动发布小红书或抖音，所有发布记录均需人工确认；真实发布手机操作体验（`P0-04`）、线上生图中转（`P0-01`/`P0-02`）与巡查自动匹配漏发（`P2B-05`）仍按计划分别留待现场联调与 Phase 2。
- **下一里程碑**：合并本 PR 后即完成 Phase 1 全部开发任务包（`P1A-01` 至 `P1D-04`），下一步进入 **`P1-GATE`（第一批验收与 `v0.1.0-phase1` 里程碑准出评审）**。
- **回退位置**：基线提交为 `develop @ 3130d1e`；如需整体撤销，可基于 `develop @ 3130d1e` 恢复或对合并提交执行 `git revert`。
