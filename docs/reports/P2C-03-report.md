# P2C-03 执行报告：MCP 安全网关（Host Allowlist、SSRF 防护、契约哈希锁、输出 Schema 校验与脱敏日志）

> 任务编号：`P2C-03`（Phase 2C 收官任务包）
> 关联 Issue：`#57`
> 任务分支：`feature/mcp-security-gateway-029`
> 基线提交：`develop @ a5abb6c`（`P2C-02` 已合入）
> 完成日期：2026-12-09

---

## 1. 交付目标与核心安全边界落实

对照 [技术架构-数据库设计与开发计划.md](../../技术架构-数据库设计与开发计划.md)（V2.4 第 2.7 / 2.8 节）、[装修账号内容工作台-产品需求文档.md](../../装修账号内容工作台-产品需求文档.md)（V1.2 第 4 / 7.1 节 PRD-13）与 [详细开发实施计划.md](../../详细开发实施计划.md) 第 5.4 / 7.3 节，本任务包基于已冻结的 `tool_connections`、`button_bindings`、`tool_invocation_logs` 与 `check_runs(check_type='mcp')` 表，完整交付远程 MCP 安全网关、Worker `mcp-invoke` 队列执行器与 API 闭环：

1. **共享 MCP 契约、契约哈希锁与 AES-256-GCM 凭据加密**（[packages/shared/src/contracts/mcp.ts](../../packages/shared/src/contracts/mcp.ts)、[mcp.ts](../../packages/shared/src/mcp.ts)、[credentials.ts](../../packages/shared/src/credentials.ts)、[mcp.test.ts](../../packages/shared/src/mcp.test.ts)）：
   - `computeMcpToolContractHash`：纯 TypeScript FIPS 180-4 SHA-256（与 `node:crypto` 字节级一致，兼容 Next.js 前端打包），计算规范化排序后的 `inputSchema` 哈希；
   - `buildMinimalMcpArguments`：严格输入最小化白名单投影（仅允许 `field_mapping` 显式映射且命中安全白名单的任务字段，硬拦截 `phone`、`quote`、`apiKey`、`cookie`、`token` 等敏感键）；
   - `validateAndSanitizeMcpOutput`：严格 Zod Schema 校验外部 MCP 输出并对所有文本字段执行 HTML 实体转义与控制字符剥离；
   - `encryptSharedCredentials` / `decryptSharedCredentials`：完全对齐技术方案 §2.8 二进制格式 `[1B ver=0x01][2B keyVer][12B nonce][16B tag][ciphertext]` 与 `ownerUserId:connectionId:keyVersion` AAD 绑定，运行时通过 `process.getBuiltinModule("node:crypto")` 保持共享包对前端 Webpack 零污染。
2. **Worker MCP 安全网关与 `pg-boss` 队列处理器**（[apps/worker/src/mcp/gateway.ts](../../apps/worker/src/mcp/gateway.ts)、[queue.ts](../../apps/worker/src/mcp/queue.ts)、[gateway.test.ts](../../apps/worker/src/mcp/gateway.test.ts)、[mcp.integration.ts](../../apps/worker/src/mcp/mcp.integration.ts)）：
   - **Host Allowlist + DNS SSRF 防护 + 禁重定向**：生产默认仅允许 `https://` 且命中 `MCP_ALLOWED_HOSTS`；解析 DNS 并硬拦截 `127.0.0.0/8`、`::1`、`10/8`、`172.16/12`、`192.168/16`、`169.254/16`、`100.100.100.200`、`fc00::/7` 等回环/私网/云元数据地址；`redirect: "error"` 阻断自动重定向；
   - **资源与并发上限**：`15s` 超时、`256 KB` 流式读取硬上限、单连接最大并发 `2`、默认 `retry = 0`（幂等只读可选 `retry = 1`）；
   - **`mcp-invoke` 队列闭环**：Worker 端解密凭据执行，核对工具白名单与 `contractHash`（发现漂移时自动置 `button_bindings.status = 'paused_contract_changed'` 并阻断执行），将校验转义后的结果写入 `check_runs(check_type='mcp', content_hash=...)`，同时向 `tool_invocation_logs` 仅落脱敏请求/响应摘要（零 API Key、Cookie、Authorization Header 与敏感正文）。
3. **API 管理接口与真实 PG 16 集成验证**（[apps/api/src/mcp/service.ts](../../apps/api/src/mcp/service.ts)、[routes.ts](../../apps/api/src/mcp/routes.ts)、[mcp.integration.ts](../../apps/api/src/mcp/mcp.integration.ts)）：
   - 交付 7 个端点：`POST /api/mcp/connections`、`GET /api/mcp/connections`、`POST /api/mcp/connections/:connectionId/discover`、`POST /api/mcp/connections/:connectionId/dry-run`、`PUT /api/button-bindings/:buttonKey/mcp`、`POST /api/tasks/:taskId/mcp/run`、`GET /api/mcp/logs`；
   - 全程覆盖 PRD-13 断连/畸形 JSON 保留原稿与恢复重连，以及契约变更自动暂停 `paused_contract_changed` 返回 `409`。

---

## 2. 变更文件清单（核对允许修改范围）

所有变更均严格落在 Issue `#57` 允许修改范围内：

| 文件路径 | 变更说明 | 范围核对 |
| --- | --- | --- |
| [packages/shared/src/contracts/mcp.ts](../../packages/shared/src/contracts/mcp.ts)、[contracts/index.ts](../../packages/shared/src/contracts/index.ts)、[mcp.ts](../../packages/shared/src/mcp.ts)、[mcp.test.ts](../../packages/shared/src/mcp.test.ts)、[credentials.ts](../../packages/shared/src/credentials.ts)、[index.ts](../../packages/shared/src/index.ts) | 新增 MCP Zod 契约、契约哈希锁、输入最小化、输出校验转义、脱敏日志摘要、§2.8 AES-256-GCM 共享加解密及 4 项单元测试 | 允许范围内 |
| [apps/worker/src/mcp/gateway.ts](../../apps/worker/src/mcp/gateway.ts)、[queue.ts](../../apps/worker/src/mcp/queue.ts)、[gateway.test.ts](../../apps/worker/src/mcp/gateway.test.ts)、[mcp.integration.ts](../../apps/worker/src/mcp/mcp.integration.ts)、[apps/worker/package.json](../../apps/worker/package.json) | 实现 Worker MCP 安全网关、2 项网关单元/Mock Server 边界测试、`pg-boss` `mcp-invoke` 队列执行器及 3 项真实 PG 16 集成测试 | 允许范围内 |
| [apps/api/src/mcp/service.ts](../../apps/api/src/mcp/service.ts)、[routes.ts](../../apps/api/src/mcp/routes.ts)、[mcp.integration.ts](../../apps/api/src/mcp/mcp.integration.ts)、[apps/api/src/app.ts](../../apps/api/src/app.ts)、[apps/api/package.json](../../apps/api/package.json) | 实现 7 个 MCP 管理/试运行/按钮绑定/执行/审计日志 API 及 7 项真实 PG 16 集成测试 | 允许范围内 |
| [package.json](../../package.json)、[.github/workflows/ci.yml](../../.github/workflows/ci.yml) | 新增根脚本 `worker:mcp:test`、`mcp:test` 并接入 `workspace-quality-gate` CI 门禁 | 允许范围内 |
| [docs/reports/P2C-03-report.md](./P2C-03-report.md) | 归档 `P2C-03` 执行报告 | 允许范围内 |

---

## 3. 实际执行的检查/测试命令与原始结果

### 3.1 静态检查、单元测试、全工作区构建与 OpenAPI 校验

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build && pnpm openapi:check
```

原始结果（退出码 `0`）：

- `pnpm lint`：**0 errors / 0 warnings**
- `pnpm typecheck`（5/5 workspace）：**全部通过**
- `pnpm test`：**`Test Files 34 passed (34)`，`Tests 100 passed (100)`**（含 `packages/shared/src/mcp.test.ts` 4/4 与 `apps/worker/src/mcp/gateway.test.ts` 2/2）
- `pnpm build`（5/5 workspace，含 Next.js 15 生产构建）：**全部通过**
- `pnpm openapi:check`：**`OK: OpenAPI 3.1.0 generated cleanly (109 paths, 12 component schemas).`**

### 3.2 真实 Docker PostgreSQL 16 + `pg-boss` 集成测试与回归

```bash
docker compose up -d postgres && \
TZ=UTC DATABASE_URL="postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@127.0.0.1:5432/work_image" \
sh -c 'pnpm db:migrate && pnpm worker:mcp:test && pnpm mcp:test && pnpm skills:test && pnpm p1:gate:test' && \
docker compose down -v
```

原始通过回执（退出码 `0`）：

```text
OK: Drizzle migrations applied successfully.

PASS [1/3]: Real pg-boss mcp-invoke decrypted AES-256-GCM key, escaped HTML into check_runs, and wrote zero-secret log.
PASS [2/3]: Malformed MCP JSON logged MCP_MALFORMED_JSON and preserved task draft.
PASS [3/3]: Contract schema drift automatically transitioned button_binding to paused_contract_changed.
ALL 3 PG 16 + PG-BOSS MCP WORKER GATEWAY CHECKS PASSED.

PASS [1/7]: /api/mcp/* enforces 401 & 403 CSRF.
PASS [2/7]: Host allowlist enforced & AES-256-GCM credentials never leaked in API responses.
PASS [3/7]: Tool discovery, minimal-field guard & HTML-escaped dry-run verified.
PASS [4/7]: Bound MCP check_copy executed cleanly and saved check_runs(mcp) bound to contentHash.
PASS [5/7]: Disconnect/malformed MCP errors preserved draft, logged zero secrets, and recovered cleanly.
PASS [6/7]: Reconnect contract drift auto-paused button binding (paused_contract_changed) and blocked run (409).
PASS [7/7]: Cross-user isolation enforced on MCP connections, discovery & audit logs.
ALL 7 PG 16 MCP SECURITY GATEWAY API CHECKS PASSED.

ALL 7 PG 16 SKILL IMPORT, VALIDATION, DRY-RUN & BUTTON BINDING CHECKS PASSED.
ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (in-memory store).
```

---

## 4. 数据库/迁移与外部配置影响

- **SQL 迁移**：本次任务包 **未新增或修改任何 SQL 迁移文件**，完全复用已冻结的 `tool_connections`、`button_bindings`、`tool_invocation_logs` 与 `check_runs` 表结构。
- **外部配置与安全底线**：
  - 生产部署启用远程 MCP 前需通过环境变量显式配置 `MCP_ALLOWED_HOSTS`（逗号分隔白名单主机名）与 `CREDENTIAL_MASTER_KEYS` / `CREDENTIAL_ACTIVE_KEY_VERSION`；
  - 默认严格禁用未授权外部远程 MCP 服务与非 `https://` 连接；测试专用回环标志仅在本地单元/集成测试代码中显式传入，不通过默认环境变量暴露。

---

## 5. 未解决问题、降级边界与回退提交位置

- **历史已确认外部依赖状态（未变更）**：`P0-02`（小红书 / 抖音外部公开巡检源）与 `P2B-02`（真实巡检源适配器替换 Mock）仍保持未实测/可即插即用状态，待运营者提供真实外部巡检数据源后接入。
- **后续演进**：Phase 2C 全部三个任务包（`P2C-01`、`P2C-02`、`P2C-03`）已完成，下一步将按计划进入 **Phase 2D（`P2D-01` 备份恢复与对象存储 GC）**。
- **回退位置**：基线提交为 `develop @ a5abb6c`；如需回退本任务包，可直接关闭 PR 或在合入后执行 `git revert` 对应 merge commit。
