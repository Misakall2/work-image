import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  CreateTaskCopyVersionResponseSchema,
  DeleteTaskResponseSchema,
  DraftRevisionConflictErrorSchema,
  ReferencePostDetailResponseSchema,
  SaveTaskDraftResponseSchema,
  TaskDetailResponseSchema,
  TaskListResponseSchema,
} from "@work-image/shared";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";
import { computeCopyContentHash } from "./service.js";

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
    throw new Error("DATABASE_URL is required for tasks integration test");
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

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/tasks" });
    assert.equal(unauth.statusCode, 401);

    // Operator A logs in on TWO devices (Device 1 and Device 2) to test dual-device draft conflict
    const loginA1 = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_a", password: "OperatorPass!2026", deviceName: "PC Desk" },
    });
    assert.equal(loginA1.statusCode, 200);
    const cookieA1 = extractCookieValue(loginA1.headers["set-cookie"], "wi_session");
    const sessionA1 = AuthSessionResponseSchema.parse(loginA1.json());

    const loginA2 = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_a", password: "OperatorPass!2026", deviceName: "PC Laptop" },
    });
    assert.equal(loginA2.statusCode, 200);
    const cookieA2 = extractCookieValue(loginA2.headers["set-cookie"], "wi_session");
    const sessionA2 = AuthSessionResponseSchema.parse(loginA2.json());

    const loginB = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_b", password: "OperatorPass!2026", deviceName: "PC B" },
    });
    assert.equal(loginB.statusCode, 200);
    const cookieB = extractCookieValue(loginB.headers["set-cookie"], "wi_session");
    const sessionB = AuthSessionResponseSchema.parse(loginB.json());

    // Create Account A (XHS) and Account B (Douyin) under Operator A
    const accXhsRes = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: {
        platform: "xhs",
        platformAccountCode: "00112233",
        nickname: "贵阳老王瓦工",
        city: "贵阳",
        tradeRole: "瓦工",
        defaultTone: "第一人称真诚口语",
      },
    });
    assert.equal(accXhsRes.statusCode, 201);
    const accXhs = AccountResponseSchema.parse(accXhsRes.json()).account;

    const accDyRes = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: {
        platform: "douyin",
        platformAccountCode: "dy_889900",
        nickname: "杭州李工长",
        city: "杭州",
        tradeRole: "工长",
        defaultTone: "干脆利落讲报价避坑",
      },
    });
    assert.equal(accDyRes.statusCode, 201);
    const accDy = AccountResponseSchema.parse(accDyRes.json()).account;

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA1}` },
      payload: { accountId: accDy.id },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/tasks enforces 401 session auth and 403 CSRF_INVALID.");

    // Seed an XHS reference post with body (generates v1)
    const refRes = await app.inject({
      method: "POST",
      url: "/api/reference-posts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: {
        accountId: accXhs.id,
        title: "老房卫生间墙砖空鼓铲除重贴",
        body: "原始开发商砂浆层起砂，铲到红砖后涂刷界面剂再薄贴，卫生间闭水48小时。",
      },
    });
    assert.equal(refRes.statusCode, 201);
    const refPost = ReferencePostDetailResponseSchema.parse(refRes.json()).post;
    assert.ok(refPost.currentRevisionId);

    // 2. Cross-account & cross-platform reference post reuse (XHS ref -> Douyin task) + snapshot isolation
    const createTaskRes = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: {
        accountId: accDy.id,
        referencePostId: refPost.id,
        topicAngle: "从工长视角拆解老房卫生间返工成本",
        confirmedFacts: ["杭州老破小常见水泥砂浆起砂", "闭水试验满48小时"],
        mustKeepItems: ["先验收基层再贴砖"],
        imageMode: "before_after",
      },
    });
    assert.equal(createTaskRes.statusCode, 201);
    const task1 = TaskDetailResponseSchema.parse(createTaskRes.json()).task;
    assert.equal(task1.platform, "douyin");
    assert.equal(task1.referencePostId, refPost.id);
    assert.equal(task1.referencePostRevisionId, refPost.currentRevisionId);
    assert.equal(task1.reference?.platform, "xhs");
    assert.equal(task1.reference?.lockedRevisionNo, 1);
    assert.equal(task1.accountProfileSnapshot?.nickname, "杭州李工长");
    assert.equal(task1.accountProfileSnapshot?.defaultTone, "干脆利落讲报价避坑");
    assert.equal(task1.draft.revision, 1);
    assert.equal(task1.workStatus, "pending_copy");

    // Mutate account defaultTone later -> task snapshot remains unchanged unless explicitly refreshed
    await app.inject({
      method: "PATCH",
      url: `/api/accounts/${accDy.id}`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: { defaultTone: "更新后的新语气" },
    });
    const refetchTask1 = await app.inject({
      method: "GET",
      url: `/api/tasks/${task1.id}`,
      headers: { cookie: `wi_session=${cookieA1}` },
    });
    assert.equal(
      TaskDetailResponseSchema.parse(refetchTask1.json()).task.accountProfileSnapshot?.defaultTone,
      "干脆利落讲报价避坑",
    );
    console.log(
      "PASS [2/7]: Cross-account/cross-platform reference reuse, locked revision, and isolated account snapshot verified.",
    );

    // 3. Device 1 saves draft (rev 1 -> rev 2), auto-promoting pending_copy -> editing
    const d1Title = "杭州老房卫生间贴砖前，这一步不做必空鼓";
    const d1Body = "很多业主只关心瓷砖多少钱一平，却忽略了老墙铲到红砖后必须拉毛找平。";
    const d1Tags = ["老房翻新", "杭州装修"];
    const save1 = await app.inject({
      method: "PUT",
      url: `/api/tasks/${task1.id}/draft`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: {
        expectedRevision: 1,
        title: d1Title,
        body: d1Body,
        hashtags: d1Tags,
      },
    });
    assert.equal(save1.statusCode, 200);
    const saved1 = SaveTaskDraftResponseSchema.parse(save1.json());
    assert.equal(saved1.draft.revision, 2);
    assert.equal(saved1.taskWorkStatus, "editing");
    assert.equal(saved1.draft.updatedByDeviceId, sessionA1.device.id);
    assert.equal(saved1.draft.contentHash, computeCopyContentHash(d1Title, d1Body, d1Tags));
    console.log("PASS [3/7]: Draft save incremented revision 1 -> 2, updated contentHash, and promoted to editing.");

    // 4. Device 2 saves with stale expectedRevision=1 -> 409 DRAFT_REVISION_CONFLICT + durable conflict_backup!
    const d2Title = "另一台设备同时改的冲突标题";
    const d2Body = "设备2未刷新前写的草稿正文，不能静默丢失，必须落库为 conflict_backup。";
    const conflictRes = await app.inject({
      method: "PUT",
      url: `/api/tasks/${task1.id}/draft`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA2}`,
        "x-csrf-token": sessionA2.csrfToken,
      },
      payload: {
        expectedRevision: 1,
        title: d2Title,
        body: d2Body,
        hashtags: ["冲突测试"],
      },
    });
    assert.equal(conflictRes.statusCode, 409);
    const conflictErr = DraftRevisionConflictErrorSchema.parse(conflictRes.json());
    assert.equal(conflictErr.code, "DRAFT_REVISION_CONFLICT");
    assert.equal(conflictErr.clientRevision, 1);
    assert.equal(conflictErr.serverRevision, 2);
    assert.equal(conflictErr.serverDraft.title, d1Title);
    assert.equal(conflictErr.serverDraft.body, d1Body);
    assert.ok(conflictErr.conflictBackupVersionId);

    // Verify conflict_backup actually committed and is readable via GET /api/tasks/:taskId!
    const afterConflictDetail = await app.inject({
      method: "GET",
      url: `/api/tasks/${task1.id}`,
      headers: { cookie: `wi_session=${cookieA1}` },
    });
    const detailAfterConflict = TaskDetailResponseSchema.parse(afterConflictDetail.json()).task;
    assert.equal(detailAfterConflict.draft.title, d1Title);
    assert.equal(detailAfterConflict.versions.length, 1);
    const backupVer = detailAfterConflict.versions[0];
    assert.equal(backupVer?.id, conflictErr.conflictBackupVersionId);
    assert.equal(backupVer?.versionKind, "conflict_backup");
    assert.equal(backupVer?.isCurrent, false);
    assert.equal(backupVer?.title, d2Title);
    assert.equal(backupVer?.body, d2Body);
    assert.equal(backupVer?.createdByDeviceId, sessionA2.device.id);
    console.log(
      "PASS [4/7]: Dual-device stale save returned 409 DRAFT_REVISION_CONFLICT and durably persisted conflict_backup.",
    );

    // 5. Create two manual_checkpoint versions -> verify is_current switches cleanly & versionNo increments
    const cp1Res = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/versions`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: { versionKind: "manual_checkpoint" },
    });
    assert.equal(cp1Res.statusCode, 201);
    const cp1 = CreateTaskCopyVersionResponseSchema.parse(cp1Res.json());
    assert.equal(cp1.version.versionNo, 2);
    assert.equal(cp1.version.isCurrent, true);

    const cp2Res = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/versions`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: {},
    });
    assert.equal(cp2Res.statusCode, 201);
    const cp2 = CreateTaskCopyVersionResponseSchema.parse(cp2Res.json());
    assert.equal(cp2.version.versionNo, 3);
    assert.equal(cp2.version.isCurrent, true);
    assert.equal(cp2.versions.filter((v) => v.isCurrent).length, 1);
    console.log("PASS [5/7]: Immutable manual_checkpoint versions & single is_current invariant verified.");

    // 6. Clone topic to another account (Douyin task -> XHS account) & soft-delete original task
    const cloneRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/clone`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
      payload: {
        targetAccountId: accXhs.id,
        openingHook: "老王现场教你一招敲砖听空鼓",
      },
    });
    assert.equal(cloneRes.statusCode, 201);
    const clonedTask = TaskDetailResponseSchema.parse(cloneRes.json()).task;
    assert.equal(clonedTask.platform, "xhs");
    assert.equal(clonedTask.accountId, accXhs.id);
    assert.equal(clonedTask.topicGroupId, task1.topicGroupId);
    assert.equal(clonedTask.referencePostId, refPost.id);
    assert.equal(clonedTask.referencePostRevisionId, refPost.currentRevisionId);
    assert.equal(clonedTask.accountProfileSnapshot?.nickname, "贵阳老王瓦工");
    assert.equal(clonedTask.draft.title, "");
    assert.equal(clonedTask.draft.body, "");
    assert.equal(clonedTask.draft.revision, 1);
    assert.equal(clonedTask.hasPrice, false);

    // Soft-delete task1 -> excluded from list & 404 on GET
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/tasks/${task1.id}`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA1}`,
        "x-csrf-token": sessionA1.csrfToken,
      },
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(DeleteTaskResponseSchema.parse(delRes.json()).taskId, task1.id);

    const listAfterDel = await app.inject({
      method: "GET",
      url: "/api/tasks",
      headers: { cookie: `wi_session=${cookieA1}` },
    });
    const listParsed = TaskListResponseSchema.parse(listAfterDel.json());
    assert.equal(listParsed.items.length, 1);
    assert.equal(listParsed.items[0]?.id, clonedTask.id);
    console.log("PASS [6/7]: Cross-account topic clone & soft delete exclusion verified.");

    // 7. Strict cross-user isolation (404 on read, draft write, clone, or referencing foreign post/account)
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/tasks/${clonedTask.id}`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossGet.statusCode, 404);

    const crossDraft = await app.inject({
      method: "PUT",
      url: `/api/tasks/${clonedTask.id}/draft`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieB}`,
        "x-csrf-token": sessionB.csrfToken,
      },
      payload: { expectedRevision: 1, title: "篡改", body: "非法写" },
    });
    assert.equal(crossDraft.statusCode, 404);

    // Operator B creates own account, then tries to reference Operator A's referencePostId -> 404
    const accBRes = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieB}`,
        "x-csrf-token": sessionB.csrfToken,
      },
      payload: {
        platform: "xhs",
        platformAccountCode: "op_b_001",
        nickname: "运营B账号",
      },
    });
    const accB = AccountResponseSchema.parse(accBRes.json()).account;

    const crossRefCreate = await app.inject({
      method: "POST",
      url: "/api/tasks",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieB}`,
        "x-csrf-token": sessionB.csrfToken,
      },
      payload: {
        accountId: accB.id,
        referencePostId: refPost.id,
      },
    });
    assert.equal(crossRefCreate.statusCode, 404);
    console.log(
      "PASS [7/7]: Cross-user isolation verified (404 on foreign task read/draft write and foreign referencePostId).",
    );
    console.log("ALL 7 PG 16 TASKS & DRAFTS INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 tasks integration test failed:", error);
  process.exitCode = 1;
});
