# P2A-03 执行报告：每日发帖排期、并发替换确认、跨天沿用与审计日志

> 任务编号：`P2A-03`（Phase 2A 第三个/收官任务包）
> 关联 Issue：`#43`
> 任务分支：`feature/daily-schedules-022`
> 基线提交：`develop @ cf24124`
> 完成日期：2026-12-08

---

## 1. 交付目标与核心业务规则落实

对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md) 第 3.1 / 3.6 / 7.1 节、[技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 2.9 / 3.2 节）与 [详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.1 节，本任务包完整落地了以下能力：

1. **每日发帖排期总览**（`GET /api/schedules/daily?date=YYYY-MM-DD`）：
   - 按北京自然日自动带出「我的固定发帖名单」（`isMyPostingAccount = true`）及当天临时加号（`isTempAdded = true`）；次日自动恢复固定名单，不影响公司巡查范围；
   - 每个账号行聚合展示当前排期、此前已定稿待发布的跨天沿用候选（`carryOverCandidates`）与进行中任务列表（`availableTasks`）；
   - 移动端请求由服务端强制按 `devices.phone_group_id` 隔离，仅返回本机所属分组账号。
2. **同号同日唯一与并发 `409 SCHEDULE_CONFLICT` 替换确认**（`POST /api/schedules/daily`）：
   - 依托数据库 `UNIQUE(account_id, platform, schedule_date)` 与事务行锁 `SELECT ... FOR UPDATE`，双端并发为同一账号安排当日任务时，先保存者 `201` 生效，后保存者稳定收到冻结的 **`409 SCHEDULE_CONFLICT`**（携带 `existingScheduleId`、`existingTaskId`、`existingTaskTitle`、`existingVersion`）；
   - 仅当运营者显式携带 `replaceExisting: true` 与匹配的 `expectedVersion` 时才执行替换（`version + 1`），被替换的旧未发稿完整保留在任务库中，并同事务追加 `daily_schedule_events(event_type='replaced')`。
3. **当天临时加号、暂停与恢复**（`POST /api/schedules/:scheduleId/pause`、`POST /api/schedules/:scheduleId/resume`）：
   - 当天对非固定名单账号排期自动标记 `isTempAdded = true` 且绝不修改 `accounts.is_my_posting_account`；
   - 暂停与恢复均支持乐观锁 `expectedVersion` 校验，已发布排期不可暂停/恢复；变更同事务记录 `paused` / `resumed` 审计事件。
4. **跨天沿用与人工发布确认按自然日精准联动**（[apps/api/src/publish/service.ts](../../apps/api/src/publish/service.ts)）：
   - 「今天发这篇」（`sourceType: "carry_over"`）沿用原定稿、配图、顺序及原 `approved_date_bj`（不重置定稿日期，跨日含价稿仍由 `ClaimGuard` 触发 `428 PRICE_CONFIRM_REQUIRED`）；
   - 「今天另选题」替换今日排期后，昨日旧定稿保持 `active` 仍可领取；
   - 人工确认发布时按 `effectivePublishDateBj`（`platformPublishedAt ?? confirmedAt`）仅同步对应自然日的 `daily_schedules` 为 `published` 并记录 `event_type='published'`——补确认昨日已发布作品时，今日已发布计数保持不变。
5. **不可变排期审计与前端 `/schedules` 工作台**：
   - 提供 `GET /api/schedules/events` 分页审计查询与 [DailySchedulesWorkbench.tsx](../../apps/web/src/components/DailySchedulesWorkbench.tsx)（含北京日期切换、`409 SCHEDULE_CONFLICT` 显式勾选替换确认面板、「今天发这篇」快捷按钮、当天临时加号、暂停/恢复与审计表）。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#43` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/schedules.ts](../../packages/shared/src/contracts/schedules.ts)、[index.ts](../../packages/shared/src/contracts/index.ts) | 新增每日排期总览、创建/替换请求响应、暂停/恢复与审计事件列表 Zod 契约 | 允许范围内 |
| [apps/api/src/schedules/service.ts](../../apps/api/src/schedules/service.ts)、[routes.ts](../../apps/api/src/schedules/routes.ts) | 实现 `DailySchedulesService` 与 5 个排期/审计 REST 路由，接入冻结 `ScheduleConflictErrorSchema` | 允许范围内 |
| [apps/api/src/publish/service.ts](../../apps/api/src/publish/service.ts) | 在 `confirmPublish` 同事务内按 `effectivePublishDateBj` 联动同步匹配排期为 `published` 并追加 `published` 审计事件 | 允许范围内 |
| [apps/api/src/schedules/schedules.integration.ts](../../apps/api/src/schedules/schedules.integration.ts) | 新增 10 项真实 PostgreSQL 16 集成测试（20 固定号/临时加号/次日恢复、双端并发竞态 `409`、显式替换、`carry_over` 保留原定稿日与 `428`、补录昨日已发不改今日计数、手机分组与跨用户隔离） | 允许范围内 |
| [apps/api/src/app.ts](../../apps/api/src/app.ts)、[apps/api/package.json](../../apps/api/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 注册排期服务与路由，新增 `schedules:test` 脚本并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [apps/web/src/app/schedules/page.tsx](../../apps/web/src/app/schedules/page.tsx)、[DailySchedulesWorkbench.tsx](../../apps/web/src/components/DailySchedulesWorkbench.tsx)、[apps/web/src/app/page.tsx](../../apps/web/src/app/page.tsx) | 新增 `/schedules` 今日排期工作台页面与首页导航入口 | 允许范围内 |
| [docs/reports/P2A-03-report.md](./P2A-03-report.md) | 归档 `P2A-03` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 28 passed (28)`，`Tests 75 passed (75)`**
- `pnpm build`（5/5 workspace，含新增 `/schedules` 页面）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (80 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 集成测试与回归

```bash
docker compose up -d --wait postgres && \
DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm schedules:test && pnpm publish:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/10]: /api/schedules/* enforces 401 auth and 403 CSRF_INVALID.
PASS [2/10]: Daily board loads exact 20 fixed posting accounts & separates 2 non-fixed company accounts.
PASS [3/10]: Temp-add & pause apply only to 2026-12-08; next day (2026-12-09) automatically restores fixed 20 accounts.
PASS [4/10]: Dual-device concurrent race enforced single winner (201) & frozen 409 SCHEDULE_CONFLICT on loser.
PASS [5/10]: Explicit replaceExisting+expectedVersion incremented version (1->2), preserved old draft & logged audit.
PASS [6/10]: Pause & resume enforced optimistic expectedVersion lock & transitioned planned->paused->planned.
PASS [7/10]: Cross-day carry-over preserved approvedDateBj=2026-12-07 & retained 428 cross-day price guard.
PASS [8/10]: '今天另选题' updated today's schedule while keeping yesterday's ready release claimable.
PASS [9/10]: Backdating yesterday's publish left today's publishedCount=0; today's publish synced schedule->published & full 5-type audit trail.
PASS [10/10]: Mobile phone-group isolation (403) & cross-user isolation (404) verified on schedules.
ALL 10 PG 16 DAILY SCHEDULES, CONCURRENCY & AUDIT INTEGRATION CHECKS PASSED.
ALL 8 PG 16 PUBLISH CONFIRMATION & HISTORICAL ATTRIBUTION CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库迁移**：无新增 SQL 迁移（复用已冻结 `daily_schedules`、`daily_schedule_events` 及其复合外键与唯一约束 `uq_daily_schedules_account_platform_date`），未触碰任何历史迁移文件。
- **CI 门禁**：已在 `.github/workflows/ci.yml` 的 `workspace-quality-gate` 中新增 `pnpm schedules:test`。

---

## 5. 未解决问题、边界说明与回退位置

- **Phase 2A 完成度**：本任务包合入后，Phase 2A 全部 3 个任务包（`P2A-01` 批量账号导入与精确匹配、`P2A-02` 手机分组和设备审计、`P2A-03` 每日排期和替换审计）即全部完成，可进入 **Phase 2B（`P2B-01` `PatrolSourceAdapter` Mock 与巡查覆盖率口径）**。
- **回退提交位置**：`develop @ cf24124`。
