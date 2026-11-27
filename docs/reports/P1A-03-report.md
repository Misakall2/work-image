# 任务执行报告 · P1A-03（Issue #5）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1A-03]` Shared 6 类高风险 API 契约与 Fastify OpenAPI 生成（GitHub Issue `#5`，<https://github.com/Misakall2/work-image/issues/5>） |
| **任务分支** | `feature/shared-contracts-openapi-003`（基于合并 PR `#4` 后的 `develop @ 28e96ec` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-11-27 |
| **基线回退 SHA** | `develop @ 28e96ec` |
| **当前状态** | 已完成本地全量检查与 OpenAPI 3.1 校验，待远程 GitHub Actions 校验与审核合并 |

---

## 1. 任务目标与验收核对

确立 `packages/shared/src/contracts/` 为前后端与 API 的唯一契约事实源（共享枚举、通用分页与错误响应、技术方案 §2.9 规定的 6 类高风险状态与幂等 Zod Schema），并在 `apps/api` 接入 `fastify-type-provider-zod`、`@fastify/swagger`（OpenAPI 3.1）与统一契约错误处理。

| 验收项（来自 Issue #5） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 冻结共享枚举、通用分页与统一错误外层结构 | 通过 | [enums.ts](../../packages/shared/src/contracts/enums.ts)、[common.ts](../../packages/shared/src/contracts/common.ts) |
| 冻结技术方案 §2.9 全部 6 类高风险状态与幂等 Zod 契约 | 通过 | [high-risk.ts](../../packages/shared/src/contracts/high-risk.ts)（含 `403 CSRF_INVALID/DEVICE_REVOKED`、`409 RELEASE_SUSPENDED/RELEASE_SUPERSEDED`、`428 PRICE_CONFIRM_REQUIRED`、`409 DRAFT_REVISION_CONFLICT`、`409 SCHEDULE_CONFLICT`、`202/200` 生图幂等与 `uncertain_timeout` 约束） |
| 单元测试覆盖合法与非法边界样例 | 通过 | [contracts.test.ts](../../packages/shared/src/contracts/contracts.test.ts)（8 条契约用例全过） |
| `apps/api` 接入 `fastify-type-provider-zod` + `@fastify/swagger` 输出 OpenAPI 3.1 | 通过 | [openapi.ts](../../apps/api/src/openapi.ts)、[app.ts](../../apps/api/src/app.ts)、[openapi-check.ts](../../apps/api/src/openapi-check.ts)（`GET /openapi.json` 输出 OpenAPI `3.1.0`，含 2 条系统路径与 12 个冻结组件 Schema） |
| Fastify 统一错误处理返回带 `requestId` 的脱敏契约错误 | 通过 | [errors.ts](../../apps/api/src/errors.ts)、[app.test.ts](../../apps/api/src/app.test.ts)（实测 `400` 校验错误、`404`、`409`、`428` 与 `500` 凭据脱敏） |
| 严格遵守禁止事项与修改范围 | 通过 | 未创建业务表 Schema/SQL migration（留给 `P1A-04`）、未实现登录认证（留给 `P1A-05`）、未新增业务页面、未手写独立 API 文档 |

---

## 2. 变更文件清单（全部在 Issue #5 允许范围内）

- `packages/shared/src/contracts/enums.ts`：15 个核心业务领域枚举 Zod Schema 与类型导出
- `packages/shared/src/contracts/common.ts`：UUID / SHA-256 / 北京自然日原语、分页查询与分页响应工厂、统一错误码与 `GenericApiErrorSchema`
- `packages/shared/src/contracts/high-risk.ts`：6 类高风险错误与生图幂等契约 Schema、细粒度业务不变量（`superRefine`）与 `HTTP_STATUS_BY_HIGH_RISK_CODE` 映射
- `packages/shared/src/contracts/index.ts` 与 `packages/shared/src/index.ts`：统一导出入口
- `packages/shared/src/contracts/contracts.test.ts`：通用分页/错误与 6 类高风险契约的正反向解析测试
- `apps/api/src/errors.ts`：`AppContractError`、5 类高风险错误工厂与 Fastify 统一错误处理/404 处理器
- `apps/api/src/openapi.ts`：`@fastify/swagger`（OpenAPI 3.1.0）、12 个核心组件 Schema 转换与 `GET /openapi.json`
- `apps/api/src/app.ts`：启用 `validatorCompiler` / `serializerCompiler`、`ZodTypeProvider`、插件化注册系统路由以保障 OpenAPI 完整捕获
- `apps/api/src/openapi-check.ts`：离线 OpenAPI 3.1 完整性校验脚本
- `apps/api/src/app.test.ts`：补充 OpenAPI 3.1 与统一契约错误处理集成测试
- `apps/api/package.json`、`package.json`、`pnpm-lock.yaml`：新增 `@fastify/swagger`、`fastify-type-provider-zod`、`zod-to-json-schema` 与 `pnpm openapi:check` 脚本
- `docs/reports/P1A-03-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint
(exit code 0, 0 errors)

$ pnpm typecheck
Scope: 5 of 6 workspace projects — all Done (exit code 0)

$ pnpm test
Test Files  7 passed (7)
     Tests  22 passed (22)

$ pnpm build
packages/shared, packages/db, apps/web (Next.js 15.5.29), apps/api, apps/worker — all Done (exit code 0)

$ pnpm openapi:check
OK: OpenAPI 3.1.0 generated cleanly (2 paths, 12 component schemas).
```

> 本地调试中提前发现并修复 1 处 Fastify 插件时序问题：`@fastify/swagger` 需先完成插件加载再注册路由，否则 `onRoute` 无法捕获同步注册的系统路由；已将路由收敛至 `registerOpenApi(app)` 之后的插件作用域，并通过 `app.test.ts` 与 `openapi:check` 双重验证。

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无（留待 `P1A-04`）。
- **外部配置影响**：无；未改动 `.env.example`、`docker-compose.yml` 或任何 Phase 0 外部依赖配置。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 边界维持不变**：遵循 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)，未虚标任何未实测外部能力。
- **下一步依赖**：合并本 PR 后可推进 `P1A-04`（Drizzle 全量业务表 Schema + 顺序 SQL 迁移与 PG 16 冻结闸门测试），随后进入 `P1A-05`（登录、Session、Synchronizer CSRF 与限流）。
- **回退位置**：基线提交为 `develop @ 28e96ec`；如需撤销，可基于 `develop @ 28e96ec` 恢复或对合并提交执行 `git revert`。
