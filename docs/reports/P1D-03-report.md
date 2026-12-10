# 任务执行报告 · P1D-03（Issue #33）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1D-03]` 手机取稿页（`/m`）、待发分组列表与电脑同版发布包 ZIP 导出（全栈）（GitHub Issue `#33`，<https://github.com/Misakall2/work-image/issues/33>） |
| **任务分支** | `feature/claim-bundle-017`（基于合并 PR `#32` 后的 `develop @ f033108` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-07 |
| **基线回退 SHA** | `develop @ f033108` |
| **当前状态** | 已完成全栈实现、本地全量静态检查、单测、构建、OpenAPI 校验（59 paths / 12 schemas）与 13 套 PG 16 / `pg-boss` 真实集成回归测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1D 第三项核心任务包（`P1D-03`：手机取稿与发布包，全栈），保障手机与电脑拿到**完全同一版本的纯净发布文案、按序原图与一致顺序**，且所有取稿与整包下载入口均统一受 `ClaimGuard` 守卫保护。

| 验收项（来自 Issue #33 / PRD §3.6 & §7.1 / 技术架构 §2.2 & §2.3 / ADR-0001） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享待发列表与发布包契约（`ReadyReleaseListQuerySchema`、`ReadyReleaseItemSchema`、`ReadyReleaseListResponseSchema`、`bundleDownloadPath`） | 通过 | [claims.ts](../../packages/shared/src/contracts/claims.ts)、[claims.test.ts](../../packages/shared/src/contracts/claims.test.ts)（3 条单测全过） |
| 待发定稿列表 API（`GET /api/claims/ready`）：`mobile` 设备强制按服务端 `devices.phone_group_id` 隔离（忽略伪造 query 参数），`pc` 设备展示全部本人账号待发定稿并标明 `needsDailyPriceConfirm` | 通过 | [claim-guard.ts](../../apps/api/src/claims/claim-guard.ts)、[routes.ts](../../apps/api/src/claims/routes.ts)、`claims:test` `PASS [10/12]` |
| 无损 PKZIP 打包器（UTF-8 EFS `0x0800` 中文文件名 + Store method 0 + CRC32 校验）与 `GET /api/releases/:releaseId/bundle.zip` | 通过 | [zip-store.ts](../../apps/api/src/claims/zip-store.ts)、[zip-store.test.ts](../../apps/api/src/claims/zip-store.test.ts)（1 条单测）、`claims:test` `PASS [11/12]` |
| 纯净发布包内容与 `ClaimGuard` 一致性：`bundle.zip` 仅含 `文案.txt`（不含内部审核/修订备注）与按序无损原图（`01-cover.png` 等），并统一执行 `403` / `409 RELEASE_SUSPENDED & RELEASE_SUPERSEDED` / `428 PRICE_CONFIRM_REQUIRED` | 通过 | `claims:test` `PASS [11/12]`、`PASS [12/12]`（[claims.integration.ts](../../apps/api/src/claims/claims.integration.ts)） |
| 手机取稿与发布包前端页（`/m`）：醒目展示昵称、平台账号号（小红书号）、定稿版本与定稿日期；分项复制标题/正文/带话题正文（含手动复制降级文本框）；按序原图预览与单张查看/保存；一键下载 `.zip`；完整响应 `428` 跨日核价弹窗与 `409` / `403` 熔断提示 | 通过 | [page.tsx](../../apps/web/src/app/m/page.tsx)、[MobileClaimWorkbench.tsx](../../apps/web/src/components/MobileClaimWorkbench.tsx)、`apps/web` `next build` 通过（`/m` 4.43 kB） |
| OpenAPI 3.1.0 契约校验（59 条路径、12 个组件 Schema） | 通过 | `pnpm openapi:check` |

---

## 2. 变更文件清单（全部在 Issue #33 允许范围内）

- `packages/shared/src/contracts/claims.ts`、`claims.test.ts`：新增待发列表查询/条目/响应契约、发布包下载路径字段及单测
- `apps/api/src/claims/zip-store.ts`、`zip-store.test.ts`：零外部依赖无损 PKZIP 打包与校验工具及单测
- `apps/api/src/claims/claim-guard.ts`、`routes.ts`、`claims.integration.ts`、`apps/api/src/openapi-check.ts`：新增 `listReadyReleases`、`buildReleaseBundleZip`、`GET /api/claims/ready`、`GET /api/releases/:releaseId/bundle.zip`、OpenAPI 59 路径校验及 12 项 PG 16 集成测试
- `apps/web/src/app/m/page.tsx`、`apps/web/src/components/MobileClaimWorkbench.tsx`、`apps/web/src/app/page.tsx`、`apps/web/src/app/review/page.tsx`：手机/电脑同版取稿页 `/m` 与首页/审核页导航入口
- `docs/reports/P1D-03-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 25 passed (25), Tests 68 passed (68)
$ pnpm build -> 5/5 workspace projects Done (exit 0, Next.js /m 4.43 kB)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (59 paths, 12 component schemas).
$ pnpm worker:relay:test -> ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.

$ docker compose up -d --wait postgres && DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" sh -c 'pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test && pnpm images:test && pnpm reviews:test && pnpm claims:test && pnpm worker:queue:test && pnpm worker:compose:test'
PASS [1/12]–PASS [9/12]: P1D-02 ClaimGuard auth, group isolation, device revocation, Beijing midnight 428 & 409 PASSED.
PASS [10/12]: /api/claims/ready enforced server-side phoneGroupId for mobile (ignoring spoofed query) and showed all owned groups on PC.
PASS [11/12]: /api/releases/:id/bundle.zip packed clean 文案.txt + lossless 01-cover.png with zero internal notes.
PASS [12/12]: bundle.zip enforced full ClaimGuard (409 RELEASE_SUPERSEDED, 403 wrong mobile group, 428 cross-day price).
ALL 12 PG 16 CLAIMGUARD, READY LIST & RELEASE BUNDLE CHECKS PASSED.

ALL 13 PG 16 / PG-BOSS INTEGRATION SUITES PASSED (0 failures), docker compose down -v clean.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增 SQL 迁移，无新增第三方 npm 依赖（ZIP 打包使用零依赖无损 Store 实现）。
- **CI 变更**：复用现有 `pnpm claims:test`、`pnpm test`、`pnpm build`、`pnpm openapi:check` 门禁，无需改动 workflow 文件。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 未实测声明（ADR-0001）**：`/m` 页面默认保障 HTTPS 单张按序原图查看/保存 + 一键/手动复制文案；真实发布手机浏览器剪贴板权限、系统相册多图分享顺序与压缩情况仍待运营者真机完成 `P0-04` 实测，本 PR 不对其做已验证声明。
- **范围边界**：手动标记「已发布」、后补平台作品链接与历史旧版本（V1 漏点确认）归属按计划留待下一任务包 `P1D-04`。
- **回退位置**：基线提交为 `develop @ f033108`；如需整体撤销，可基于 `develop @ f033108` 恢复或对合并提交执行 `git revert`。
