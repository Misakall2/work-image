# CONTRIBUTING.md · 协作、Git 与变更管理规范

本仓库采用 **Issue 驱动 + 分支隔离 + Pull Request 审核 + CI 门禁** 的开发模式。所有文档、代码、数据库迁移、配置模板与测试均以 GitHub 仓库（<https://github.com/Misakall2/work-image>）为唯一远程事实源。

---

## 1. 分支模型与命名规范

| 分支类型 | 命名格式 | 用途与规则 |
| --- | --- | --- |
| 默认发布分支 | `main` | 只接受经验收通过的 Pull Request 合并，禁止直接推送与强制推送 |
| 集成分支 | `develop` | 合并已通过 CI 与人工审核的任务分支，禁止直接推送与强制推送 |
| 功能分支 | `feature/<模块>-<任务号>` | 例如 `feature/repo-baseline-001`、`feature/auth-session-005` |
| 修复分支 | `fix/<模块>-<任务号>` | 例如 `fix/image-timeout-014` |
| 数据库变更分支 | `db/<任务号>-<简短说明>` | 涉及 Schema 与 migration 的独立变更必须清晰标识 |
| 阶段发布标签 | `v0.1.0-phase1`、`v0.2.0-phase2` | 仅在阶段验收全部通过后由审核人创建并注明验收范围与已知限制 |

---

## 2. 提交信息规范

统一使用 `<type>(<scope>): <summary>`，每次提交只表达一个可独立回滚的原子意图：

- 允许的 `type`：`feat`、`fix`、`db`、`test`、`docs`、`refactor`、`chore`。
- 示例：`chore(repo): add github baseline templates and ci workflow`、`db(schema): add initial drizzle migrations`。
- 数据库迁移、业务逻辑和大范围格式化应拆分为不同提交，方便定位与回退。
- 任务中途暂停时，使用明确前缀 `wip(<scope>): ...` 提交并推送到当前任务分支保存现场，禁止直接丢弃本地改动。

---

## 3. Issue 与 Pull Request 流程

1. 每个开发任务必须先创建边界清晰的 GitHub Issue（使用 `.github/ISSUE_TEMPLATE/` 模板），禁止把整周不相关工作打包进单个 Issue。
2. 从最新 `develop` 切出对应任务分支，严格只在 Issue 规定的允许修改范围内操作。
3. 提交前必须完成：
   - `git status` 与 `git diff` 自检，确认无多余文件与敏感信息；
   - 运行 Issue 指定的全部本地检查与测试命令。
4. 推送分支并创建 Pull Request（完整填写 `.github/pull_request_template.md`，并在 `docs/reports/<任务编号>-report.md` 归档本次任务执行报告），等待 CI 全部通过及人工审核确认后合并。
5. 合并后删除远程与本地功能分支，并关闭关联 Issue。

---

## 4. 数据库迁移管理规则（Phase 1A-04 起生效）

- 全部 Schema 变更必须通过 `drizzle-kit generate` 生成顺序 SQL migration 文件并随对应 PR 一起提交。
- 严禁在生产环境使用 `drizzle-kit push` 跳过迁移文件。
- 严禁修改、重命名或删除已推送至共享分支的旧 migration 文件；需要修正时必须新增向前修复 migration，并在 PR 描述中说明数据影响与升级风险。
- 任何涉及数据库迁移的 PR 必须在独立 PostgreSQL 16 容器中验证**空库全量迁移**与**上一版本增量升级**。

---

## 5. 回退与恢复规则

- **发现缺陷**：优先基于最新共享分支创建 `fix/...` 分支通过 PR 向前修复，保留完整问题与修复历史。
- **需要回退代码**：基于 GitHub 上已验证的提交 SHA 或阶段标签创建回退分支，通过 `git revert` 生成新提交并经 PR 合并；严禁对 `main` 或 `develop` 使用 `git push --force`。
- **数据库回退**：已执行到环境的 migration 不通过删文件回退，必须编写向前补偿 migration 或按备份恢复方案（见 [技术架构-数据库设计与开发计划.md §4](./技术架构-数据库设计与开发计划.md)）恢复。
- **本地误删恢复**：以远程分支或最近一次已推送提交为准恢复工作区。

---

## 6. 凭据与安全规范

- 禁止将 `.env`、`.env.local`、`.env.secrets`、`*.pem`、`*.key`、API Key、Cookie、Session、真实密码、外部平台抓取凭据及生产数据提交到仓库。
- 新增环境变量时，必须同步更新 `.env.example`（仅写入变量名、用途注释和安全占位符）。
