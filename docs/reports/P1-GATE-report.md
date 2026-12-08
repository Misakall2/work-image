# P1-GATE 执行与 Phase 1 第一批端到端验收准出报告

> 任务编号：`P1-GATE`（Phase 1 第一批端到端验收与准出报告）
> 关联 Issue：`#37`
> 任务分支：`qa/phase1-gate-019`
> 基线提交：`develop @ 9fc7d7a`（含 `P1A-01` 至 `P1D-04` 全部 18 个 Phase 1 任务包）
> 验收日期：2026-12-08

---

## 1. 验收范围与基线说明

本报告对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md) 第 7.1 节、[技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4）、[详细开发实施计划.md](../../详细开发实施计划.md) 第 6.4 节及 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，对 Phase 1（第一批单篇闭环）全部能力开展端到端自动化验收与全量实库/实对象存储回归验证。

### Phase 1 已合入任务包基线（`P1A-01`–`P1D-04`）

| 阶段 | 任务包 | 核心交付 | 专项自动化回归套件 |
| --- | --- | --- | --- |
| **Phase 1A** | `P1A-01`–`P1A-05` | 仓库治理、Monorepo、6 类冻结共享 Zod 契约与 OpenAPI 3.1、37 张 Drizzle 表与只向前迁移、Argon2id + Session Cookie + Synchronizer CSRF + 设备吊销 + 限流 | `db:migrate:test`（8/8）、`auth:test`（7/7） |
| **Phase 1B** | `P1B-01`–`P1B-04` | 手工账号资料（同昵称不同平台号隔离）、参考作品与人工修订版本、任务与两层草稿（`409 DRAFT_REVISION_CONFLICT`）、模板版本与豆包交接 | `accounts:test`（6/6）、`reference-posts:test`（6/6）、`tasks:test`（7/7）、`templates-doubao:test`（7/7） |
| **Phase 1C** | `P1C-01`–`P1C-05` | 内置文案检查（900/901 边界、`【待填】`、风险词、多源并集 5% 查重与 `content_hash` 联动）、报价版本失效联动、`ImageRelayAdapter`（AES-256-GCM + SSRF + Sharp 防护）、`pg-boss` 生图队列（幂等锁/`uncertain_timeout`/`generation_epoch` 迟到隔离）、程序化报价清单/叠字/拼图合成与私有媒体代理 | `checks:test`（7/7）、`quotes:test`（6/6）、`worker:relay:test`（6/6）、`worker:queue:test`（5/5）、`worker:compose:test`（6/6）、`images:test`（11/11） |
| **Phase 1D** | `P1D-01`–`P1D-04` | `/review` 审核工作台与 21 类阻断门禁 + 不可变 Release 冻结、统一 `ClaimGuard`（设备吊销/手机分组隔离/修订熔断/北京时间跨日 `428`）、无损 PKZIP 发布包与 `/m` 移动端/PC 领取工作台、人工发布确认 + 链接/作品 ID 补录 + 历史 V1 归属保护 | `reviews:test`（8/8）、`claims:test`（12/12）、`publish:test`（8/8） |

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#37` 允许修改范围内，未触碰任何已推送 SQL 迁移或未授权业务模块：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [apps/api/src/p1-gate.e2e.ts](../../apps/api/src/p1-gate.e2e.ts) | 新增 `P1-GATE` 第一批端到端验收套件（覆盖 PRD 用例 03–11、14、样稿 A/B 全流程、多手机分组、跨日 `428`、无损 ZIP 与设备吊销/退出鉴权；支持真实 S3/MinIO 与内存存储双模式） | 允许范围内 |
| [apps/api/package.json](../../apps/api/package.json) | 新增 `p1:gate:test` 脚本 | 允许范围内 |
| [package.json](../../package.json) | 根工作区新增 `p1:gate:test` 聚合脚本 | 允许范围内 |
| [.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 在 `workspace-quality-gate` CI Job 中新增 `pnpm p1:gate:test` 端到端验收门禁 | 允许范围内 |
| [docs/reports/P1-GATE-report.md](./P1-GATE-report.md) | 归档 Phase 1 第一批端到端验收与准出报告 | 允许范围内 |

---

## 3. PRD §7.1 第一批验收矩阵与 Plan §6.4 准出核对

| 验收项 | 对应 PRD / 计划条款 | 本次验证方式与实测证据 | 结果 |
| --- | --- | --- | --- |
| **账号隔离与报价零沿用** | PRD-03 | `p1-gate.e2e.ts` 创建两个同昵称（`贵阳装修工长`）但小红书号不同（`00123456` / `00998877`）账号，跨账号复用同一参考作品；Task A 填写价格 `68` 后，Task B 导入预设仍保持 `amount = null` | **通过**（真实 PG 16） |
| **豆包交接与字段独立** | PRD-04 | `p1-gate.e2e.ts` 验证 `/doubao/prepare` 注入目标账号与必留词，`/doubao/import` 回填独立 `title`、`body`、`hashtags` 并保持原任务可恢复 | **通过**（真实 PG 16） |
| **字数边界、待填项、风险词与 5% 多源并集查重** | PRD-05 / PRD-06 | `p1-gate.e2e.ts` + `checks:test` 验证 `901` 字超限阻断、`【待填】` 定位、`must_fix` 风险词阻断、`12/240 = 5%` 两源共用同一连续 12 字仅计并集 12 字且列出两个来源、当前任务旧稿不自匹配 100% | **通过**（真实 PG 16） |
| **双设备草稿版本冲突保留** | PRD-11 | `p1-gate.e2e.ts` 验证 PC 端更新草稿后，旧 `expectedRevision` 从移动端提交触发 `409 DRAFT_REVISION_CONFLICT`，且持久化 `conflict_backup` 不丢失双方输入 | **通过**（真实 PG 16） |
| **样稿 A（前后对比图 + 程序化报价清单）** | Plan §6.4 / PRD-07 | `p1-gate.e2e.ts`（连接真实 MinIO `work-image-dev`）+ `images:test` + `worker:compose:test` 验证前图 A 切换至前图 B 级联标记 `after` 槽位 `needsRecheck = true`、报价改价失效与 `quote_card` 确认后冻结 V1 | **通过**（真实 PG 16 + MinIO） |
| **样稿 B（独立案例图 + 失败/超时恢复）** | Plan §6.4 / PRD-08 | `p1-gate.e2e.ts` + `worker:queue:test` 验证独立案例 `standalone` 模式、`uncertain_timeout` 刷新重提交被拒绝（`409` 不重复生图）、显式 `forceNewAttempt: true` 人工确认后新建尝试并完成 V1 冻结 | **通过**（真实 PG 16 + `pg-boss`） |
| **审核定稿、修订熔断与 V2 改价换封面** | Plan §6.4 / PRD-09 | `p1-gate.e2e.ts` + `reviews:test` 验证发起修订后 V1 立即 `active -> suspended`，所有领取/复制/原图/发布包接口返回 `409 RELEASE_SUSPENDED`；改价（`68 -> 88`）+ 调换封面与顺序 + 重跑检查后冻结 V2，V1 转为 `superseded` 且历史快照完整保留 | **通过**（真实 PG 16 + MinIO） |
| **多手机分组、跨日核价、PC/手机同源领取、无损 ZIP 与发布确认** | Plan §6.4 / PRD-10 | `p1-gate.e2e.ts` + `claims:test` + `publish:test` 验证：手机 A1 仅见 A 组、手机 B1 不可见/不可领 A 组（`403`）；跨北京时间午夜触发 `428 PRICE_CONFIRM_REQUIRED` 且确认后跨设备同日复用；手机与 PC 读取完全一致的 V2 定稿与清晰小红书号；`bundle.zip` 仅含 UTF-8 `文案.txt` 与按序原图（Store 模式字节逐位一致、零内部审核备注）；人工标记发布后立即移出待发列表，支持补录链接/作品 ID 与漏点历史 V1 归属保护 | **通过**（真实 PG 16 + MinIO） |
| **中转安全与退出/吊销私有素材拦截** | PRD-14 | `worker:relay:test`（真实 MinIO 跑通 `/v1/models`、`/v1/images/generations`、`/v1/images/edits`、SVG 拦截、SSRF 拦截与超时分类）+ `p1-gate.e2e.ts` 验证吊销设备访问私有原图返回 `403 DEVICE_REVOKED`、退出登录返回 `401` | **通过（受限说明见第 6 节）** |

> **注**：PRD §7.1 中的 `PRD-01`（全天巡查）、`PRD-02`（巡查快照筛选）、漏点发布巡查自动疑似匹配、`PRD-12`（Skill 接入）、`PRD-13`（MCP 接入）均属于 **Phase 2（第二批）** 交付范围，将在 `Phase 2A`–`Phase 2D` 实现与验收。

---

## 4. 实际执行的检查/测试命令与原始结果

### 4.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

执行命令：

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果摘要（退出码 `0`）：

- `pnpm lint`（`eslint .`）：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace：`shared`、`db`、`web`、`worker`、`api`）：**全部通过**
- `pnpm test`（Vitest v3.2.7）：**`Test Files 26 passed (26)`，`Tests 70 passed (70)`**
- `pnpm build`（5/5 workspace，含 Next.js 15 全部 8 条路由静态/动态产物编译）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (63 paths, 12 component schemas).`**

### 4.2 真实 Docker PostgreSQL 16 + 真实 MinIO（`work-image-dev`）+ 真实 `pg-boss` 全量 16 套件回归

在本地启动 `postgres:16-alpine`、`cgr.dev/chainguard/minio:latest` 与 `minio-init` 容器后，以真实 S3/MinIO 凭据（`docker-compose.yml` 本地占位开发凭据）与真实 PostgreSQL 16 数据库执行全部 16 个集成与端到端套件（测试结束后执行 `docker compose down -v` 清理容器与卷）：

```bash
docker compose up -d --wait postgres minio && \
docker compose up --exit-code-from minio-init minio-init && \
DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
S3_ENDPOINT="http://127.0.0.1:9000" \
S3_REGION="us-east-1" \
S3_BUCKET="work-image-dev" \
S3_ACCESS_KEY_ID="CHANGE_ME_S3_ACCESS_KEY" \
S3_SECRET_ACCESS_KEY="CHANGE_ME_S3_SECRET_KEY" \
sh -c 'pnpm worker:relay:test && pnpm p1:gate:test && pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test && pnpm images:test && pnpm reviews:test && pnpm claims:test && pnpm publish:test && pnpm worker:queue:test && pnpm worker:compose:test'
```

原始结果摘要（**16/16 套件全部通过，退出码 `0`，合计 119 项集成/E2E 断言**）：

| 序号 | 测试套件 | 原始通过回执 |
| --- | --- | --- |
| 1 | `pnpm worker:relay:test` | `ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.`（真实 S3/MinIO） |
| 2 | `pnpm p1:gate:test` | `ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (live S3/MinIO (work-image-dev)).`（9 大 PRD 场景全绿） |
| 3 | `pnpm db:migrate:test` | `ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.` |
| 4 | `pnpm auth:test` | `ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.` |
| 5 | `pnpm accounts:test` | `ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.` |
| 6 | `pnpm reference-posts:test` | `ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.` |
| 7 | `pnpm tasks:test` | `ALL 7 PG 16 TASKS & DRAFTS INTEGRATION CHECKS PASSED.` |
| 8 | `pnpm templates-doubao:test` | `ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.` |
| 9 | `pnpm checks:test` | `ALL 7 PG 16 COPY CHECKS & RISK-WORD RULES INTEGRATION CHECKS PASSED.` |
| 10 | `pnpm quotes:test` | `ALL 6 PG 16 QUOTES & VERSION INVALIDATION INTEGRATION CHECKS PASSED.` |
| 11 | `pnpm images:test` | `ALL 11 PG 16 IMAGE SLOTS, QUOTE COMPOSE & MEDIA PROXY CHECKS PASSED.` |
| 12 | `pnpm reviews:test` | `ALL 8 PG 16 REVIEW GATES & IMMUTABLE RELEASE CHECKS PASSED.` |
| 13 | `pnpm claims:test` | `ALL 12 PG 16 CLAIMGUARD, READY LIST & RELEASE BUNDLE CHECKS PASSED.` |
| 14 | `pnpm publish:test` | `ALL 8 PG 16 PUBLISH CONFIRMATION & HISTORICAL ATTRIBUTION CHECKS PASSED.` |
| 15 | `pnpm worker:queue:test` | `ALL 5 PG 16 + PG-BOSS IMAGE QUEUE & LATE-RESULT ISOLATION CHECKS PASSED.` |
| 16 | `pnpm worker:compose:test` | `ALL 6 PG 16 + PG-BOSS QUOTE RENDERING & IMAGE EDIT COMPOSITION CHECKS PASSED.` |

`pnpm p1:gate:test` 逐场景原始日志：

```text
PASS [PRD-03]: Same-nickname distinct XHS IDs, cross-account reference reuse & NULL-amount quote isolation verified.
PASS [PRD-04]: Doubao prompt preparation and copy import saved cleanly with independent title/body/hashtags.
PASS [PRD-05/06]: 901-char limit, 【待填】, must_fix risk word & 12/240=5% multi-source union dedup verified.
PASS [PRD-11]: Dual-device stale save triggered 409 DRAFT_REVISION_CONFLICT and preserved conflict_backup.
PASS [PRD-07]: Sample A (before_after) parent switch cascade + quote_card confirmation verified (live S3/MinIO (work-image-dev)).
PASS [PRD-08]: Sample B (standalone) uncertain_timeout refresh guard and explicit forceNewAttempt retry verified.
PASS [PRD-09]: Revision suspended V1 across all claim/bundle routes and froze V2 with new price & swapped cover.
PASS [PRD-10]: Multi-phone-group isolation, cross-day 428, identical PC/mobile copy & lossless ZIP, manual publish & backfill verified.
PASS [PRD-14]: Revoked device (403 DEVICE_REVOKED) & logged-out session (401) blocked from private media assets.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (live S3/MinIO (work-image-dev)).
```

---

## 5. 数据库/迁移与外部配置影响

- **数据库迁移**：无新增迁移，严格遵守“只向前不修改历史迁移”底线（`0000_ambitious_hellcat.sql` 与 `0001_phase1a_schema_constraints.sql` 保持原样且在空库重新迁移通过）。
- **GitHub Actions CI**：在 `.github/workflows/ci.yml` 的 `workspace-quality-gate` 任务中接入 `pnpm p1:gate:test`，后续所有 PR 均自动执行 Phase 1 端到端防回归验证。
- **凭据安全**：未读取、打印或提交任何 `.env` 或真实生产凭据；本地 MinIO 测试仅使用 `docker-compose.yml` 内置开发占位值。

---

## 6. 未解决问题、ADR-0001 降级边界与实测缺口声明

严格遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md) 第 3 节“诚实标注状态”约束，以下 Phase 0 外部现场能力**尚未在真实外部环境实测**，本次 `P1-GATE` 报告**不将其宣称为已实测通过**：

| 外部依赖 / Phase 0 项目 | 当前真实状态 | Phase 1 已落地的工程解耦与兜底能力 | 后续补测前提 |
| --- | --- | --- | --- |
| **生图中转真实部署 (`P0-01` / `P0-02`)** | **未接入真实远端部署**（本测试使用本地 HTTP Stub 模拟 `chatgpt2api` 契约 + 真实 MinIO 存储） | `ImageRelayAdapter`、AES-256-GCM 凭据加密、SSRF/SVG 安全校验、`uq_active_image_attempt` 幂等锁、`uncertain_timeout` 人工重试门禁、`generation_epoch` 迟到隔离、程序化 `quote_card`/`quote_overlay` 自建报价清单均已通过真实 PG 16 + `pg-boss` + MinIO 验证；`quote_edited` 按 ADR-0001 提供整图一次性确认与风险提示 | 运营者提供真实中转地址与模型测试样本后补跑 `P0-01`/`P0-02`，实测同机位保真度与定行改字旁行稳定性 |
| **零客查词外部接口 (`P0-03`)** | **未实测官方接口** | 已按 ADR-0001 完整落地 `lingke_manual` 人工复核路径并强绑定当前 `content_hash`，改一字即失效 | 如有官方授权接口再按 ADR 升级 |
| **目标发布手机真机浏览器 (`P0-04`)** | **未在真机实测**（已通过 API、`/m` 页面编译与 PC/手机双 Session 端到端契约测试） | `/m` 移动端工作台默认提供 HTTPS 单张按序原图查看/保存 + 手动/一键复制 + 无损 ZIP 下载；Web Share 多图分享仅作渐进增强 | 部署至 HTTPS 试运行环境后在目标发布手机验证剪贴板、系统保存与原图清晰度 |
| **10 篇人工操作提效基线 (`P0-05`)** | **未采集** | 保持空白，未预设或编造任何节省分钟数或提效比例 | 由运营者在正常工作日完成 10 篇基线计时并回填 [Phase0-联调实测与基线记录.md](../../Phase0-联调实测与基线记录.md) |

---

## 7. 准出结论、回退位置与里程碑打标建议

1. **准出结论**：在 [ADR-0001](../adr/0001-phase0-fallback-decisions.md) 约定的第一批工程交付边界内，Phase 1（`P1A-01`–`P1D-04` + `P1-GATE`）已通过全部静态检查、70 项单元测试、5 工作区构建、OpenAPI 3.1 契约检查以及 16 项真实 PostgreSQL 16 / MinIO / `pg-boss` 集成与端到端验收套件，**具备合入 `develop` 并开启 Phase 2A（`P2A-01`）的工程准出条件**。
2. **回退提交位置**：若需整体回退 `P1-GATE` 变更，可直接回退至合并前基线 `develop @ 9fc7d7a`。
3. **里程碑标签待人工确认**：按 `AGENTS.md` 规范，本代理**未自主创建或推送 `v0.1.0-phase1` 标签**；建议审阅人确认本 PR 合入 `develop` 后，再决定是否基于合并提交打 `v0.1.0-phase1` 标签，随后进入 Phase 2A（批量账号导入、手机分组与每日排期）。
