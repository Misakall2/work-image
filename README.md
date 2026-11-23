# 装修账号内容工作台（work-image）

单人多端装修内容运营工作台：围绕一篇小红书图文任务，串起公司 40–50 个账号巡查、固定 10–20 个账号日常选题、豆包写稿交接、文案检查、AI 前后对比图/独立图与报价清单、人工审核定稿、多手机分组取稿及发布回流确认。

- **GitHub 仓库**：<https://github.com/Misakall2/work-image>（私有仓库，默认分支 `main`，集成分支 `develop`）
- **当前阶段**：规划与仓库基线建设阶段（`Phase 0` 外部能力部分实测中，尚未进入业务代码与数据库迁移实现）

---

## 文档入口

所有产品规则、技术契约与 AI 开发流程均以仓库内文档为单一事实源：

| 文档 | 说明 |
| --- | --- |
| [装修账号内容工作台-产品需求文档.md](./装修账号内容工作台-产品需求文档.md) | **PRD V1.2**（4 轮独立评审通过）：业务流程、检查与审核规则、两批交付范围与验收用例 |
| [PLAN.md](./PLAN.md) | 首版需求评审计划与已定口径 |
| [PLAN-REVIEW-LOG.md](./PLAN-REVIEW-LOG.md) | PRD 4 轮独立评审原文与修订记录 |
| [技术架构-数据库设计与开发计划.md](./技术架构-数据库设计与开发计划.md) | **技术方案 V2.4**：确定技术栈、安全规范、数据库表结构与复合外键、DDL 冻结闸门与测试矩阵 |
| [Phase0-联调实测与基线记录.md](./Phase0-联调实测与基线记录.md) | **Phase 0 必需交付物**：生图中转、巡查数据源、零客、目标手机与 10 篇人工基线实测记录 |
| [详细开发实施计划.md](./详细开发实施计划.md) | **AI 开发实施计划（D1.2）**：P0/P1/P2 任务包拆分、Git/PR 规则与阶段验收门槛 |
| [docs/adr/0001-phase0-fallback-decisions.md](./docs/adr/0001-phase0-fallback-decisions.md) | **ADR-0001**：Phase 0 外部依赖未完全实测前的首批降级与解耦决策 |
| [AGENTS.md](./AGENTS.md) | AI 开发代理执行规范、目录边界与禁止事项 |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | 分支命名、提交规范、PR 流程、迁移管理与回退规则 |

---

## 规划中的 Monorepo 目录结构

> 以下业务代码目录将在 `P1A-02`（Monorepo 初始化）及后续 Issue 中分批建立，当前仓库仅包含规划文档与仓库治理基线。

```text
.
├── apps/
│   ├── web/            # Next.js 15 + React 19 前端（电脑端工作台 + 手机端 /m/* 视图）
│   ├── api/            # Fastify 5 REST API、会话/CSRF/ClaimGuard、私有媒体代理
│   └── worker/         # pg-boss 异步队列（生图、图片合成、巡查、MCP 安全网关、备份与 GC）
├── packages/
│   ├── shared/         # 共享 Zod 契约、错误码、OpenAPI 源、纯函数算法（日龄/推荐/5% 查重）
│   └── db/             # Drizzle ORM Schema、顺序 SQL 迁移文件与数据库测试辅助
├── docs/
│   ├── adr/            # 架构决策记录（Architecture Decision Records）
│   └── reports/        # AI 任务执行报告归档（按 <任务编号>-report.md 随 PR 提交）
├── .github/            # Issue / PR 模板与 GitHub Actions CI 工作流
└── .env.example        # 环境变量模板（仅占位符，严禁写入真实凭据）
```

---

## 后续本地启动方式（规划，`P1A-02` 完成后启用）

1. 复制环境变量模板并填入本地开发配置（切勿提交 `.env`）：
   ```bash
   cp .env.example .env
   ```
2. 启动本地基础依赖（PostgreSQL 16 + MinIO）：
   ```bash
   docker compose up -d postgres minio
   ```
3. 安装依赖、执行空库迁移并启动开发服务：
   ```bash
   pnpm install
   pnpm db:migrate
   pnpm dev
   ```
4. 运行本地质量检查：
   ```bash
   pnpm lint
   pnpm typecheck
   pnpm test
   ```

---

## 协作与安全底线

- 严禁向 `main` 或 `develop` 直接推送代码，所有变更必须对应 GitHub Issue，在独立任务分支提交并通过 Pull Request 合并。
- 严禁提交 `.env`、真实 API Key、Cookie、Session、真实密码、外部平台授权信息或生产数据库备份。
- 详细协作与 AI 任务执行规范请阅读 [CONTRIBUTING.md](./CONTRIBUTING.md) 与 [AGENTS.md](./AGENTS.md)。
