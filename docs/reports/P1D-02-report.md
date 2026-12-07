# 任务执行报告 · P1D-02（Issue #31）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1D-02]` ClaimGuard 统一领取守卫、设备分组隔离、修订熔断与跨日含价确认（GitHub Issue `#31`，<https://github.com/Misakall2/work-image/issues/31>） |
| **任务分支** | `feature/claim-guard-016`（基于合并 PR `#30` 后的 `develop @ d556c80` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-05 |
| **基线回退 SHA** | `develop @ d556c80` |
| **当前状态** | 已完成本地全量静态检查、单测、构建、OpenAPI 校验（57 paths / 12 schemas）与 13 套 PG 16 / `pg-boss` 真实集成回归测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1D 第二项核心任务包（`P1D-02`：ClaimGuard 与跨日核价），在所有定稿领取入口统一落地设备吊销、服务端手机分组强隔离、修订熔断（`409 RELEASE_SUSPENDED` / `RELEASE_SUPERSEDED`）与北京时间跨日含价确认（`428 PRICE_CONFIRM_REQUIRED`）。

| 验收项（来自 Issue #31 / 技术架构 §2.2 & §2.3 & §2.9 / PRD §3.6 & §7.1） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享领取与跨日核价契约（`ConfirmDailyPriceRequestSchema`、`ReleaseClaimCheckResponseSchema`、`ReleaseClaimCopyResponseSchema`） | 通过 | [claims.ts](../../packages/shared/src/contracts/claims.ts)、[claims.test.ts](../../packages/shared/src/contracts/claims.test.ts)（2 条单测全过） |
| 设备吊销级联拦截：吊销手机设备后立即返回冻结 `403 DEVICE_REVOKED { requiresRelogin: true }` | 通过 | `claims:test` `PASS [4/9]`（[claims.integration.ts](../../apps/api/src/claims/claims.integration.ts)） |
| 手机分组服务端强隔离：仅使用服务端 `devices.phone_group_id` 校验账号归属，跨组访问全部 4 条领取/确认入口均返回 `403 FORBIDDEN` | 通过 | [claim-guard.ts](../../apps/api/src/claims/claim-guard.ts)、`claims:test` `PASS [3/9]` |
| 北京时间跨日含价确认：`has_price = true && today_bj > approved_date_bj` 时在校验/文案/原图全部入口返回冻结 `428 PRICE_CONFIRM_REQUIRED`（含规范化 `quoteSnapshot`）；无价稿与当日定稿免确认直接放行 | 通过 | `claims:test` `PASS [2/9]`、`PASS [5/9]` |
| 同日跨设备复用与次日复检：单端确认一次后幂等返回 `reused: true`，当日电脑与同组手机全端复用，进入下一北京自然日自动重新触发 `428` | 通过 | `claims:test` `PASS [6/9]` |
| 修订熔断与新版替代：电脑发起修订立即阻断旧版全部入口返回冻结 `409 RELEASE_SUSPENDED`（`canArchiveOldRelease: true`）；新版 V2 定稿后访问 V1 返回冻结 `409 RELEASE_SUPERSEDED`（指向 `activeReleaseId = V2`） | 通过 | `claims:test` `PASS [7/9]`、`PASS [8/9]` |
| 跨用户 404/401/403 隔离与 OpenAPI 3.1.0 契约校验（57 条路径、12 个组件 Schema） | 通过 | `claims:test` `PASS [1/9]`、`PASS [9/9]`、`pnpm openapi:check` |

---

## 2. 变更文件清单（全部在 Issue #31 允许范围内）

- `packages/shared/src/contracts/claims.ts`、`claims.test.ts`、`index.ts`：领取校验、跨日核价确认与纯净发布文案/资产描述符 Zod 契约与单测
- `apps/api/src/claims/claim-guard.ts`、`routes.ts`、`claims.integration.ts`：`ClaimGuardService` 统一守卫、4 条受保护 REST 路由（`/claim-check`、`/confirm-daily-price`、`/copy`、`/assets/:assetId/content`）与 9 项 PG 16 集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`apps/api/package.json`、`package.json`、`.github/workflows/ci.yml`：挂载 `ClaimGuard` 路由、扩展 OpenAPI 校验至 57 条路径并接入 `pnpm claims:test` CI 门禁
- `docs/reports/P1D-02-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 24 passed (24), Tests 66 passed (66)
$ pnpm build -> 5/5 workspace projects Done (exit 0)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (57 paths, 12 component schemas).
$ pnpm worker:relay:test -> ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.

$ docker compose up -d --wait postgres && DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" sh -c 'pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test && pnpm images:test && pnpm reviews:test && pnpm claims:test && pnpm worker:queue:test && pnpm worker:compose:test'
PASS [1/9]: Claim endpoints enforce 401 session auth and 403 CSRF_INVALID.
PASS [2/9]: Same-day priced release passed ClaimGuard on Mobile A1 (claim-check, copy, private original image).
PASS [3/9]: Mobile phone-group isolation strictly blocked Mobile B1 (403) across all claim & confirm endpoints.
PASS [4/9]: Revoked Mobile A1 immediately blocked with frozen 403 DEVICE_REVOKED.
PASS [5/9]: Crossing Beijing midnight enforced 428 PRICE_CONFIRM_REQUIRED on priced release (all 3 endpoints) while allowing unpriced release.
PASS [6/9]: Daily price confirmation is idempotent, shared across devices on same Beijing day, and re-prompts on next Beijing day.
PASS [7/9]: Starting revision immediately triggered frozen 409 RELEASE_SUSPENDED across check, copy, and image proxy.
PASS [8/9]: Old V1 returned frozen 409 RELEASE_SUPERSEDED pointing to V2 while V2 claimed cleanly.
PASS [9/9]: Cross-user isolation verified (404 on foreign release claim).
ALL 9 PG 16 CLAIMGUARD & CROSS-DAY PRICE CONFIRMATION CHECKS PASSED.

ALL 13 PG 16 / PG-BOSS INTEGRATION SUITES PASSED (0 failures), docker compose down -v clean.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增 SQL 迁移；直接复用 `0000` / `0001` 中 `release_daily_price_confirmations`（含 `uq_release_daily_price_confirm_release_date` 复合唯一键）、`devices`（`phone_group_id` / `revoked_at`）、`task_releases` 与 `release_assets`。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 追加 `pnpm claims:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 未实测声明（ADR-0001）**：真实发布手机浏览器剪贴板、系统多图保存与相册清晰度仍待 `P0-04` 实测；本任务聚焦后端统一守卫契约与服务端强制校验，不对未实测手机端浏览器特性做已验证声明。
- **范围边界**：手机取稿前端 `/m/*` 与电脑发布包 ZIP 导出按计划留待下一任务包 `P1D-03`；发布确认与历史旧版本归属留待 `P1D-04`。
- **回退位置**：基线提交为 `develop @ d556c80`；如需整体撤销，可基于 `develop @ d556c80` 恢复或对合并提交执行 `git revert`。
