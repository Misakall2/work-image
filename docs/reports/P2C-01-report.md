# P2C-01 执行报告：同源批量任务（批量豆包指令 `batch_token`、乱序匹配、缺篇保留、并排对照与单篇退回）

> 任务编号：`P2C-01`（Phase 2C 首个全栈任务包）
> 关联 Issue：`#53`
> 任务分支：`feature/topic-batch-doubao-027`
> 基线提交：`develop @ 203d397`（Phase 2B 可解耦任务全部已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与核心业务口径落实

对照 [装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md)（V1.2 第 5.3 / 7.1 节）与 [详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.3 节，本任务包交付完整的同源批量任务全栈闭环：

1. **同源选题组与并排对照契约及 API**（[packages/shared/src/contracts/topic-groups.ts](../../packages/shared/src/contracts/topic-groups.ts)、[apps/api/src/tasks/topic-groups-service.ts](../../apps/api/src/tasks/topic-groups-service.ts)、[topic-groups-routes.ts](../../apps/api/src/tasks/topic-groups-routes.ts)）：
   - `POST /api/topic-groups/batch-create`：从 1 篇参考作品向 1–20 个目标账号生成共享 `topicGroupId`、各自独立 `accountProfileSnapshot` 与独立工种/开头/主卖点的隔离任务（禁止同批次重复勾选同一账号）；
   - `GET /api/topic-groups`：列出同源批量组与各状态成员统计；
   - `GET /api/topic-groups/:topicGroupId`：并排返回同源各篇稿件的账号、城市、工种、开头切入点、主卖点、草稿正文、`TASK_TOKEN`、最新内置检查（含内部重复率），并自动输出 `siblingWarnings`（当同工种账号开头切入点与主卖点均高度相似，或两篇成稿开头/正文高度接近时给予提醒，供运营者人工判断是否单篇打回）。
2. **批量豆包指令解析增强与缺篇防覆盖护栏**（[packages/shared/src/contracts/doubao.ts](../../packages/shared/src/contracts/doubao.ts)、[apps/api/src/doubao/parser.ts](../../apps/api/src/doubao/parser.ts)、[service.ts](../../apps/api/src/doubao/service.ts)）：
   - 容错识别豆包 Markdown 包装的 `TASK_TOKEN` 标识行（如 `### **[TASK_TOKEN: xxx]**`、`- 【TASK_TOKEN: xxx】`），严格按 `batch_token` 乱序匹配，绝不按返回顺序猜测归属；
   - `batch-parse` 标注每篇任务 `alreadyPopulated`，保留 `missingTasks`（缺篇任务）与 `ambiguousBlocks`（缺失/未知/重复标识块）供人工配对；
   - `batch-import` 拒绝同批次重复映射到同一 `taskId`（`400`），并支持 `skipAlreadyPopulated: true` 在缺篇补回填时自动跳过已有正文的稿件（`skipped_already_populated`），确保绝不误覆盖已成功回填的任务。
3. **单篇退回隔离（PRD §5.3 / §7.3）**：
   - 在同源并排视图中针对单一待审核稿件调用 `POST /api/tasks/:taskId/review/reject` 退回编辑中要求按该号工种重写（即便内部重复率 `< 5%`），同组其余稿件保持 `pending_review` 并可继续独立审核定稿。
4. **全栈同源批量工作台 UI**（[apps/web/src/components/TopicBatchWorkbench.tsx](../../apps/web/src/components/TopicBatchWorkbench.tsx)、[apps/web/src/app/batch/page.tsx](../../apps/web/src/app/batch/page.tsx)、[apps/web/src/app/page.tsx](../../apps/web/src/app/page.tsx)）：
   - 新增 `/batch` 独立工作台并在首页提供「同源批量」导航入口，完整支持同源建组、批量生成/复制带唯一 `TASK_TOKEN` 的豆包指令、乱序/缺篇/人工配对预览、防覆盖一键回填、并排对照各篇工种/开头/主卖点与单篇打回。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#53` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/topic-groups.ts](../../packages/shared/src/contracts/topic-groups.ts)、[doubao.ts](../../packages/shared/src/contracts/doubao.ts)、[index.ts](../../packages/shared/src/contracts/index.ts) | 新增同源选题组并排对照契约，扩展批量豆包 `alreadyPopulated` 与 `skipAlreadyPopulated` 契约 | 允许范围内 |
| [apps/api/src/doubao/parser.ts](../../apps/api/src/doubao/parser.ts)、[parser.test.ts](../../apps/api/src/doubao/parser.test.ts)、[service.ts](../../apps/api/src/doubao/service.ts) | 增强 Markdown `TASK_TOKEN` 识别、重复目标校验与防覆盖保护，补充单元测试 | 允许范围内 |
| [apps/api/src/tasks/topic-groups-service.ts](../../apps/api/src/tasks/topic-groups-service.ts)、[topic-groups-routes.ts](../../apps/api/src/tasks/topic-groups-routes.ts)、[topic-batch.integration.ts](../../apps/api/src/tasks/topic-batch.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts) | 新增同源批量建组、列表与并排对照 API 及 7 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/web/src/components/TopicBatchWorkbench.tsx](../../apps/web/src/components/TopicBatchWorkbench.tsx)、[apps/web/src/app/batch/page.tsx](../../apps/web/src/app/batch/page.tsx)、[apps/web/src/app/page.tsx](../../apps/web/src/app/page.tsx) | 新增 `/batch` 同源批量与并排对照工作台页面及首页入口 | 允许范围内 |
| [apps/api/package.json](../../apps/api/package.json)、[package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增 `topic-batch:test` 脚本并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/reports/P2C-01-report.md](./P2C-01-report.md) | 归档 `P2C-01` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 31 passed (31)`，`Tests 92 passed (92)`**（含 `parser.test.ts` 3/3）
- `pnpm build`（5/5 workspace，含 Next.js 15 `/batch` 页面生产构建）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (95 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 集成测试与回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm topic-batch:test && pnpm templates-doubao:test && pnpm reviews:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
PASS [1/7]: /api/topic-groups* enforces 401 & 403 CSRF.
PASS [2/7]: Batch-created 3 isolated sibling tasks sharing topicGroupId & flagged same-trade similar angle.
PASS [3/7]: Batch-prepared Doubao prompt with 3 unique TASK_TOKENs.
PASS [4/7]: Batch parse matched out-of-order Markdown tokens (s3, s1), kept missing s2 & unmarked ambiguous block.
PASS [5/7]: Partial commit kept missing s2 pending, gap-fill imported s2 & skipped already-populated s1 without overwrite.
PASS [6/7]: Single-sibling rejection returned ONLY s2 to editing while s1 & s3 remained pending_review.
PASS [7/7]: Cross-user isolation enforced (404) on topic groups & batch create.
ALL 7 PG 16 TOPIC-GROUP BATCH & DOUBAO HANDOFF CHECKS PASSED.

ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.
ALL 8 PG 16 REVIEW GATES & IMMUTABLE RELEASE CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库迁移**：无新增 SQL 迁移（复用已冻结 `tasks.topic_group_id`、`task_copy_drafts.batch_token`、`task_copy_versions` 与 `check_runs`），未触碰任何历史迁移文件。
- **外部配置与凭据**：无新增外部依赖或凭据项。

---

## 5. 未解决问题、后续衔接与回退位置

- **后续任务衔接**：下一步按 Phase 2C 路线图推进 **`P2C-02`（Skill 导入、依赖校验、试运行、业务按钮绑定与版本快照执行器）**，随后推进 `P2C-03`（MCP 安全网关）。
- **回退提交位置**：`develop @ 203d397`。
