# P2-GATE 执行与 Phase 2 第二批全量验收准出报告

> 任务编号：`P2-GATE`（V1 第二批全量验收与 `v0.2.0-phase2` 发布准备）
> 关联 Issue：`#65`
> 任务分支：`qa/phase2-gate-033`
> 基线提交：`develop @ 1fc770a`（含 Phase 1 全部 18 包 + `P1-GATE` + Phase 2A–2D 全部 14 个任务包）
> 验收日期：2026-12-10

---

## 1. 验收范围与完整阶段交付基线

本报告对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md)（V1.2 第 7.1 / 7.2 节）、[技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4）、[详细开发实施计划.md](../../详细开发实施计划.md)（第 5.1 / 7 节）与 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，对 Phase 1 + Phase 2 全量交付能力在 **真实 2C4G 限额 Docker PostgreSQL 16 + 真实 MinIO（`work-image-dev`）+ 真实 `pg-boss`** 环境下执行全仓 33 个套件一次性全量回归验收。

### 1.1 Phase 1 + Phase 2 已合入任务包总览

| 阶段 | 已合入任务包 | 核心交付能力 | 专项自动化回归 |
| --- | --- | --- | --- |
| **Phase 1（`v0.1.0-phase1`）** | `P1A-01`–`P1D-04` + `P1-GATE` | Monorepo、37 表只向前迁移、Argon2id/CSRF/设备吊销、账号/参考文/任务双层草稿、豆包交接、内置检查与 5% 并集查重、报价失效联动、生图中转安全与迟到隔离、Sharp 清单/叠字/拼图合成、不可变 Release、ClaimGuard 与跨日 `428`、无损 ZIP 与 `/m` 手机取稿 | `db:migrate:test`、`auth:test`、`accounts:test`、`reference-posts:test`、`tasks:test`、`templates-doubao:test`、`checks:test`、`quotes:test`、`images:test`、`reviews:test`、`claims:test`、`publish:test`、`worker:relay:test`、`worker:queue:test`、`worker:compose:test`、`p1:gate:test` |
| **Phase 2A** | `P2A-01`、`P2A-02`、`P2A-03` | Excel/CSV 50 账号批量导入（文本保留前导零、同昵称拆号、精确匹配、集中补主页、固定发帖名单重导保留）、多手机分组与一次性扫码绑组/撤销审计、每日排期唯一并发冲突（409）/显式替换审计（`daily_schedule_events`）/跨天沿用 | `accounts:test`（12/12）、`devices:test`（10/10）、`schedules:test`（10/10） |
| **Phase 2B** | `P2B-01`、`P2B-03`、`P2B-04`、`P2B-05`（`P2B-02` 按 ADR-0001 即插即用待真实源） | `PatrolSourceAdapter` 与严格覆盖率口径（`valid`/`partial`/`failed`/核实空列表/缺正文）、同日龄确定性选样与评论去重/人眼已读基准锁定、高于平时/旧帖回流/值得看看候选引擎与 `/` 首页升级、覆盖全部 `was_ever_claimable` 历史版本的 V1/V2 漏发匹配与确认归属 | `patrol:test`（5/5）、`worker:patrol:test`（5/5）、`patrol:metrics:test`（8/8）、`patrol:candidates:test`（7/7）、`publish:matches:test`（7/7）、`worker:match-publish:test`（4/4） |
| **Phase 2C** | `P2C-01`、`P2C-02`、`P2C-03` | 同源批量任务建组 + 批量豆包 `batch_token` 乱序解析/缺篇保留/单篇退回 + `/batch` 页面；导入型 Skill 依赖校验（`missing_dep` 拦截）/试运行/不可变版本快照与按钮绑定；远程 MCP 6 项硬安全边界（Host Allowlist/SSRF/禁重定向/15s/256KB/Schema 校验/AES-256-GCM/脱敏日志/契约漂移暂停 409）与 `pg-boss` `mcp-invoke` 队列 | `topic-batch:test`（7/7）、`skills:test`（7/7）、`mcp:test`（7/7）、`worker:mcp:test`（3/3） |
| **Phase 2D** | `P2D-01`、`P2D-02`、`P2D-03` | PostgreSQL 真实 `pg_dump`/`pg_restore` 自动备份与独立加密/恢复演练 CLI/7d+4w+3m 保留策略/失败与 `04:00` 漏跑告警/首页红色异常横幅/对象存储 3 类 GC（`release_assets` 双层硬保护）；Worker `sharp.cache(false)` + 2C4G 50 账号+生图+Sharp 组合压测；Phase 2 全量端到端套件 `p2:gate:test` 与 10 篇提效复测登记包 | `ops:test`（5/5）、`worker:ops:test`（4/4）、`ops:backup-drill`、`worker:stress:test`（3/3）、`p2:gate:test`（8/8） |

---

## 2. 变更文件清单（核对允许修改范围）

本次 `P2-GATE` 严格落在 Issue `#65` 允许修改范围内，未改动任何业务代码或历史 SQL 迁移：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [docs/reports/P2-GATE-report.md](./P2-GATE-report.md) | 归档 Phase 2 第二批全量 33 套件实库/实 MinIO 验收与 `v0.2.0-phase2` 准出发布记录 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果（全仓 33/33 套件全绿）

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果摘要（退出码 `0`）：

- `pnpm lint`（`eslint .`）：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace：`shared`、`db`、`web`、`worker`、`api`）：**全部通过**
- `pnpm test`（Vitest v3.2.7）：**`Test Files 36 passed (36)`，`Tests 105 passed (105)`**
- `pnpm build`（5/5 workspace，含 Next.js 15 全部 12 个路由静态/动态生产构建）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (112 paths, 12 component schemas).`**

### 3.2 真实 2C4G 限额 Docker PostgreSQL 16 + 真实 MinIO（`work-image-dev`）+ `pg-boss` 全量 33 套件回归

在本地启动 `postgres:16-alpine`（加载 [docker-compose.2c4g.yml](../../docker-compose.2c4g.yml)：`0.75 CPU` / `896m` / `shared_buffers=192MB` / `work_mem=4MB` / `max_connections=50`）、`cgr.dev/chainguard/minio:latest` 与 `minio-init` 后，一次性连续运行全仓 33 个集成、端到端、备份恢复演练与 2C4G 压测套件，完毕后执行 `docker compose -f docker-compose.yml -f docker-compose.2c4g.yml down -v` 完整清理（总耗时 `2m5s`，退出码 `0`，**33/33 全部通过**）：

| 序号 | 套件命令 | 原始通过回执 |
| --- | --- | --- |
| 1 | `pnpm db:migrate:test` | `ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.` |
| 2 | `pnpm auth:test` | `ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.` |
| 3 | `pnpm devices:test` | `ALL 10 PG 16 PHONE GROUPS, BIND TOKENS & DEVICE AUDIT INTEGRATION CHECKS PASSED.` |
| 4 | `pnpm accounts:test` | `ALL 12 PG 16 ACCOUNTS, BATCH IMPORT & EXACT MATCH INTEGRATION CHECKS PASSED.` |
| 5 | `pnpm reference-posts:test` | `ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.` |
| 6 | `pnpm tasks:test` | `ALL 7 PG 16 TASKS & DRAFTS INTEGRATION CHECKS PASSED.` |
| 7 | `pnpm templates-doubao:test` | `ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.` |
| 8 | `pnpm checks:test` | `ALL 7 PG 16 COPY CHECKS & RISK-WORD RULES INTEGRATION CHECKS PASSED.` |
| 9 | `pnpm quotes:test` | `ALL 6 PG 16 QUOTES & VERSION INVALIDATION INTEGRATION CHECKS PASSED.` |
| 10 | `pnpm images:test` | `ALL 11 PG 16 IMAGE SLOTS, QUOTE COMPOSE & MEDIA PROXY CHECKS PASSED.` |
| 11 | `pnpm reviews:test` | `ALL 8 PG 16 REVIEW GATES & IMMUTABLE RELEASE CHECKS PASSED.` |
| 12 | `pnpm claims:test` | `ALL 12 PG 16 CLAIMGUARD, READY LIST & RELEASE BUNDLE CHECKS PASSED.` |
| 13 | `pnpm publish:test` | `ALL 8 PG 16 PUBLISH CONFIRMATION & HISTORICAL ATTRIBUTION CHECKS PASSED.` |
| 14 | `pnpm schedules:test` | `ALL 10 PG 16 DAILY SCHEDULES, CONCURRENCY & AUDIT INTEGRATION CHECKS PASSED.` |
| 15 | `pnpm patrol:test` | `ALL 5 PG 16 PATROL RUNS & COVERAGE API CHECKS PASSED.` |
| 16 | `pnpm patrol:metrics:test` | `ALL 8 PG 16 PATROL METRICS, COMMENT DEDUP & READ BASELINE CHECKS PASSED.` |
| 17 | `pnpm patrol:candidates:test` | `ALL 7 PG 16 PATROL CANDIDATES & HOMEPAGE REFLOW CHECKS PASSED.` |
| 18 | `pnpm publish:matches:test` | `ALL 7 PG 16 MULTI-VERSION PUBLISH MATCH API CHECKS PASSED.` |
| 19 | `pnpm topic-batch:test` | `ALL 7 PG 16 TOPIC-GROUP BATCH & DOUBAO HANDOFF CHECKS PASSED.` |
| 20 | `pnpm skills:test` | `ALL 7 PG 16 SKILL IMPORT, VALIDATION, DRY-RUN & BUTTON BINDING CHECKS PASSED.` |
| 21 | `pnpm mcp:test` | `ALL 7 PG 16 MCP SECURITY GATEWAY API CHECKS PASSED.` |
| 22 | `pnpm ops:test` | `ALL 5 PG 16 OPS BACKUP STATUS & STORAGE GC API CHECKS PASSED.` |
| 23 | `pnpm p1:gate:test` | `ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (live S3/MinIO (work-image-dev)).` |
| 24 | `pnpm p2:gate:test` | `ALL 8 P2-GATE SECOND-BATCH E2E ACCEPTANCE SCENARIOS PASSED.` |
| 25 | `pnpm worker:relay:test` | `ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.`（live S3/MinIO） |
| 26 | `pnpm worker:queue:test` | `ALL 5 PG 16 + PG-BOSS IMAGE QUEUE & LATE-RESULT ISOLATION CHECKS PASSED.` |
| 27 | `pnpm worker:compose:test` | `ALL 6 PG 16 + PG-BOSS QUOTE RENDERING & IMAGE EDIT COMPOSITION CHECKS PASSED.` |
| 28 | `pnpm worker:patrol:test` | `ALL 5 PG 16 + PG-BOSS PATROL MOCK & COVERAGE CHECKS PASSED.` |
| 29 | `pnpm worker:match-publish:test` | `ALL 4 PG 16 + PG-BOSS MATCH-PUBLISH WORKER CHECKS PASSED.` |
| 30 | `pnpm worker:mcp:test` | `ALL 3 PG 16 + PG-BOSS MCP WORKER GATEWAY CHECKS PASSED.` |
| 31 | `pnpm worker:ops:test` | `ALL 4 PG 16 + PG-BOSS OPS BACKUP, RESTORE DRILL & STORAGE GC CHECKS PASSED.` |
| 32 | `pnpm worker:stress:test` | `ALL 3 P2D-02 2C4G COMBINED STRESS & FAILURE RECOVERY CHECKS PASSED.`（Worker 峰值 RSS `202.36 MB` / `26.35%`，PG 容器 `80.86 MB`，全栈保守推算 `1819.22 MB` / `44.41% < 80%`，0 OOM，`PASS_2C4G`） |
| 33 | `pnpm ops:backup-drill` | 真实上传 MinIO `work-image-dev`（`backups/pg/2026-12-10/50c70000-6dd5-4a2e-92a6-2143539a2479.dump`，`271,626 bytes`，`424 TOC entries`），恢复至隔离库并通过 7 张核心表行数一致校验、115 条外键核验与复合外键攻击拦截（`durationMs = 1036`） |

---

## 4. 数据库/迁移与安全合规核对

- **迁移稳定性**：全阶段仅包含冻结历史迁移 `0000_ambitious_hellcat.sql` 与 `0001_phase1a_schema_constraints.sql`（37 张表、115 条外键、全部跨用户复合外键与部分唯一索引），全程零历史重写、零 `drizzle-kit push`。
- **凭据与安全底线**：全仓密钥扫描通过；`.env` 零提交；全部第三方凭据与独立备份加密均采用 AES-256-GCM；未启用任何未经人工确认的真实外部远程 MCP 服务或自动发帖行为。

---

## 5. ADR-0001 外部依赖与现场实测边界诚实披露

严格遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md) 与 `AGENTS.md`，以下外部现场能力仍处于 **待运营者提供真实外部资源 / 现场计时后补测** 状态，本报告明确声明**未将其虚报为已现场实测**：

| 外部现场项 | 当前真实状态 | 已交付的工程解耦与即插即用能力 | 现场补测入口 |
| --- | --- | --- | --- |
| **真实巡查数据源（`P0-02` / `P2B-02`）** | 未接入真实外部公开巡检源 | `PatrolSourceAdapter` 契约、50 账号覆盖率口径、同日龄与旧帖回流、漏发多版本匹配均已通过 Mock + PG 16 全量验证，接入真实数据源后替换单个适配器即可生效 | 提供数据源与 50 账号样本后补实现 `P2B-02` |
| **真实生图中转实例（`chatgpt2api`）** | 未接入真实部署实例 | 已在本地 HTTP Stub + 真实 MinIO 下通过 `/models`、`/generations`、`/edits`、幂等锁、`uncertain_timeout` 与迟到隔离验证 | 提供部署地址与测试图片后实测同机位与定行改字画质 |
| **零客官方接口** | 未实测官方接口 | 已交付绑定 `content_hash` 的 `lingke_manual` 人工复查闭环 | 如有官方授权接口可平滑接入 |
| **目标发布手机真机相册保存** | 未在物理手机实测 | 已通过 PC/手机双端 API、分组隔离、无损 ZIP 与 Next.js `/m` 构建验收 | 部署 HTTPS 试运行后在目标真机验证 Web Share 存相册顺序 |
| **PRD §7.2 10 篇人工提效基线与复测** | 待运营者现场计时 | 已提供标准化对照登记模板 [docs/P2D-03-全量回归与10篇提效复测清单.md](../P2D-03-全量回归与10篇提效复测清单.md)（零虚构数字） | 运营者按正常工作日完成基线与工作台 10 篇复测并签认 |

---

## 6. 准出结论、回退提交位置与 `v0.2.0-phase2` 发布待确认项

1. **准出结论**：在 [ADR-0001](../adr/0001-phase0-fallback-decisions.md) 约定的工程交付与解耦边界内，**装修账号内容工作台 V1 第一批 + 第二批（Phase 1A–1D + Phase 2A–2D）全部软件功能、安全边界、备份恢复演练、2C4G 组合压测与全仓 33 个自动化验收套件已 100% 通过**，达到 `P2-GATE` 工程准出标准。
2. **回退提交位置**：若需整体回退 `P2-GATE` 文档提交，可回退至 `develop @ 1fc770a`；历史第一批稳定发布锚点为 `v0.1.0-phase1`。
3. **发布动作待人工显式确认**：按 `AGENTS.md` 规范，本代理**未自主合入 `main`，亦未自主创建或推送 `v0.2.0-phase2` 标签**；请审阅人确认本 PR 合入 `develop` 后，明确指示是否：
   - 发起 `develop -> main` 发布 PR；
   - 基于合入提交创建并推送阶段发布标签 `v0.2.0-phase2`。
