# P2D-01 执行报告：备份恢复演练、对象存储孤儿 GC 与备份异常告警闭环

> 任务编号：`P2D-01`（Phase 2D 首个运维保障任务包）
> 关联 Issue：`#59`
> 任务分支：`feature/ops-backup-gc-030`
> 基线提交：`develop @ 51edfb5`（`P2C-03` 已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与核心运维口径落实

对照 [技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 1.4 / 2.8.4 / 4 节）与 [详细开发实施计划.md](../../详细开发实施计划.md) 第 5.1 / 7.4 节，本任务包基于已冻结的 `backup_runs`、`tasks(deleted_at)`、`media_assets` 与 `release_assets` 表，交付完整可演练的备份恢复、对象存储 GC 与异常告警闭环：

1. **共享运维契约、保留策略与健康判定纯函数**（[packages/shared/src/contracts/ops.ts](../../packages/shared/src/contracts/ops.ts)、[ops.ts](../../packages/shared/src/ops.ts)、[ops.test.ts](../../packages/shared/src/ops.test.ts)）：
   - `evaluateBackupRetention`：严格落实「最近 7 天每日全量 + 最近 4 周每周日全量 + 最近 3 个月每月 1 日全量」保留策略，自动筛选超期待清理备份键；
   - `evaluateBackupHealth`：以北京时间（`Asia/Shanghai`）口径评估当日 `postgres` 备份健康状态；失败即刻触发 `BACKUP_FAILED`，`04:00` 后缺失 `status='succeeded' AND verified_ok=true` 触发 `BACKUP_MISSED_TODAY`，当日再次校验通过后自动解除异常横幅；
   - 固化 `OPS_CRON_SCHEDULES`（`0 3 * * *` 每日全量备份、`0 4 * * *` 漏跑巡检与对象存储 GC）与 `STORAGE_GC_POLICY`（30 天软删 / 14 天未选中候选 / 24 小时孤儿宽限期）。
2. **Worker 自动备份、独立加密、自动化恢复演练与 3 类对象存储 GC**（[apps/worker/src/ops/backup.ts](../../apps/worker/src/ops/backup.ts)、[storage-gc.ts](../../apps/worker/src/ops/storage-gc.ts)、[queue.ts](../../apps/worker/src/ops/queue.ts)、[drill-cli.ts](../../apps/worker/src/ops/drill-cli.ts)、[ops.integration.ts](../../apps/worker/src/ops/ops.integration.ts)）：
   - **真实 `pg_dump` / `pg_restore` 执行与校验**：使用 `pg_dump --format=custom --compress=9` 生成压缩归档，校验体积 `> 0` 并运行 `pg_restore --list` 校验归档 TOC 完整性，自动兼容原生 PG 16 客户端与 `postgres:16-alpine` 容器执行；
   - **独立备份加密与即时告警**：支持独立于 `CREDENTIAL_MASTER_KEYS` 的 AES-256-GCM 备份密钥加密上传至 `backups/pg/<YYYY-MM-DD>/<runId>.dump[.enc]`，备份或校验失败立即写 `backup_runs(status='failed')` 并触发高优先级 Webhook 告警；
   - **自动化恢复演练**：拉取最新校验通过的备份（自动解密）导入临时隔离数据库，逐表比对 7 张核心业务表行数、核验外键约束数量并执行跨用户复合外键伪造写入攻击测试（确认 PostgreSQL 以 `23503` 拒绝），演练结束自动销毁临时库；
   - **对象存储双重保护 GC**：`release_assets` 引用资产在数据库与存储层双重硬保护永不物理删除；支持 `dryRun` 与实删，准确清理 ① 超过 30 天软删除任务的非 Release 资产、② 超过 14 天未选中且无引用候选图、③ 超过 24 小时无 DB 记录的孤儿对象（`< 24h` 跳过防误删上传中文件）；
   - **`pg-boss` 队列与北京时间定时调度**：注册 `ops-pg-backup`、`ops-backup-monitor`、`ops-storage-gc` 队列及 `tz: 'Asia/Shanghai'` Cron 任务，并提供 `pnpm ops:backup-drill` 独立月度恢复演练命令。
3. **API 运维端点与电脑端首页红色「数据备份异常」横幅**（[apps/api/src/ops/service.ts](../../apps/api/src/ops/service.ts)、[routes.ts](../../apps/api/src/ops/routes.ts)、[ops.integration.ts](../../apps/api/src/ops/ops.integration.ts)、[PatrolCandidatesWorkbench.tsx](../../apps/web/src/components/PatrolCandidatesWorkbench.tsx)）：
   - 新增 3 个受鉴权/CSRF 保护端点：`GET /api/ops/backups/status`、`POST /api/ops/backups/run`、`POST /api/ops/storage-gc/run`；
   - 电脑端首页工作台顶部在 `needsAlertBanner = true` 时自动展示红色「数据备份异常」警示横幅，并支持手动复检与备份恢复后自动解除。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#59` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/ops.ts](../../packages/shared/src/contracts/ops.ts)、[contracts/index.ts](../../packages/shared/src/contracts/index.ts)、[ops.ts](../../packages/shared/src/ops.ts)、[ops.test.ts](../../packages/shared/src/ops.test.ts)、[index.ts](../../packages/shared/src/index.ts) | 新增运维备份/GC/恢复演练 Zod 契约、保留策略与健康判定纯函数及 2 项单元测试 | 允许范围内 |
| [apps/worker/src/ops/backup.ts](../../apps/worker/src/ops/backup.ts)、[storage-gc.ts](../../apps/worker/src/ops/storage-gc.ts)、[queue.ts](../../apps/worker/src/ops/queue.ts)、[drill-cli.ts](../../apps/worker/src/ops/drill-cli.ts)、[ops.integration.ts](../../apps/worker/src/ops/ops.integration.ts)、[apps/worker/package.json](../../apps/worker/package.json) | 实现自动备份/独立加密/恢复演练/漏跑巡检/对象存储 GC、独立演练 CLI、`pg-boss` 队列调度及 4 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/api/src/ops/service.ts](../../apps/api/src/ops/service.ts)、[routes.ts](../../apps/api/src/ops/routes.ts)、[ops.integration.ts](../../apps/api/src/ops/ops.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts)、[apps/api/package.json](../../apps/api/package.json) | 暴露 3 个运维备份与 GC API 端点及 5 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/web/src/components/PatrolCandidatesWorkbench.tsx](../../apps/web/src/components/PatrolCandidatesWorkbench.tsx) | 在电脑端工作台首页顶部接入红色「数据备份异常」提示横幅与状态复检按钮 | 允许范围内 |
| [package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增根脚本 `ops:test`、`worker:ops:test`、`ops:backup-drill` 并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/reports/P2D-01-report.md](./P2D-01-report.md) | 归档 `P2D-01` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 35 passed (35)`，`Tests 102 passed (102)`**（含 `packages/shared/src/ops.test.ts` 2/2）
- `pnpm build`（5/5 workspace，含 Next.js 15 首页生产构建）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (112 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 + `pg-boss` + `pg_dump`/`pg_restore` 恢复演练与回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm db:migrate && pnpm worker:ops:test && pnpm ops:test && pnpm ops:backup-drill && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
OK: Drizzle migrations applied successfully.

PASS [1/4]: Real pg-boss ops-pg-backup ran pg_dump --format=custom, verified pg_restore --list, encrypted archive, and pruned expired backup.
PASS [2/4]: Real automated restore drill restored into work_image_restore_drill_mxfyw7q6_bd251f, matched all 7 core tables (115 FKs), blocked composite FK forgery, and dropped scratch DB.
PASS [3/4]: Backup failure alert (BACKUP_FAILED) and 04:00 missed-run monitor alert (BACKUP_MISSED_TODAY) verified.
PASS [4/4]: Object Storage GC protected release_assets & <24h uploads while cleaning >30d soft-deleted, >14d unselected, and >24h orphan files.
ALL 4 PG 16 + PG-BOSS OPS BACKUP, RESTORE DRILL & STORAGE GC CHECKS PASSED.

PASS [1/5]: /api/ops/* enforces 401 auth & 403 CSRF.
PASS [2/5]: Missed backup after 04:00 BJ & failed backup both activate red alert banner.
PASS [3/5]: Verified succeeded backup automatically cleared homepage red alert banner.
PASS [4/5]: POST /api/ops/storage-gc/run dryRun accurately classified GC targets with zero mutations.
PASS [5/5]: POST /api/ops/storage-gc/run execute cleaned all 3 expired categories while protecting release_assets & <24h uploads.
ALL 5 PG 16 OPS BACKUP STATUS & STORAGE GC API CHECKS PASSED.

ops:backup-drill: ok=true, sizeBytes=188743, tocEntriesCount=362, foreignKeyConstraintCount=115, crossOwnerFkAttackBlocked=true, 7/7 core tables matched, durationMs=883
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响

- **SQL 迁移**：本次任务包 **未新增或修改任何 SQL 迁移文件**，完全复用已冻结的 `backup_runs`、`tasks(deleted_at)`、`media_assets` 与 `release_assets` 表结构与外键约束。
- **外部配置说明**：
  - 生产部署启用自动加密备份与告警时，通过环境变量注入独立于 `CREDENTIAL_MASTER_KEYS` 的 `BACKUP_ENCRYPTION_KEY_B64`（32 字节 Base64）、S3 备份存储参数与告警 Webhook 地址；
  - 全部密码与密钥严格通过进程环境变量传递，不出现在命令行参数、日志、数据库或告警内容中。

---

## 5. 未解决问题、降级边界与回退提交位置

- **历史已确认外部依赖状态（未变更）**：`P0-02`（小红书 / 抖音外部公开巡检源）与 `P2B-02`（真实巡检源适配器替换 Mock）仍保持未实测/可即插即用状态，待提供真实外部巡检数据源后接入。
- **后续演进**：下一步按路线图推进 **`P2D-02`（2C4G 组合压测：Mock 50 账号巡查 + 生图 + Sharp 合成峰值内存 `< 80%` 与失败恢复验收）**。
- **回退位置**：基线提交为 `develop @ 51edfb5`；如需回退本任务包，可直接关闭 PR 或在合入后执行 `git revert` 对应 merge commit。
