# 任务执行报告 · P1B-01（Issue #11）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1B-01]` 手工账号资料管理与同昵称不同平台号隔离（GitHub Issue `#11`，<https://github.com/Misakall2/work-image/issues/11>） |
| **任务分支** | `feature/accounts-manual-006`（基于合并 PR `#10` 后的 `develop @ 79ed29e` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-11-27 |
| **基线回退 SHA** | `develop @ 79ed29e` |
| **当前状态** | 已完成本地全量检查与 PG 16 实库集成测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1B 首项业务能力（`P1B-01`）：电脑端手工新建、筛选查询与编辑装修工人/工长账号资料卡，严格以文本保存 `platform_account_code`（无损保留前导零与长数字）、允许同昵称不同号独立并存并高亮区分、按 `owner_user_id` 严格隔离，并抽取可复用的 Fastify 鉴权/CSRF 守卫供后续 `P1B`–`P1D` 模块复用。

| 验收项（来自 Issue #11 / PRD §3.2 & §7.1） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享账号 Zod 契约（含不含金额的 `QuotePresetSchema` 与文本编码） | 通过 | [accounts.ts](../../packages/shared/src/contracts/accounts.ts)、[accounts.test.ts](../../packages/shared/src/contracts/accounts.test.ts)（3 条单测全过） |
| 同昵称、不同前导零平台号（`0095270001` / `0095270002`）独立建号并清晰区分 | 通过 | `PASS [2/6]`（`apps/api/src/accounts/accounts.integration.ts`）与 [AccountsWorkbench.tsx](../../apps/web/src/components/AccountsWorkbench.tsx) |
| 重复 `(owner, platform, platform_account_code)` 建号或改号返回 `409 CONFLICT` | 通过 | `PASS [3/6]`、`PASS [5/6]` |
| `profileUrl` 自动维护 `bound` / `pending_profile` 及默认资料编辑 | 通过 | `PASS [2/6]`、`PASS [5/6]` |
| 关键词筛选（昵称/平台号/城市/工种）与发帖名单筛选 | 通过 | `PASS [4/6]` |
| 401 未登录拦截、403 CSRF 拦截与跨用户 404 隔离 | 通过 | `PASS [1/6]`、`PASS [6/6]` |
| 电脑端 `/accounts` 账号资料卡管理页与同源 `/api/accounts*` 转发 | 通过 | [page.tsx](../../apps/web/src/app/accounts/page.tsx)、[AccountsWorkbench.tsx](../../apps/web/src/components/AccountsWorkbench.tsx)、[next.config.ts](../../apps/web/next.config.ts) |
| OpenAPI 3.1 收录 `/api/accounts` 与 `/api/accounts/{accountId}` | 通过 | [openapi-check.ts](../../apps/api/src/openapi-check.ts)（实测 9 条路径与 12 个组件 Schema 通过） |

---

## 2. 变更文件清单（全部在 Issue #11 允许范围内）

- `packages/shared/src/contracts/accounts.ts`、`index.ts`、`accounts.test.ts`：账号资料卡、报价项目/单位预设（不含金额）、创建/更新/分页查询 Zod 契约与单测
- `apps/api/src/auth/guards.ts` 与 `apps/api/src/auth/plugin.ts`：抽取可复用的 `createAuthGuards`（`requireAuthenticatedSession`、`requireMutatingAuth`）
- `apps/api/src/accounts/service.ts`、`routes.ts`、`accounts.integration.ts`：`/api/accounts` 全量 CRUD 服务、4 条 OpenAPI 路由与 6 项 PostgreSQL 16 实库集成测试
- `apps/api/src/app.ts`、`openapi-check.ts`、`package.json`：挂载账号路由与 `accounts:test` 脚本
- `apps/web/next.config.ts`、`src/app/accounts/page.tsx`、`src/components/AccountsWorkbench.tsx`、`src/app/page.tsx`、`src/components/LoginForm.tsx`：同源 `/api/accounts*` 转发、电脑端账号资料卡管理页与导航入口
- `package.json`、`.github/workflows/ci.yml`：根脚本与 CI 接入 `pnpm accounts:test`
- `docs/reports/P1B-01-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 9 passed (9), Tests 29 passed (29)
$ pnpm build -> 5/5 workspace projects Done (Next.js /accounts & /login compiled cleanly)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (9 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && docker compose down -v
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
PASS [1/6]: /api/accounts enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/6]: Two same-nickname accounts with distinct leading-zero codes created & preserved cleanly.
PASS [3/6]: Duplicate platformAccountCode rejected with 409 CONFLICT.
PASS [4/6]: Account search by code/nickname & posting-list filter verified.
PASS [5/6]: Account profile update, bind status sync & 409 code conflict verified.
PASS [6/6]: Cross-user owner isolation verified (404 on cross-read/write, isolated uniqueness).
ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移，严格复用 `P1A-04` 已冻结的 `accounts` 表及 `UNIQUE(owner_user_id, platform, platform_account_code)` 约束。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 容器阶段追加自动执行 `pnpm accounts:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **范围边界**：Excel/CSV 批量导入与自动主页匹配按计划留待 `P2A-01`，参考作品与修订留待 `P1B-02`；Phase 0 外部依赖边界遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)。
- **回退位置**：基线提交为 `develop @ 79ed29e`；如需整体撤销，可基于 `develop @ 79ed29e` 恢复或对合并提交执行 `git revert`。
