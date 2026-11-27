import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  CreateReferencePostRevisionResponseSchema,
  GenericApiErrorSchema,
  ReferencePostDetailResponseSchema,
  ReferencePostListResponseSchema,
} from "@work-image/shared";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";
import { computeReferenceContentHash } from "./service.js";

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
    throw new Error("DATABASE_URL is required for reference-posts integration test");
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

    // 1. Auth + CSRF guards
    const unauthRes = await app.inject({ method: "GET", url: "/api/reference-posts" });
    assert.equal(unauthRes.statusCode, 401);

    const loginA = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_a", password: "OperatorPass!2026", deviceName: "PC A" },
    });
    assert.equal(loginA.statusCode, 200);
    const cookieA = extractCookieValue(loginA.headers["set-cookie"], "wi_session");
    const csrfA = AuthSessionResponseSchema.parse(loginA.json()).csrfToken;

    const loginB = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_b", password: "OperatorPass!2026", deviceName: "PC B" },
    });
    assert.equal(loginB.statusCode, 200);
    const cookieB = extractCookieValue(loginB.headers["set-cookie"], "wi_session");
    const csrfB = AuthSessionResponseSchema.parse(loginB.json()).csrfToken;

    // Seed one XHS account for Operator A
    const createAccA = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        platform: "xhs",
        platformAccountCode: "0095270001",
        nickname: "贵阳老王瓦工",
      },
    });
    assert.equal(createAccA.statusCode, 201);
    const accountA = AccountResponseSchema.parse(createAccA.json()).account;

    const noCsrfRes = await app.inject({
      method: "POST",
      url: "/api/reference-posts",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA}` },
      payload: {
        accountId: accountA.id,
        title: "无 CSRF 请求应被拦截",
      },
    });
    assert.equal(noCsrfRes.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrfRes.json()).code, "CSRF_INVALID");
    console.log("PASS [1/6]: /api/reference-posts enforces 401 session auth and 403 CSRF_INVALID.");

    // 2. Manual create WITH body -> revision v1 + currentRevisionId + Beijing natural date
    // 2026-11-26T17:30:00Z is 2026-11-27 01:30:00 in Asia/Shanghai!
    const fullTitle = "贵阳90平老房卫生间砸墙贴砖实录";
    const fullBody = "这套观山湖老房卫生间原始墙面空鼓严重，铲除到红砖层后重新拉毛找平，贴砖留缝2毫米。";
    const createFull = await app.inject({
      method: "POST",
      url: "/api/reference-posts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        accountId: accountA.id,
        platformPostId: "xhs_note_001",
        url: "https://www.xiaohongshu.com/explore/xhs_note_001",
        title: fullTitle,
        body: fullBody,
        publishedAt: "2026-11-26T17:30:00Z",
      },
    });
    assert.equal(createFull.statusCode, 201);
    const fullPost = ReferencePostDetailResponseSchema.parse(createFull.json()).post;
    assert.equal(fullPost.platform, "xhs");
    assert.equal(fullPost.sourceType, "manual");
    assert.equal(fullPost.bodyFetchStatus, "manual_filled");
    assert.equal(fullPost.publishedDateBj, "2026-11-27");
    assert.equal(fullPost.revisionCount, 1);
    assert.equal(fullPost.revisions.length, 1);
    assert.equal(fullPost.revisions[0]?.revisionNo, 1);
    assert.equal(fullPost.revisions[0]?.source, "manual_fill");
    assert.equal(fullPost.currentRevisionId, fullPost.revisions[0]?.id);
    assert.equal(
      fullPost.revisions[0]?.contentHash,
      computeReferenceContentHash(fullTitle, fullBody),
    );
    console.log(
      "PASS [2/6]: Manual ingest with body creates v1 revision, links currentRevisionId, and converts publishedDateBj in Asia/Shanghai.",
    );

    // 3. Manual create WITHOUT body -> missing, then fill (v1) -> edit (v2) with immutable history
    const createMissing = await app.inject({
      method: "POST",
      url: "/api/reference-posts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        accountId: accountA.id,
        title: "先收藏链接待补录正文的厨房改造",
        url: "https://www.xiaohongshu.com/explore/xhs_note_002",
      },
    });
    assert.equal(createMissing.statusCode, 201);
    const missingPost = ReferencePostDetailResponseSchema.parse(createMissing.json()).post;
    assert.equal(missingPost.bodyFetchStatus, "missing");
    assert.equal(missingPost.body, null);
    assert.equal(missingPost.currentRevisionId, null);
    assert.equal(missingPost.revisionCount, 0);
    assert.equal(missingPost.revisions.length, 0);
    assert.ok(missingPost.platformPostId.startsWith("manual:"));

    // First revision: auto-resolves to manual_fill
    const v1Body = "补录首版正文：厨房烟道做防串味止逆阀，台面下预留洗碗机水电点位。";
    const fillRes = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${missingPost.id}/revisions`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        body: v1Body,
      },
    });
    assert.equal(fillRes.statusCode, 201);
    const fillParsed = CreateReferencePostRevisionResponseSchema.parse(fillRes.json());
    assert.equal(fillParsed.revision.revisionNo, 1);
    assert.equal(fillParsed.revision.source, "manual_fill");
    assert.equal(fillParsed.post.bodyFetchStatus, "manual_filled");
    assert.equal(fillParsed.post.currentRevisionId, fillParsed.revision.id);
    const v1Hash = computeReferenceContentHash(missingPost.title, v1Body);
    assert.equal(fillParsed.revision.contentHash, v1Hash);

    // Second revision: auto-resolves to manual_edit, preserves v1 immutably
    const v2Title = "厨房翻新水电与止逆阀避坑（已校对）";
    const v2Body = "修订二版正文：补全吊柜灯带留线尺寸，墙砖采用薄贴工艺避免空鼓。";
    const editRes = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${missingPost.id}/revisions`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        title: v2Title,
        body: v2Body,
      },
    });
    assert.equal(editRes.statusCode, 201);
    const editParsed = CreateReferencePostRevisionResponseSchema.parse(editRes.json());
    assert.equal(editParsed.revision.revisionNo, 2);
    assert.equal(editParsed.revision.source, "manual_edit");
    assert.equal(editParsed.post.currentRevisionId, editParsed.revision.id);
    assert.equal(editParsed.post.title, v2Title);
    assert.equal(editParsed.post.body, v2Body);
    assert.equal(editParsed.post.revisionCount, 2);
    assert.equal(editParsed.post.revisions.length, 2);
    // Ordered desc: [v2, v1]
    assert.equal(editParsed.post.revisions[0]?.revisionNo, 2);
    assert.equal(editParsed.post.revisions[1]?.revisionNo, 1);
    assert.equal(editParsed.post.revisions[1]?.body, v1Body);
    assert.equal(editParsed.post.revisions[1]?.contentHash, v1Hash);
    assert.equal(
      editParsed.post.revisions[0]?.contentHash,
      computeReferenceContentHash(v2Title, v2Body),
    );
    console.log(
      "PASS [3/6]: Missing body -> manual_fill (v1) -> manual_edit (v2) preserves immutable revision history & hashes.",
    );

    // 4. Duplicate (owner, platform, accountId, platformPostId) returns 409 CONFLICT
    const dupRes = await app.inject({
      method: "POST",
      url: "/api/reference-posts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        accountId: accountA.id,
        platformPostId: "xhs_note_001",
        title: "重复平台作品 ID 应冲突",
      },
    });
    assert.equal(dupRes.statusCode, 409);
    assert.equal(GenericApiErrorSchema.parse(dupRes.json()).code, "CONFLICT");
    console.log("PASS [4/6]: Duplicate platformPostId under same account rejected with 409 CONFLICT.");

    // 5. List & filter by accountId, bodyFetchStatus, keyword
    const listFiltered = await app.inject({
      method: "GET",
      url: `/api/reference-posts?accountId=${accountA.id}&bodyFetchStatus=manual_filled&q=止逆阀`,
      headers: { cookie: `wi_session=${cookieA}` },
    });
    assert.equal(listFiltered.statusCode, 200);
    const listParsed = ReferencePostListResponseSchema.parse(listFiltered.json());
    assert.equal(listParsed.items.length, 1);
    assert.equal(listParsed.items[0]?.id, missingPost.id);
    assert.equal(listParsed.items[0]?.revisionCount, 2);
    assert.equal(listParsed.items[0]?.account.platformAccountCode, "0095270001");
    console.log("PASS [5/6]: List filtering by accountId, bodyFetchStatus, and keyword verified.");

    // 6. Strict cross-user isolation (404 on read, append revision, or creating with another user's accountId)
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/reference-posts/${fullPost.id}`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossGet.statusCode, 404);

    const crossRevision = await app.inject({
      method: "POST",
      url: `/api/reference-posts/${fullPost.id}/revisions`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieB}`,
        "x-csrf-token": csrfB,
      },
      payload: {
        body: "跨用户非法修订",
      },
    });
    assert.equal(crossRevision.statusCode, 404);

    const crossCreate = await app.inject({
      method: "POST",
      url: "/api/reference-posts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieB}`,
        "x-csrf-token": csrfB,
      },
      payload: {
        accountId: accountA.id,
        title: "跨用户盗用来源账号应返回 404",
      },
    });
    assert.equal(crossCreate.statusCode, 404);
    console.log(
      "PASS [6/6]: Cross-user owner isolation verified (404 on cross-read, cross-revision, and foreign accountId).",
    );
    console.log("ALL 6 PG 16 REFERENCE POSTS INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 reference-posts integration test failed:", error);
  process.exitCode = 1;
});
