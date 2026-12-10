# P2A-01 执行报告：批量账号导入、精确主页匹配、集中补录与固定发帖名单

> 任务编号：`P2A-01`（Phase 2A 首个任务包）
> 关联 Issue：`#39`
> 任务分支：`feature/account-batch-import-020`
> 基线提交：`develop @ 463cc27`（含里程碑标签 `v0.1.0-phase1`）
> 完成日期：2026-12-08

---

## 1. 交付目标与核心业务规则落实

对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md) 第 3.2 节与第 7.1 节、[技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4）、[详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.1 节以及 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，本任务包完整落地了以下能力：

1. **零外部高危依赖的 Excel `.xlsx` / CSV / TSV 文本解析器**（[spreadsheet-parser.ts](../../apps/api/src/accounts/spreadsheet-parser.ts)）：
   - 严格按**纯文本**读取 `platform_account_code`（保留前导零如 `000001`、长数字不丢精度，自动剥离 Excel 文本前缀单引号 `'`），并主动识别科学计数法损坏（如 `1.23457E+11`）在预览阶段拦截报错；
   - `.xlsx` 解析内置 ZIP 体积（8MB）、条目数（200）、解压体积（单条目 10MB / 总计 20MB）上限与 XML `<!DOCTYPE` / `<!ENTITY` 阻断，防范 Zip Bomb 与 XXE；
   - 支持中英文常见表头自动映射，跳过空行并保留真实表格行号。
2. **批量导入预览与幂等提交**（`POST /api/accounts/import/preview`、`POST /api/accounts/import/commit`）：
   - 按 `(owner_user_id, platform, platform_account_code)` 识别已有账号，**同昵称不同平台号绝不合并**；
   - 重复导入相同表格时不重复建号，且**严格保留**既有账号的 `isMyPostingAccount`（我的发帖名单勾选）、`phoneGroupId`、模板/报价预设以及已绑定的非空 `profileUrl`；
   - 表内重复行（`duplicate_in_file`）、校验失败行（`invalid`）与主页链接归属冲突行逐行标错并跳过，不破坏有效行原子写入。
3. **精确主页匹配与严禁按昵称自动绑定**（[profile-match-adapter.ts](../../apps/api/src/accounts/profile-match-adapter.ts)）：
   - 抽象 `ProfileExactMatchAdapter` 与核心评估器 `evaluateExactProfileMatch`：**仅当外部候选返回精确相等的 `matchedPlatformAccountCode === account.platformAccountCode` 且无多义/归属冲突时才允许自动绑定**；
   - 若仅发现同昵称但平台账号号不匹配的候选，强制返回 `nickname_only_rejected` 并转入 `pending_profile`，严禁按昵称自动绑定；
   - 默认运行态注入 `NoopProfileExactMatchAdapter`（`supportsExactProfileMatch = false`），严格遵守 ADR-0001 诚实标注原则，缺链接账号直接进入「待补主页」。
4. **集中补录待补主页与归属冲突拦截**（`POST /api/accounts/profile-backfill/preview`、`POST /api/accounts/profile-backfill/commit`、`GET /api/accounts/summary`、`GET /api/accounts?profileBindStatus=pending_profile`）：
   - 支持按 `账号号 + Tab/逗号/空格/竖线 + 主页链接` 批量粘贴，逐行预览并检测库内已有绑定、批内重复分配以及外部可核验归属冲突（`url_ownership_conflict`）；
   - 提交后仅更新无冲突行，逐行返回绑定结果与最新 `remainingPendingProfileCount`，已绑定账号照常参与巡查。
5. **批量固定发帖名单与 `/accounts` 工作台升级**（`PATCH /api/accounts/posting-list`、[AccountsWorkbench.tsx](../../apps/web/src/components/AccountsWorkbench.tsx)）：
   - 顶部展示公司账号总数、已绑主页数、待补主页数（点击直达集中补录）与我的固定发帖名单数；
   - 提供「公司账号与发帖名单」「批量导入 Excel / CSV」「集中补主页」「手工建号/编辑」四大视图，支持导入完成后直接勾选发帖名单。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#39` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/accounts.ts](../../packages/shared/src/contracts/accounts.ts) | 新增 `profileBindStatus` 查询筛选、账号汇总、批量导入预览/提交、集中补主页预览/提交、固定发帖名单 Zod 契约 | 允许范围内 |
| [apps/api/src/accounts/profile-match-adapter.ts](../../apps/api/src/accounts/profile-match-adapter.ts) | 新增精确匹配适配器接口、ADR-0001 默认 `NoopProfileExactMatchAdapter` 与严禁按昵称自动绑定核心评估器 | 允许范围内 |
| [apps/api/src/accounts/spreadsheet-parser.ts](../../apps/api/src/accounts/spreadsheet-parser.ts) | 新增零依赖有界 CSV/TSV + `.xlsx` 文本解析器与批量补录粘贴解析器 | 允许范围内 |
| [apps/api/src/accounts/spreadsheet-parser.test.ts](../../apps/api/src/accounts/spreadsheet-parser.test.ts) | 新增 4 项解析器单元测试（BOM/引号/前导零、真实 `.xlsx` 二进制、损坏/XXE 拦截、补录多分隔符） | 允许范围内 |
| [apps/api/src/accounts/service.ts](../../apps/api/src/accounts/service.ts) | 扩展 `AccountsService`：汇总统计、状态筛选、批量导入预览/提交、集中补主页预览/提交、固定发帖名单事务更新 | 允许范围内 |
| [apps/api/src/accounts/routes.ts](../../apps/api/src/accounts/routes.ts) | 注册 6 个新路由并接入 OpenAPI 3.1 与会话/CSRF 守卫 | 允许范围内 |
| [apps/api/src/app.ts](../../apps/api/src/app.ts) | `BuildAppOptions` 支持可选注入 `profileExactMatchAdapter`（默认 `NoopProfileExactMatchAdapter`） | 允许范围内 |
| [apps/api/src/accounts/accounts.integration.ts](../../apps/api/src/accounts/accounts.integration.ts) | 扩展为 12 项真实 PG 16 集成测试（涵盖 50 账号 `.xlsx` 导入、47 绑/3 待补、严禁按昵称绑定、15 发帖号重导保留、集中补录 3→1 与归属冲突拦截） | 允许范围内 |
| [apps/web/src/components/AccountsWorkbench.tsx](../../apps/web/src/components/AccountsWorkbench.tsx) | 升级 `/accounts` 工作台（顶部 KPI 统计、批量导入预览与发帖名单勾选、集中补主页与冲突提示、手工建号/编辑） | 允许范围内 |
| [docs/reports/P2A-01-report.md](./P2A-01-report.md) | 归档 `P2A-01` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 27 passed (27)`，`Tests 74 passed (74)`**（含新增 `spreadsheet-parser.test.ts` 4/4）
- `pnpm build`（5/5 workspace，含 `/accounts` 路由编译）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (69 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 集成测试与回归

```bash
docker compose up -d --wait postgres && \
DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm accounts:test && pnpm p1:gate:test && pnpm db:migrate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/12]: /api/accounts enforces 401 session auth and 403 CSRF_INVALID.
PASS [2/12]: Two same-nickname accounts with distinct leading-zero codes created & preserved cleanly.
PASS [3/12]: Duplicate platformAccountCode rejected with 409 CONFLICT.
PASS [4/12]: Account search by code/nickname, posting-list & profileBindStatus filter verified.
PASS [5/12]: Account profile update, bind status sync & 409 code conflict verified.
PASS [6/12]: Cross-user owner isolation verified (404 on cross-read, isolated uniqueness).
PASS [7/12]: Default ADR-0001 Noop adapter keeps missing-URL rows pending_profile & flags scientific notation/duplicates.
PASS [8/12]: 50-account .xlsx preview verified exact code match (37), strict nickname-only rejection (000048), & leading-zero preservation.
PASS [9/12]: 50-account .xlsx commit created 50 distinct accounts (47 bound, 3 pending_profile).
PASS [10/12]: Re-importing identical 50-account table stayed at 50 accounts, preserved 15 posting selections & 47 bound URLs.
PASS [11/12]: Centralized profile backfill blocked ownership conflicts and reduced pending_profile count 3 -> 1.
PASS [12/12]: Cross-user isolation enforced across posting-list (404) & profile backfill.
ALL 12 PG 16 ACCOUNTS, BATCH IMPORT & EXACT MATCH INTEGRATION CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
ALL 8 PG 16 DDL FREEZE-GATE CHECKS PASSED.
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库迁移**：无新增 SQL 迁移（复用已冻结 `accounts` 表及其唯一键 `uq_accounts_owner_platform_code` 与 `chk_accounts_profile_bind_status`），未触碰任何历史迁移文件。
- **外部配置与 ADR-0001 诚实边界**：当前未接入真实远端巡查/主页匹配数据源（`P0-02` 仍待现场实测），默认使用 `NoopProfileExactMatchAdapter` 诚实返回 `adapterSupportsExactMatch: false`，缺链接账号统一进入「待补主页」通过集中粘贴完成绑定；待 `Phase 2B` 接入真实巡查适配器后，仅需实现 `ProfileExactMatchAdapter` 并注入即可平滑启用自动精确匹配。

---

## 5. 未解决问题、边界说明与回退位置

- **范围边界**：手机分组绑定码与设备审计属于 `P2A-02`，每日排期与替换审计属于 `P2A-03`，均未在本任务包越界实现。
- **回退提交位置**：`develop @ 463cc27`（`v0.1.0-phase1`）。
