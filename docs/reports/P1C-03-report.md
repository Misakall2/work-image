# 任务执行报告 · P1C-03（Issue #23）

| 项目 | 内容 |
| --- | --- |
| **关联 Issue** | `[P1C-03]` 生图中转适配器、AES-256-GCM 凭据加密、防 SSRF 图片校验与对象存储落盘（GitHub Issue `#23`，<https://github.com/Misakall2/work-image/issues/23>） |
| **任务分支** | `feature/image-relay-012`（基于合并 PR `#22` 后的 `develop @ a33bd5c` 切出） |
| **目标分支** | `develop` |
| **执行日期** | 2026-12-01 |
| **基线回退 SHA** | `develop @ a33bd5c` |
| **当前状态** | 已完成本地全量静态检查、单测、构建、真实 Docker MinIO 落盘实测与 8 套 PG 16 回归测试，待远程 CI 验证与审核合并 |

---

## 1. 任务目标与验收核对

实现 Phase 1C 第三项核心能力（`P1C-03`：`apps/worker` 生图中转适配器、媒体安全二次校验、AES-256-GCM 凭据加密与 S3/MinIO 私有对象存储落盘）。严格遵守 [ADR-0001](../adr/0001-phase0-fallback-decisions.md)：不硬编码具体模型名、尺寸与 P95 超时值，**不对未实测的真实线上 `chatgpt2api` 实例做已验证声明**，先通过可解耦 `ImageRelayAdapter` 接口、OpenAI 兼容适配器（对接本地模拟 `chatgpt2api` 服务与真实 Docker MinIO 私有桶）及 `MockImageRelayAdapter` 完备验证全链安全与持久化契约。

| 验收项（来自 Issue #23 / 技术架构 §2.5B & §2.8 / ADR-0001） | 完成情况 | 对应文件 / 证据 |
| --- | --- | --- |
| 共享生图中转契约与媒体安全硬上限常量（`15 MB`、`6000px`、`36M px`、仅 JPEG/PNG/WebP） | 通过 | [image-relay.ts](../../packages/shared/src/contracts/image-relay.ts)、[image-relay.test.ts](../../packages/shared/src/contracts/image-relay.test.ts)（2 条单测全过） |
| AES-256-GCM 二进制封装（`0x01 + uint16 keyVer + 12B nonce + 16B tag + ct`）、AAD 跨用户防平移与 v1 -> v2 无停机轮换 | 通过 | [credentials.ts](../../apps/worker/src/crypto/credentials.ts)、[credentials.test.ts](../../apps/worker/src/crypto/credentials.test.ts)（3 条单测全过） |
| 文件头魔数校验、Sharp 解码防炸弹（拒绝 SVG/伪装 HTML/超 6000px）与防 SSRF 下载（拦截私网/回环/云元数据 IPv4 & IPv6 + IPv4-mapped IPv6） | 通过 | [image-security.ts](../../apps/worker/src/media/image-security.ts)、[image-security.test.ts](../../apps/worker/src/media/image-security.test.ts)（3 条单测全过） |
| `OpenAICompatImageRelayAdapter`：`/v1/models` 模型发现、`/v1/images/generations`（`b64_json`）、`/v1/images/edits`（从私有对象存储读取二进制 multipart 上传 + 临时 `url` 下载二次校验落盘） | 通过 | `PASS [1/6]`–`PASS [3/6]`（[relay.integration.ts](../../apps/worker/src/relay/relay.integration.ts)，真实 Docker MinIO `work-image-dev` 私有桶实测通过） |
| 畸形 SVG 回包拒收（`INVALID_RELAY_IMAGE`）、云元数据 URL 拦截（`SSRF_BLOCKED`）、超时分类（`RELAY_TIMEOUT_UNCERTAIN`）与 `MockImageRelayAdapter` 解耦验证 | 通过 | `PASS [4/6]`–`PASS [6/6]` |

---

## 2. 变更文件清单（全部在 Issue #23 允许范围内）

- `packages/shared/src/contracts/image-relay.ts`、`index.ts`、`image-relay.test.ts`：生图中转与媒体安全上限契约及单测
- `apps/worker/src/crypto/credentials.ts`、`credentials.test.ts`：AES-256-GCM 多版本凭据加解密与密钥轮换模块
- `apps/worker/src/media/image-security.ts`、`image-security.test.ts`、`object-storage.ts`：魔数检测、Sharp 二次校验、防 SSRF 受控下载器与 S3/MinIO 私有对象存储封装
- `apps/worker/src/relay/adapter.ts`、`index.ts`、`relay.integration.ts`：`ImageRelayAdapter`、`OpenAICompatImageRelayAdapter`、`MockImageRelayAdapter` 及 6 项端到端集成测试
- `apps/worker/package.json`、`package.json`、`pnpm-lock.yaml`、`.github/workflows/ci.yml`：添加 `@aws-sdk/client-s3`、`sharp` 及 `worker:relay:test` CI 门禁
- `docs/reports/P1C-03-report.md`：本任务执行报告

---

## 3. 实际执行的检查/测试命令与原始结果

```text
$ pnpm lint -> exit 0 (0 errors)
$ pnpm typecheck -> 5/5 workspace projects Done (exit 0)
$ pnpm test -> Test Files 19 passed (19), Tests 55 passed (55)
$ pnpm build -> 5/5 workspace projects Done (exit 0)
$ pnpm openapi:check -> OK: OpenAPI 3.1.0 generated cleanly (36 paths, 12 component schemas).
$ pnpm worker:relay:test (in-memory store) -> ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.

$ docker compose up -d --wait postgres minio && docker compose up --exit-code-from minio-init minio-init
MinIO private bucket work-image-dev is ready.
$ S3_ENDPOINT=http://127.0.0.1:9000 S3_BUCKET=work-image-dev ... pnpm worker:relay:test
PASS [1/6]: AES-256-GCM decrypted key authenticated /v1/models (live S3/MinIO).
PASS [2/6]: /v1/images/generations (b64_json) validated via Sharp and persisted cleanly.
PASS [3/6]: /v1/images/edits streamed reference binary from private storage and validated URL output.
PASS [4/6]: Malicious SVG relay response rejected with INVALID_RELAY_IMAGE.
PASS [5/6]: Relay returning cloud metadata URL blocked with SSRF_BLOCKED.
PASS [6/6]: Timeout classified as RELAY_TIMEOUT_UNCERTAIN & MockImageRelayAdapter verified.
ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.

$ pnpm db:migrate:test && pnpm auth:test && pnpm accounts:test && pnpm reference-posts:test && pnpm tasks:test && pnpm templates-doubao:test && pnpm checks:test && pnpm quotes:test
ALL 8 PG 16 INTEGRATION SUITES PASSED (0 failures).
```

---

## 4. 数据库/迁移与外部配置影响

- **数据库 Schema / 迁移影响**：无新增迁移。
- **依赖变更**：`apps/worker` 引入 `@aws-sdk/client-s3`（复用工作区版本）与 `sharp`（预编译二进制，无本地原生编译开销），已锁定至 `pnpm-lock.yaml`。
- **CI 变更**：[.github/workflows/ci.yml](../../.github/workflows/ci.yml) 追加自动执行 `pnpm worker:relay:test`。

---

## 5. 未解决问题、降级边界与回退位置

- **Phase 0 未实测声明（ADR-0001）**：本任务仅针对本地模拟 `chatgpt2api` HTTP 服务与本地真实 Docker MinIO 完成端到端验证；真实线上 `chatgpt2api` 实例的可用模型、耗时、并发限流、同机位效果与超时查单能力仍待运营者提供真实部署后完成 `P0-01` 实测。
- **范围边界**：pg-boss 生图队列、活动尝试唯一锁（`uq_active_image_attempt`）与迟到回包隔离（`generation_epoch` / `succeeded_stale`）按计划留待下一任务包 `P1C-04`。
- **回退位置**：基线提交为 `develop @ a33bd5c`；如需整体撤销，可基于 `develop @ a33bd5c` 恢复或对合并提交执行 `git revert`。
