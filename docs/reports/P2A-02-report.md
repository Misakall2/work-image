# P2A-02 执行报告：手机分组管理、一次性绑定码原子消费与设备审计

> 任务编号：`P2A-02`（Phase 2A 第二个任务包）
> 关联 Issue：`#41`
> 任务分支：`feature/phone-groups-devices-021`
> 基线提交：`develop @ 598aa47`
> 完成日期：2026-12-08

---

## 1. 交付目标与安全规则落实

对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md) 第 3.6 / 7.1 节、[技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 2.2 / 3.2 节）与 [详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.1 节，本任务包完整落地了以下能力：

1. **手机分组管理与账号归属**（`GET/POST /api/phone-groups`、`PATCH/DELETE /api/phone-groups/:phoneGroupId`）：
   - 仅允许 **PC 端设备** 创建、编辑、分配账号或删除手机分组；手机端调用一律返回 `403 FORBIDDEN`；
   - 同运营者下分组名唯一（`409 CONFLICT`），分配账号严格校验归属当前 `owner_user_id`；存在设备或绑定码审计历史引用的分组禁止物理删除，保护审计链完整。
2. **10 分钟一次性绑定码签发**（`POST /api/phone-groups/:phoneGroupId/bind-tokens`）：
   - 仅 PC 端可签发，采用 `crypto.randomBytes(18).toString("base64url")`（144 bit ≥ 128 bit 熵要求），**数据库仅存 SHA-256 哈希**，明文 `bindCode` 与 `/m?bindCode=...` 快捷链接仅在签发响应返回一次，严禁落库或写入日志；有效期严格 10 分钟。
3. **手机端原子绑组 / 重绑与防爆破限流**（`POST /api/devices/bind`）：
   - 强制校验同源 `Origin/Referer` 白名单；
   - 新增 `BindCodeRateLimiter` 按 IP 执行 **每 10 分钟最多 5 次尝试** 限流（第 6 次返回 `429 RATE_LIMITED` + `Retry-After`）；
   - 在 PostgreSQL 事务内使用 **`SELECT ... FOR UPDATE`** 行锁原子锁定 `device_bind_tokens` 行，严格核验 `owner_user_id`、`consumed_at IS NULL` 与 `expires_at > NOW()`，先标记消费再执行 `bind`（新建手机设备）或 `rebind`（重绑当前活跃手机至新分组），同事务写入不可变 `device_group_audit_logs` 并**强制轮换 `user_sessions` 与 `csrfToken`**（旧会话即刻吊销）。
4. **设备清单、吊销与设备审计日志**（`GET /api/devices`、`POST /api/devices/:deviceId/revoke`、`GET /api/devices/audit-logs`）：
   - PC 端一键吊销指定手机设备，同事务置 `devices.revoked_at`、级联吊销该设备全部活跃 `user_sessions` 并追加 `revoke` 审计日志；被吊销手机访问任何接口立即返回冻结契约 `403 DEVICE_REVOKED`。
5. **PC 端与移动端界面闭环**：
   - 新增 PC 端 `/devices` 管理页（[DevicesWorkbench.tsx](../../apps/web/src/components/DevicesWorkbench.tsx)）与首页入口，支持分组与账号分配、一次性绑定码签发与复制、设备清单与吊销、审计日志浏览；
   - 升级移动端 `/m`（[MobileClaimWorkbench.tsx](../../apps/web/src/components/MobileClaimWorkbench.tsx)），支持自动读取 `?bindCode=...` 或手工输入绑定码，未登录可一步完成登录+绑组，已登录可一键绑组/换组并即时刷新服务端锁定的本组待发列表。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#41` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/devices.ts](../../packages/shared/src/contracts/devices.ts)、[index.ts](../../packages/shared/src/contracts/index.ts) | 新增手机分组、一次性绑定码、绑定响应、设备明细与设备审计日志 Zod 契约 | 允许范围内 |
| [apps/api/src/devices/bind-rate-limit.ts](../../apps/api/src/devices/bind-rate-limit.ts)、[bind-rate-limit.test.ts](../../apps/api/src/devices/bind-rate-limit.test.ts) | 新增 `/api/devices/bind` IP 10 分钟 5 次滑动窗口限流器与单元测试 | 允许范围内 |
| [apps/api/src/devices/service.ts](../../apps/api/src/devices/service.ts)、[routes.ts](../../apps/api/src/devices/routes.ts) | 实现手机分组 CRUD、一次性绑定码签发、`SELECT ... FOR UPDATE` 原子绑定/重绑、设备列表与审计日志查询路由 | 允许范围内 |
| [apps/api/src/devices/devices.integration.ts](../../apps/api/src/devices/devices.integration.ts) | 新增 10 项真实 PostgreSQL 16 集成测试（涵盖并发重放锁、两手机分组隔离、重绑轮换会话、吊销 `403 DEVICE_REVOKED`、IP 限流 `429` 与跨用户隔离） | 允许范围内 |
| [apps/api/src/app.ts](../../apps/api/src/app.ts) | 注册 `DevicesService`、`BindCodeRateLimiter` 与 `/api/phone-groups`、`/api/devices*` 路由 | 允许范围内 |
| [apps/api/package.json](../../apps/api/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `devices:test` 脚本并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [apps/web/src/app/devices/page.tsx](../../apps/web/src/app/devices/page.tsx)、[DevicesWorkbench.tsx](../../apps/web/src/components/DevicesWorkbench.tsx)、[MobileClaimWorkbench.tsx](../../apps/web/src/components/MobileClaimWorkbench.tsx)、[apps/web/src/app/page.tsx](../../apps/web/src/app/page.tsx) | 新增 PC 端 `/devices` 管理工作台、首页导航入口及移动端 `/m` 凭绑定码快速绑组流程 | 允许范围内 |
| [docs/reports/P2A-02-report.md](./P2A-02-report.md) | 归档 `P2A-02` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 28 passed (28)`，`Tests 75 passed (75)`**（含 `bind-rate-limit.test.ts`）
- `pnpm build`（5/5 workspace，含新增 `/devices` 与更新 `/m` 页面）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (76 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 集成测试与回归

```bash
docker compose up -d --wait postgres && \
DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm devices:test && pnpm auth:test && pnpm claims:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/10]: /api/phone-groups enforces 401 auth & 403 CSRF_INVALID.
PASS [2/10]: Phone groups CRUD, 409 duplicate name, account assignment & safe delete verified.
PASS [3/10]: 10-min >=128-bit bind token issued with hash-only DB storage.
PASS [4/10]: Mobile A1 & B1 bound to distinct groups with rotated sessions.
PASS [5/10]: Concurrent bind-token replay locked via SELECT ... FOR UPDATE (strictly 1x 200, 1x 409).
PASS [6/10]: Cross-user (403) and expired >10m (400) bind tokens rejected.
PASS [7/10]: Two-phone ready-list isolation (ignoring spoofed phoneGroupId) & mobile-mutation 403 guard verified.
PASS [8/10]: Rebinding Mobile A1 (Group A -> Group B) rotated session, invalidated old cookie & switched ready list.
PASS [9/10]: Desktop revocation blocked Mobile A1 with 403 DEVICE_REVOKED & recorded bind/rebind/revoke audit logs.
PASS [10/10]: /api/devices/bind IP 5/10min 429 rate limit & cross-user 404 isolation verified.
ALL 10 PG 16 PHONE GROUPS, BIND TOKENS & DEVICE AUDIT INTEGRATION CHECKS PASSED.
ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.
ALL 12 PG 16 CLAIMGUARD, READY LIST & RELEASE BUNDLE CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库迁移**：无新增 SQL 迁移（复用已冻结 `phone_groups`、`device_bind_tokens`、`devices`、`user_sessions`、`device_group_audit_logs` 与 `accounts.phone_group_id` 复合外键），未触碰任何历史迁移文件。
- **CI 门禁**：已在 `.github/workflows/ci.yml` 的 `workspace-quality-gate` 中新增 `pnpm devices:test`。

---

## 5. 未解决问题、边界说明与回退位置

- **范围边界**：每日排期与替换审计属于下一个任务包 `P2A-03`，未在本任务包越界实现；真机手机浏览器现场实测仍按 [ADR-0001](../adr/0001-phase0-fallback-decisions.md) 待 HTTPS 试运行环境补充。
- **回退提交位置**：`develop @ 598aa47`。
