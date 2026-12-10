# P2D-03 执行报告：Phase 2 全量回归验收矩阵（`p2:gate:test`）与 10 篇提效复测清单

> 任务编号：`P2D-03`（Phase 2D 收官质量回归与提效复测准备）
> 关联 Issue：`#63`
> 任务分支：`feature/p2-full-regression-032`
> 基线提交：`develop @ 690e57a`（`P2D-02` 已合入）
> 完成日期：2026-12-10

---

## 1. 交付目标与核心验收范围落实

对照 [详细开发实施计划.md](../../详细开发实施计划.md)（`P2D-03` / §5.1 / §7.4）、[装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md)（V1.2 第 7.1 / 7.2 节）与 [技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 5.3 节自动化测试矩阵），本任务包交付完整的 Phase 2 端到端全链路验收套件与 10 篇提效复测登记包：

1. **Phase 2 全量端到端验收套件**（[apps/api/src/p2-gate.e2e.ts](../../apps/api/src/p2-gate.e2e.ts)，命令 `pnpm p2:gate:test`）：
   - 在真实 PostgreSQL 16 + 本地 Mock MCP HTTP Server 环境下，从空库重建迁移出发，一次连续验证 8 组跨模块端到端闭环：
     - **`[P2-01]`**：50 行 CSV 账号导入（前导零保留、同昵称不同小红书号拆分）、15 个固定发帖名单在重复导入相同 CSV 后完整保留、3 个缺失主页链接账号中同昵称候选严禁自动绑定、集中补录 2 个后待补数准确从 3 降为 1；
     - **`[P2-02]`**：双手机分组（A/B）单次扫码绑定、手机 A 伪造 `?phoneGroupId=<groupB>` 仍严格隔离仅见分组 A、手机 B 同样隔离并在电脑端撤销后立即 `403` 踢下线；
     - **`[P2-03]`**：跨天沿用（`carry_over`）入今日排期、同号同日并发重复排期返回 `409`、带版本号显式替换成功并保持同号同日唯一安排；
     - **`[P2-04]`**：23:50 北京时间发布次日 09:00 跨午夜计第 2 天、4 篇同日龄样本（加第 1/3 天噪声样本仍为 4）仅入「值得看看」、补齐第 5 篇后以 30 赞（`>= 1.5×20`）与 7 评（`>= 4+3`）进入「高于平时」、已读基准锁定展示快照 100（后台 105 仅算 `+5`）、翻页无 ID 旧询价不误触发、可追溯新询价触发旧帖回流；
     - **`[P2-05]`**：V1/V2 多版本漏发扫描准确匹配历史可领取 V1、确认归属 V1 并保留 V2 显式处理决策、阻断同一 `platformPostId` 重复归属 V2（`409`）；
     - **`[P2-06]`**：同源 3 账号建组、批量豆包乱序 Markdown（缺 1 篇）精确匹配 2 篇并保留第 3 篇缺篇不被误覆盖；
     - **`[P2-07]`**：含 `local_script` 的 Skill 标 `missing_dep` 且拦截启用（`400`）、合规 Skill 绑定 `prepare_doubao` 渲染输出；远程 MCP 凭据加密无回传、畸形 JSON 断连返回 `MCP_MALFORMED_JSON` 保留原稿且审计日志零密钥泄漏、恢复重跑 HTML 转义入库、重连 Schema 漂移自动暂停绑定并阻断运行（`409`）；
     - **`[P2-08]`**：当日缺失备份触发红色异常横幅、校验通过备份后自动解除横幅、对象存储 GC 实删清理过期孤儿文件的同时对 `release_assets` 资产执行硬保护。
2. **全量追溯矩阵与 10 篇工作台提效复测清单**（[docs/P2D-03-全量回归与10篇提效复测清单.md](../P2D-03-全量回归与10篇提效复测清单.md)）：
   - 完整映射 PRD §7.1 全部用例（01–14 + 第二批 13 项场景 + 8 项边界补充）与技术方案 §5.3 测试矩阵（#1–#13）到自动化脚本；
   - 按 PRD §7.2 精确口径（并列去重人工分钟数、纯等生图分钟数、返工次数、总图数与报价清单数）提供 10 篇工作台复测登记表与 Phase 0 基线对照表，所有人工现场实测项如实留空待运营者现场填写。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#63` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [apps/api/src/p2-gate.e2e.ts](../../apps/api/src/p2-gate.e2e.ts)、[apps/api/package.json](../../apps/api/package.json) | 新增 Phase 2 全量端到端验收套件 `p2:gate:test`（覆盖 `[P2-01]`–`[P2-08]`） | 允许范围内 |
| [package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增根脚本 `p2:gate:test` 并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/P2D-03-全量回归与10篇提效复测清单.md](../P2D-03-全量回归与10篇提效复测清单.md) | 新增 PRD 全量追溯矩阵与 PRD §7.2 10 篇工作台提效复测清单 | 允许范围内 |
| [docs/reports/P2D-03-report.md](./P2D-03-report.md) | 归档 `P2D-03` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 36 passed (36)`，`Tests 105 passed (105)`**
- `pnpm build`（5/5 workspace，含 Next.js 15 全页面构建）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (112 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 全量端到端验收与 2C4G 回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm db:migrate && pnpm p2:gate:test && pnpm p1:gate:test && pnpm worker:stress:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [P2-01]: 50-account CSV import, leading-zero codes, same-nickname split, 15 fixed posting list re-import preservation & 3->1 profile backfill verified.
PASS [P2-02]: Multi-phone group A/B isolation, forged phoneGroupId defense & device revocation (403) verified.
PASS [P2-03]: Daily schedule carry_over, concurrent 409 guard & audited explicit replacement verified.
PASS [P2-04]: Midnight Day-2, 4 vs 5 peer threshold, human read baseline lock (100->105=+5) & traceable vs untraceable old-post reflow verified.
PASS [P2-05]: V1/V2 missed-publish match attributed cleanly to historical V1 while blocking duplicate platformPostId attribution (409).
PASS [P2-06]: Shared-source 3-account topic group matched out-of-order batch Doubao Markdown & preserved missing task.
PASS [P2-07]: Skill missing_dep guard/run & MCP disconnect recovery, zero-secret logs & contract-drift auto-pause (409) verified.
PASS [P2-08]: Ops backup red alert banner auto-cleared & Storage GC protected release_assets while cleaning expired orphan.
ALL 8 P2-GATE SECOND-BATCH E2E ACCEPTANCE SCENARIOS PASSED.

ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
ALL 3 P2D-02 2C4G COMBINED STRESS & FAILURE RECOVERY CHECKS PASSED (Worker peak RSS=174.64 MB / 22.74%, host=42.93% < 80%, PASS_2C4G).
```

---

## 4. 数据库/迁移与外部配置影响

- **SQL 迁移**：本次任务包 **未新增或修改任何 SQL 迁移文件**。
- **外部配置与诚实边界声明**：全部自动化门禁基于本地 Mock 巡查源、Mock 生图中转与本地 Mock MCP 服务验证平台核心状态机与契约；未虚构任何人工 10 篇计时数据或真实第三方外部平台接口结果。

---

## 5. 未解决问题、待人工实测项与回退提交位置

- **待运营者现场补齐项（不阻塞代码研发交付，但需在 `P2-GATE` 发布签认中明确标注）**：
  1. `P0-02` / `P2B-02`：真实外部公开巡查数据源接入与 50 账号实地抽验；
  2. `chatgpt2api` 真实部署实例画质 / 同机位保真度与目标真机 Web Share 存相册顺序实测；
  3. PRD §7.2 现有流程 10 篇人工基线与工作台 10 篇复测现场计时（登记于 [docs/P2D-03-全量回归与10篇提效复测清单.md](../P2D-03-全量回归与10篇提效复测清单.md)）。
- **后续演进**：Phase 2D 全部开发与验收任务包（`P2D-01`、`P2D-02`、`P2D-03`）已完成，下一步将进入最终收官节点 **`P2-GATE`（第二批验收总结与 `v0.2.0-phase2` 发布准备，打标签前须经运营者显式确认）**。
- **回退位置**：基线提交为 `develop @ 690e57a`；如需回退本任务包，可直接关闭 PR 或在合入后执行 `git revert` 对应 merge commit。
