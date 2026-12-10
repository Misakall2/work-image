import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  BatchImportDoubaoResponseSchema,
  BatchParseDoubaoResponseSchema,
  BatchPrepareDoubaoResponseSchema,
  CreateTemplateVersionResponseSchema,
  DraftRevisionConflictErrorSchema,
  GenericApiErrorSchema,
  ImportDoubaoCopyResponseSchema,
  PrepareDoubaoPromptResponseSchema,
  ReferencePostDetailResponseSchema,
  TaskDetailResponseSchema,
  TemplateDetailResponseSchema,
} from "@work-image/shared";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";

function extractCookieValue(setCookieHeader: string | string[] | undefined, name: string): string {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  for (const entry of list) {
    const firstPart = entry.split(";")[0]?.trim() ?? "";
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart.slice(name.length + 1);
    }
  }
  throw new Error(`Cookie ${name} not found in Set-Cookie header`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for templates-doubao integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  const app = buildApp({
    logLevel: "silent",
    db,
    authConfig: {
      cookieName: "wi_session",
      cookieSecure: false,
      absoluteTtlDays: 30,
      idleTtlDays: 7,
      csrfHmacKey: resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY"),
      allowedOrigins: parseAllowedOrigins("http://localhost:3000"),
    },
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 1 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 1 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 1 }),
    },
  });

  try {
    const pwHash = await hashPassword("OperatorPass!2026");
    await db.insert(users).values([
      { username: "operator_a", passwordHash: pwHash },
      { username: "operator_b", passwordHash: pwHash },
    ]);

    const unauth = await app.inject({ method: "GET", url: "/api/templates" });
    assert.equal(unauth.statusCode, 401);

    const loginA = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_a", password: "OperatorPass!2026", deviceName: "PC A" },
    });
    const cookieA = extractCookieValue(loginA.headers["set-cookie"], "wi_session");
    const csrfA = AuthSessionResponseSchema.parse(loginA.json()).csrfToken;

    const loginB = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_b", password: "OperatorPass!2026", deviceName: "PC B" },
    });
    const cookieB = extractCookieValue(loginB.headers["set-cookie"], "wi_session");
    const csrfB = AuthSessionResponseSchema.parse(loginB.json()).csrfToken;

    const headersA = {
      origin: "http://localhost:3000",
      cookie: `wi_session=${cookieA}`,
      "x-csrf-token": csrfA,
    };
    const headersB = {
      origin: "http://localhost:3000",
      cookie: `wi_session=${cookieB}`,
      "x-csrf-token": csrfB,
    };

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/templates",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA}` },
      payload: { name: "无CSRF", contentBody: "测试" },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/templates enforces 401 session auth and 403 CSRF_INVALID.");

    // Create two accounts for Operator A (Acc 1 XHS, Acc 2 Douyin)
    const acc1 = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: headersA,
          payload: {
            platform: "xhs",
            platformAccountCode: "xhs_001",
            nickname: "贵阳老王瓦工",
            city: "贵阳",
            tradeRole: "瓦工",
          },
        })
      ).json(),
    ).account;

    const acc2 = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: headersA,
          payload: {
            platform: "douyin",
            platformAccountCode: "dy_002",
            nickname: "杭州李工长",
            city: "杭州",
            tradeRole: "工长",
          },
        })
      ).json(),
    ).account;

    // Seed a reference post & two tasks
    const refPost = ReferencePostDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/reference-posts",
          headers: headersA,
          payload: {
            accountId: acc1.id,
            title: "卫生间砖缝发黑返工案例",
            body: "老房防水没刷到1.8米且美缝潮湿施工导致发黑，铲除重做后彻底解决。",
          },
        })
      ).json(),
    ).post;

    const task1 = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersA,
          payload: {
            accountId: acc1.id,
            referencePostId: refPost.id,
            topicAngle: "老王教你卫生间美缝防霉",
            confirmedFacts: ["防水涂刷高度1.8米", "清理缝隙干燥48小时再美缝"],
          },
        })
      ).json(),
    ).task;

    const task2 = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersA,
          payload: {
            accountId: acc2.id,
            referencePostId: refPost.id,
            topicAngle: "工长拆解卫生间翻新返工成本",
          },
        })
      ).json(),
    ).task;

    // 2. Create account-scoped writing template (bound ONLY to acc1) -> v1, then append v2
    const tplCreateRes = await app.inject({
      method: "POST",
      url: "/api/templates",
      headers: headersA,
      payload: {
        kind: "writing",
        name: "贵阳瓦工专属规则",
        isGlobal: false,
        boundAccountIds: [acc1.id],
        contentBody: "V1规则：用{{city}}{{trade_role}}口吻写{{topic_angle}}，参考：{{reference_title}}",
      },
    });
    assert.equal(tplCreateRes.statusCode, 201);
    const tpl1 = TemplateDetailResponseSchema.parse(tplCreateRes.json()).template;
    assert.equal(tpl1.latestVersionNo, 1);
    const tplV1Id = tpl1.latestVersionId;

    // Unbound account acc2 cannot use acc1-only template -> 400 VALIDATION_ERROR
    const forbiddenUse = await app.inject({
      method: "POST",
      url: `/api/tasks/${task2.id}/doubao/prepare`,
      headers: headersA,
      payload: { templateId: tpl1.id },
    });
    assert.equal(forbiddenUse.statusCode, 400);
    assert.equal(GenericApiErrorSchema.parse(forbiddenUse.json()).code, "VALIDATION_ERROR");

    // Bound account acc1 prepares Doubao prompt using v1 -> persisted on task_copy_drafts
    const prep1Res = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/doubao/prepare`,
      headers: headersA,
      payload: { templateId: tpl1.id },
    });
    assert.equal(prep1Res.statusCode, 200);
    const prep1 = PrepareDoubaoPromptResponseSchema.parse(prep1Res.json());
    assert.equal(prep1.templateVersionId, tplV1Id);
    assert.ok(prep1.renderedPrompt.includes("V1规则：用贵阳瓦工口吻写老王教你卫生间美缝防霉"));
    assert.ok(prep1.renderedPrompt.includes(`[TASK_TOKEN: ${prep1.batchToken}]`));

    // Append immutable v2 to template -> old task1 draft still retains v1 prompt & templateVersionId!
    const v2Res = await app.inject({
      method: "POST",
      url: `/api/templates/${tpl1.id}/versions`,
      headers: headersA,
      payload: {
        contentBody: "V2升级规则：{{city}}{{trade_role}}新版结构，事实：{{confirmed_facts}}",
      },
    });
    assert.equal(v2Res.statusCode, 201);
    const tplAfterV2 = CreateTemplateVersionResponseSchema.parse(v2Res.json());
    assert.equal(tplAfterV2.version.versionNo, 2);
    assert.equal(tplAfterV2.template.versions.length, 2);

    const task1Refetch = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task1.id}`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).task;
    assert.equal(task1Refetch.draft.templateVersionId, tplV1Id);
    assert.ok(task1Refetch.draft.doubaoPromptRendered?.includes("V1规则"));
    console.log(
      "PASS [2/7]: Immutable template v1/v2, account binding enforcement, and historical prompt preservation verified.",
    );

    // 3. Single Doubao copy import creates immutable `doubao_import` version preserving prompt & templateVersionId
    const import1Res = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/doubao/import`,
      headers: headersA,
      payload: {
        expectedRevision: 1,
        title: "贵阳老房卫生间美缝发黑，老王教你两步避坑",
        body: "很多业主贴完砖急着做美缝，缝隙里潮气没干透，过半年全发黑。记住先刷1.8米防水再晾干48小时。",
        hashtags: ["贵阳装修", "卫生间美缝"],
      },
    });
    assert.equal(import1Res.statusCode, 201);
    const import1 = ImportDoubaoCopyResponseSchema.parse(import1Res.json());
    assert.equal(import1.draft.revision, 2);
    assert.equal(import1.taskWorkStatus, "editing");
    assert.equal(import1.version.versionKind, "doubao_import");
    assert.equal(import1.version.isCurrent, true);
    assert.equal(import1.version.templateVersionId, tplV1Id);
    assert.ok(import1.version.doubaoPromptRendered?.includes("V1规则"));
    console.log(
      "PASS [3/7]: Single Doubao copy import persisted draft rev 2 and immutable doubao_import snapshot.",
    );

    // 4. Stale revision on single Doubao import triggers 409 DRAFT_REVISION_CONFLICT + conflict_backup
    const staleImport = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/doubao/import`,
      headers: headersA,
      payload: {
        expectedRevision: 1,
        title: "过期回填标题",
        body: "过期回填正文必须被保留为冲突备份",
      },
    });
    assert.equal(staleImport.statusCode, 409);
    const staleErr = DraftRevisionConflictErrorSchema.parse(staleImport.json());
    assert.equal(staleErr.code, "DRAFT_REVISION_CONFLICT");
    assert.equal(staleErr.serverRevision, 2);
    assert.ok(staleErr.conflictBackupVersionId);
    console.log("PASS [4/7]: Stale Doubao import returned 409 DRAFT_REVISION_CONFLICT with conflict_backup.");

    // 5. Batch prepare for task1 & task2 using built-in default template (no templateId)
    const batchPrepRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-prepare",
      headers: headersA,
      payload: { taskIds: [task1.id, task2.id] },
    });
    assert.equal(batchPrepRes.statusCode, 200);
    const batchPrep = BatchPrepareDoubaoResponseSchema.parse(batchPrepRes.json());
    assert.equal(batchPrep.items.length, 2);
    const token1 = batchPrep.items.find((i) => i.taskId === task1.id)?.batchToken;
    const token2 = batchPrep.items.find((i) => i.taskId === task2.id)?.batchToken;
    assert.ok(token1 && token2 && token1 !== token2);
    assert.ok(batchPrep.combinedPrompt.includes(`[TASK_TOKEN: ${token1}]`));
    assert.ok(batchPrep.combinedPrompt.includes(`[TASK_TOKEN: ${token2}]`));
    console.log("PASS [5/7]: Batch Doubao instruction prepared with unique TASK_TOKEN per task.");

    // 6. Batch parse: out-of-order + missing task1 + unmarked ambiguous block + unknown token block
    // Only task2 is returned validly (even though task2 was second in batch!), task1 is missing, plus 2 ambiguous blocks
    const messyDoubaoOutput = [
      `[TASK_TOKEN: ${token2}]`,
      "标题：杭州工长算清卫生间返工账",
      "正文：卫生间防水和美缝省小钱，返工一次多花上万块，今天把验收清单列清楚。",
      "话题：#杭州装修 #工长避坑",
      "",
      "---",
      "标题：忘记写标识的一篇成稿",
      "正文：模型漏输出了 TASK_TOKEN，需要人工配对。",
      "",
      "[TASK_TOKEN: WI-UNKNOWN-999]",
      "标题：未知标识成稿",
      "正文：标识拼错，必须拦截进人工配对。",
    ].join("\n");

    const parseRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-parse",
      headers: headersA,
      payload: {
        taskIds: [task1.id, task2.id],
        rawOutput: messyDoubaoOutput,
      },
    });
    assert.equal(parseRes.statusCode, 200);
    const parsedBatch = BatchParseDoubaoResponseSchema.parse(parseRes.json());
    assert.equal(parsedBatch.matched.length, 1);
    assert.equal(parsedBatch.matched[0]?.taskId, task2.id);
    assert.equal(parsedBatch.missingTasks.length, 1);
    assert.equal(parsedBatch.missingTasks[0]?.taskId, task1.id);
    assert.equal(parsedBatch.ambiguousBlocks.length, 2);
    assert.equal(parsedBatch.ambiguousBlocks[0]?.reason, "missing_token");
    assert.equal(parsedBatch.ambiguousBlocks[1]?.reason, "unknown_token");

    // Commit ONLY the matched item (task2) -> task2 gets doubao_import, while unimported task1 keeps its original copy intact!
    const matchedItem = parsedBatch.matched[0]!;
    const batchCommitRes = await app.inject({
      method: "POST",
      url: "/api/tasks/doubao/batch-import",
      headers: headersA,
      payload: {
        items: [
          {
            taskId: matchedItem.taskId,
            expectedRevision: matchedItem.expectedRevision,
            title: matchedItem.title,
            body: matchedItem.body,
            hashtags: matchedItem.hashtags,
          },
        ],
      },
    });
    assert.equal(batchCommitRes.statusCode, 200);
    const batchCommit = BatchImportDoubaoResponseSchema.parse(batchCommitRes.json());
    assert.equal(batchCommit.results.length, 1);
    assert.equal(batchCommit.results[0]?.status, "imported");
    assert.equal(batchCommit.results[0]?.version?.versionKind, "doubao_import");

    // Confirm missing task1 was NOT overwritten!
    const task1Intact = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task1.id}`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).task;
    assert.equal(task1Intact.draft.title, "贵阳老房卫生间美缝发黑，老王教你两步避坑");
    console.log(
      "PASS [6/7]: Batch parse (out-of-order, missing task, ambiguous blocks) & partial confirmed commit preserved missing task copy.",
    );

    // 7. Strict cross-user isolation on templates and Doubao endpoints
    const crossTplGet = await app.inject({
      method: "GET",
      url: `/api/templates/${tpl1.id}`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossTplGet.statusCode, 404);

    const crossBindCreate = await app.inject({
      method: "POST",
      url: "/api/templates",
      headers: headersB,
      payload: {
        name: "跨用户绑定他人账号",
        isGlobal: false,
        boundAccountIds: [acc1.id],
        contentBody: "非法绑定",
      },
    });
    assert.equal(crossBindCreate.statusCode, 404);

    // Operator B creates own account + task and tries to prepare using Operator A's template -> 404
    const accB = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: headersB,
          payload: { platform: "xhs", platformAccountCode: "op_b_tpl", nickname: "运营B" },
        })
      ).json(),
    ).account;
    const taskB = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersB,
          payload: { accountId: accB.id },
        })
      ).json(),
    ).task;

    const crossPrepare = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskB.id}/doubao/prepare`,
      headers: headersB,
      payload: { templateId: tpl1.id },
    });
    assert.equal(crossPrepare.statusCode, 404);
    console.log("PASS [7/7]: Cross-user isolation verified across templates and Doubao prepare endpoints.");
    console.log("ALL 7 PG 16 TEMPLATES & DOUBAO HANDOFF INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 templates-doubao integration test failed:", error);
  process.exitCode = 1;
});
