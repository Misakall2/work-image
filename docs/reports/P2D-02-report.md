# P2D-02 执行报告：2C4G 组合压测与故障恢复（Mock 50 账号巡查 + 生图 + Sharp 合成）

> 任务编号：`P2D-02`（Phase 2D 第二个压测与稳定性任务包）
> 关联 Issue：`#61`
> 任务分支：`feature/stress-2c4g-031`
> 基线提交：`develop @ 18bb086`（`P2D-01` 已合入）
> 完成日期：2026-12-10

---

## 1. 交付目标与 2C4G 红线核验结论

对照 [技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 1.3 节与第 5.3 节测试矩阵 #13）与 [详细开发实施计划.md](../../详细开发实施计划.md) 第 5.1 / 7.4 节，本任务包落实 Worker 2C4G 内存护栏并交付可复现的真实 PostgreSQL 16 + `pg-boss` 组合压测与故障恢复套件：

1. **Worker 2C4G 内存护栏落地**（[quote-card-renderer.ts](../../apps/worker/src/compose/quote-card-renderer.ts)、[worker.ts](../../apps/worker/src/worker.ts)、[worker.test.ts](../../apps/worker/src/worker.test.ts)）：
   - 导出并在模块初始化及 Worker 启动时调用 `configureSharpMemoryGuards()`，强制启用 `sharp.cache(false)`（`memory.max === 0`）与 `sharp.concurrency(1)`，彻底消除 2C4G 容器内 libvips 像素缓存常驻膨胀风险；
   - 新增 [docker-compose.2c4g.yml](../../docker-compose.2c4g.yml)，精准约束 PostgreSQL 16 资源配额：`cpus: "0.75"`、`mem_limit: 896m`、`memswap_limit: 896m`、`shared_buffers=192MB`、`work_mem=4MB`、`max_connections=50`。
2. **2C4G 预算判定器与实时内存采样器**（[budget.ts](../../apps/worker/src/stress/budget.ts)、[budget.test.ts](../../apps/worker/src/stress/budget.test.ts)）：
   - 按技术方案 §1.3 固化 2C4G 红线（宿主机 4096 MB 峰值 `< 80%` 即 `< 3276.8 MB`、Worker 容器 768 MB 峰值 `< 80%` 即 `< 614.4 MB`、`sharp.cache(false)` 生效、零 OOM Kill），一旦越界自动给出 `UPGRADE_TO_4C8G_REQUIRED` 升级判定；
   - 提供 50ms 高频采样器记录 `rssMb`、`heapUsedMb`、`externalMb` 与 `finalRssMb`。
3. **真实 2C4G 组合压测与故障恢复验收**（[combined-2c4g.stress.ts](../../apps/worker/src/stress/combined-2c4g.stress.ts)）：
   - 在 `NODE_OPTIONS=--max-old-space-size=512` 与 2C4G 并发配额（`patrol=2`、`image_gen=3`、`image_compose=1`）下，同步并发执行：
     - **Mock 50 账号巡查矩阵**：43 个正常账号 + 3 个缺页 `partial` + 2 个超时 `failed` + 1 个核实空列表 `empty_verified`（计入有效）+ 1 个缺正文 `body_fetch_status='missing'`（计入有效）；
     - **9 次并发真实生图尝试**（`image-generate`，经图片安全校验与存储落盘）；
     - **6 次并发真实 Sharp 1080×1440 清单图合成**（`image-compose`）；
   - 首轮覆盖率精确命中 **`45/50` 有效**（`partial=3`、`failed=2`、`verifiedEmpty=1`、`missingBody=1`）；对 2 个超时失败账号执行单号重试后恢复至 **`47/50` 有效**（`failed=0`）；对已成功账号重复单号重试与评论回灌 **0 条重复评论**，快照按 `observation_attempt_no = [1, 2]` 确定性记录。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#61` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [apps/worker/src/compose/quote-card-renderer.ts](../../apps/worker/src/compose/quote-card-renderer.ts)、[worker.ts](../../apps/worker/src/worker.ts)、[worker.test.ts](../../apps/worker/src/worker.test.ts) | 落地 `configureSharpMemoryGuards()`（`sharp.cache(false)` + `sharp.concurrency(1)`）并在 Worker 启动与单元测试中校验 | 允许范围内 |
| [apps/worker/src/stress/budget.ts](../../apps/worker/src/stress/budget.ts)、[budget.test.ts](../../apps/worker/src/stress/budget.test.ts)、[combined-2c4g.stress.ts](../../apps/worker/src/stress/combined-2c4g.stress.ts) | 新增 2C4G 峰值内存红线评估器、3 项单元测试及 50 账号 + 生图 + Sharp 合成组合压测与故障恢复套件 | 允许范围内 |
| [docker-compose.2c4g.yml](../../docker-compose.2c4g.yml) | 新增对齐技术方案 §1.3 的 2C4G 资源限额 Docker Compose 覆盖文件 | 允许范围内 |
| [apps/worker/package.json](../../apps/worker/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `stress:test` / `worker:stress:test`（带 `NODE_OPTIONS=--max-old-space-size=512`）并接入 CI 门禁 | 允许范围内 |
| [docs/reports/P2D-02-report.md](./P2D-02-report.md) | 归档 `P2D-02` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与实测数据

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 36 passed (36)`，`Tests 105 passed (105)`**（含 `worker.test.ts` 与 `stress/budget.test.ts` 3/3）
- `pnpm build`（5/5 workspace）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (112 paths, 12 component schemas).`**

### 3.2 真实 2C4G 资源限额 Docker PostgreSQL 16 组合压测与回归

```bash
docker compose -f docker-compose.yml -f docker-compose.2c4g.yml up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm db:migrate && pnpm worker:stress:test && pnpm p1:gate:test' && \
docker compose -f docker-compose.yml -f docker-compose.2c4g.yml down -v
```

核心实测指标与原始通过回执（退出码 `0`）：

| 指标项 | 实测值 | 2C4G 红线 / 目标 | 判定 |
| --- | --- | --- | --- |
| 首轮三负载并发耗时（50 账号 + 9 生图 + 6 Sharp 1080×1440） | `12,455 ms` | 队列清空零超时 | 通过 |
| 首轮巡查覆盖口径 | `45/50` 有效（`partial=3`、`failed=2`、`verifiedEmpty=1`、`missingBody=1`） | 精确匹配 §5.3 #13 | 通过 |
| 故障恢复与幂等重试 | `47/50` 有效（`failed=0`）、重复评论 `0` 条、快照 `attempt_no=[1, 2]` | 精确恢复、零重复 | 通过 |
| Sharp 内存护栏 | `sharp.cache().memory.max = 0`，`concurrency = 1` | `sharp.cache(false)` | 通过 |
| Worker 峰值 RSS / 平均 RSS / 结束 RSS（268 次 50ms 采样） | `195.16 MB` / `134.75 MB` / `116.17 MB` | `< 614.4 MB`（`< 80%` of 768 MB） | **通过（25.41%）** |
| Worker 峰值 Heap Used | `41.64 MB` | `< 512 MB`（`--max-old-space-size=512`） | 通过 |
| 2C4G Postgres 容器实测内存 | `49.04 MB` | `<= 896 MB` | 通过 |
| 全栈 2C4G 保守推算峰值内存（含其他容器上限 + OS 基线） | `1,780.2 MB` | `< 3,276.8 MB`（`< 80%` of 4096 MB） | **通过（43.46%）** |
| OOM Kill 次数 / 最终判定 | `0` / **`PASS_2C4G`** | `0` OOM | **通过** |

```text
PASS [1/3]: Combined 2C4G burst finished in 12455ms — 50-account patrol (45/50 valid, 3 partial, 2 failed, 1 verified_empty, 1 missing_body) + 9 image-gen + 6 Sharp 1080x1440 renders.
PASS [2/3]: Single-account failure recovery reached 47/50 valid (failed=0) with zero duplicate comments & deterministic attempt_no snapshots.
PASS [3/3]: 2C4G memory redline verified — Worker peak RSS=195.16 MB (25.41% of 768 MB), estimated host peak=1780.2 MB (43.46% of 4096 MB < 80%), verdict=PASS_2C4G.
ALL 3 P2D-02 2C4G COMBINED STRESS & FAILURE RECOVERY CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响

- **SQL 迁移**：本次任务包 **未新增或修改任何 SQL 迁移文件**。
- **生产规格建议**：在 Mock 50 账号 + 9 生图 + 6 Sharp 合成并发压测下，2C4G 配置实测余量充足（Worker RSS 25.41%、全栈保守推算 43.46% `< 80%`、零 OOM）；如后续接入真实高频外部巡检源与更大并发出图需求，可按技术方案 §1.3 平滑升级至 4C8G 并放开并发至 `patrol<=3`、`image_gen<=4`。

---

## 5. 未解决问题、降级边界与回退提交位置

- **历史已确认外部依赖状态（未变更）**：`P0-02`（真实外部巡检数据源）与 `P2B-02`（真实巡检适配器替换 Mock）仍保持即插即用待接入状态，本次压测基于确定性 `MockPatrolSourceAdapter` 与 `MockImageRelayAdapter` 验证平台侧并发、队列、数据库事务与 Sharp 内存表现。
- **后续演进**：下一步按路线图推进 **`P2D-03`（全量回归和提效复测：PRD 全量验收测试矩阵 + 10 篇工作台复测框架与清单）**，随后进入 **`P2-GATE`（第二批验收与 `v0.2.0-phase2` 发布准备）**。
- **回退位置**：基线提交为 `develop @ 18bb086`；如需回退本任务包，可直接关闭 PR 或在合入后执行 `git revert` 对应 merge commit。
