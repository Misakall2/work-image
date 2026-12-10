# 任务执行报告 · P1A-05（Issue #9）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1A-05]` 认证安全：Argon2id 登录、Cookie Session、Synchronizer CSRF、Origin 校验与限流（GitHub Issue `#9`，<https://github.com/Misakall2/work-image/issues/9>） |
| **任务分支** | `feature/auth-session-005`（基于合并 PR `#8` 后的 `develop @ d3f53d8` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-11-27 |
| **基线回退 SHA** | `develop @ d3f53d8` |
| **当前状态** | 已完成本地全量门禁与 PostgreSQL 16 认证安全集成测试，待远程 CI 校验与审核合并 |

---

## 1. 任务目标与验收核对

完成 Phase 1A 最后一块安全与登录基线：落地 `argon2id` 密码校验、与长期物理设备（`devices`）分离的可轮换 HttpOnly Cookie Session（`user_sessions`）、Synchronizer Token CSRF（无非 HttpOnly CSRF Cookie）、严格 `Origin`/`Referer` 白名单、登录 IP + 用户名双维度指数退避限流、电脑端设备吊销级联失效及电脑端 `/login` 登录页。

| 验收项（来自 Issue #9 / 技术方案 §2.2） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| Argon2id 密码哈希与校验（运营者初始化脚本 + API 登录） | 通过 | [password.ts](../../apps/api/src/auth/password.ts)、[seed-operator.ts](../../packages/db/src/seed-operator.ts)（实测 `$argon2id$` 哈希与 `db:seed:operator` 成功） |
| 登录签发 `HttpOnly; SameSite=Lax; Path=/` Cookie 且库中仅存令牌哈希 | 通过 | `PASS [2/7]`（核对 `Set-Cookie` 属性及 `user_sessions` 不存明文会话/CSRF 令牌） |
| `GET /api/auth/me` 多标签页同令牌与滑动续期不改 `csrf_epoch`/`csrf_token_hash` | 通过 | `PASS [3/7]`（推进时钟 +1 天实测 `idle_expires_at` 延长且 `csrf_epoch` 与 `csrf_token_hash` 不变） |
| 严格 `Origin`/`Referer` 校验与 `X-CSRF-Token` `timingSafeEqual` 比对 | 通过 | `PASS [1/7]`、`PASS [4/7]`（非法 Origin 与篡改 `X-CSRF-Token` 均返回 `403 CSRF_INVALID`） |
| 修改密码轮换会话/CSRF 并吊销旧会话 | 通过 | `PASS [5/7]`（旧 Cookie 访问返回 `401 UNAUTHORIZED`） |
| 电脑端吊销设备级联失效会话并写审计日志 | 通过 | `PASS [6/7]`（被吊销设备再请求返回 `403 DEVICE_REVOKED`，`requiresRelogin: true`） |
| 登录 IP + 用户名双维度限流与指数退避 | 通过 | `PASS [7/7]` + [auth-primitives.test.ts](../../apps/api/src/auth/auth-primitives.test.ts)（5 次失败后返回 `429 RATE_LIMITED` + `Retry-After`） |
| 电脑端 `/login` 页面与同源 `/api/auth/*` 转发（仅内存保存 `csrfToken`） | 通过 | [page.tsx](../../apps/web/src/app/login/page.tsx)、[LoginForm.tsx](../../apps/web/src/components/LoginForm.tsx)、[next.config.ts](../../apps/web/next.config.ts) |
| OpenAPI 3.1 自动收录全部 5 条 `/api/auth/*` 路径 | 通过 | [openapi-check.ts](../../apps/api/src/openapi-check.ts)（实测 7 条路径与 12 个组件 Schema 全量通过） |

---

## 2. 变更文件清单（全部在 Issue #9 允许范围内）

- `packages/shared/src/contracts/auth.ts` 与 `packages/shared/src/contracts/index.ts`：登录、会话响应、退出、改密、吊销设备 Zod 契约
- `packages/db/src/seed-operator.ts` 与 `packages/db/package.json`：环境变量驱动的 Argon2id 运营者初始化脚本（`pnpm db:seed:operator`）
- `apps/api/src/auth/password.ts`、`csrf.ts`、`rate-limit.ts`、`service.ts`、`plugin.ts`：Argon2id、Synchronizer CSRF、Origin 校验、双维度限流、认证事务服务与 Fastify 路由插件
- `apps/api/src/auth/auth-primitives.test.ts` 与 `apps/api/src/auth/auth.integration.ts`：原语单测与 7 项 PostgreSQL 16 实库认证安全集成测试
- `apps/api/src/env.ts`、`app.ts`、`server.ts`、`openapi-check.ts`、`package.json`：接入 `@fastify/cookie`、`@node-rs/argon2`、`drizzle-orm` 及认证配置加载
- `apps/web/next.config.ts`、`src/app/login/page.tsx`、`src/components/LoginForm.tsx`、`src/app/page.tsx`：同源 `/api/auth/*` 转发、电脑端登录页（仅 React 内存态保存 `csrfToken`）与首页入口
- `package.json`、`pnpm-lock.yaml`、`.github/workflows/ci.yml`：新增 `auth:test`、`db:seed:operator` 根脚本并在 CI 中接入 PostgreSQL 16 `pnpm auth:test`
- `docs/reports/P1A-05-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 8 passed (8), Tests 26 passed (26)
$ pnpm build -> 5/5 workspace projects Done (Next.js /login & /api/health compiled cleanly)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (7 paths, 12 component schemas).

$ docker compose up -d --wait postgres && pnpm db:migrate:test && pnpm auth:test && pnpm db:seed:operator && docker compose down -v
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
PASS [1/7]: Login with disallowed Origin rejected with 403 CSRF_INVALID.
PASS [2/7]: Argon2id login issued HttpOnly SameSite=Lax cookie + csrfToken with hash-only DB storage.
PASS [3/7]: GET /api/auth/me preserved multi-tab CSRF token and slid idle expiry without altering csrf_epoch.
PASS [4/7]: Mutating request with invalid X-CSRF-Token rejected with 403 CSRF_INVALID.
PASS [5/7]: Password change rotated session & CSRF tokens and revoked previous session.
PASS [6/7]: Device revocation cascaded session invalidation (403 DEVICE_REVOKED) & logout verified.
PASS [7/7]: Login brute-force limiter enforced 429 RATE_LIMITED with Retry-After.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
OK: Created operator user "demo_op".
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移，严格复用 `P1A-04` 已验证的 `users`、`devices`、`user_sessions`、`device_group_audit_logs` 四张表，未改动已推送的历史迁移。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 在 PG 16 服务容器阶段追加运行 `pnpm auth:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 边界维持不变**：遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，未虚标外部能力。
- **Phase 1A 里程碑收口**：本 PR 合并到 `develop` 后，Phase 1A（`P1A-01` ~ `P1A-05`）全部准出条件达成（空库迁移、OpenAPI 单一事实源、API/Worker/Web 底座与电脑端登录页安全闭环），可正式进入 **Phase 1B（`P1B-01` 手工账号资料卡）**。
- **回退位置**：基线提交为 `develop @ d3f53d8`；如需整体撤销，可基于 `develop @ d3f53d8` 恢复或对合并提交执行 `git revert`。
