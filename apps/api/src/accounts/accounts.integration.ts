import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountListResponseSchema,
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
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
    throw new Error("DATABASE_URL is required for accounts integration test");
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

    // 1. Unauthenticated request blocked with 401
    const unauthRes = await app.inject({ method: "GET", url: "/api/accounts" });
    assert.equal(unauthRes.statusCode, 401);

    // Login operator A & operator B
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

    // 2. Missing X-CSRF-Token on POST /api/accounts blocked with 403 CSRF_INVALID
    const noCsrfRes = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA}` },
      payload: { platform: "xhs", platformAccountCode: "0095270001", nickname: "贵阳老王瓦工" },
    });
    assert.equal(noCsrfRes.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrfRes.json()).code, "CSRF_INVALID");
    console.log("PASS [1/6]: /api/accounts enforces 401 session auth and 403 CSRF_INVALID.");

    // 3. Create two accounts with identical nickname & distinct leading-zero codes
    const create1 = await app.inject({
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
        profileUrl: "https://www.xiaohongshu.com/user/profile/0095270001",
        isMyPostingAccount: true,
        city: "贵阳",
        tradeRole: "瓦工",
        publicTitle: "老王师傅",
        serviceArea: "观山湖、南明",
        teamAdvantages: ["12年手艺", "自有固定工人"],
        defaultTone: "第一人称，用现场做法解释",
        defaultQuotePresets: [
          { itemName: "卫生间贴砖", unit: "元/平", scopeNote: "不含辅料" },
          { itemName: "地面找平", unit: "元/平" },
        ],
      },
    });
    assert.equal(create1.statusCode, 201);
    const acc1 = AccountResponseSchema.parse(create1.json()).account;
    assert.equal(acc1.platformAccountCode, "0095270001");
    assert.equal(acc1.profileBindStatus, "bound");
    assert.equal(acc1.defaultQuotePresets.length, 2);

    const create2 = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        platform: "xhs",
        platformAccountCode: "0095270002",
        nickname: "贵阳老王瓦工",
        profileUrl: "",
        isMyPostingAccount: false,
        city: "贵阳",
        tradeRole: "瓦工",
      },
    });
    assert.equal(create2.statusCode, 201);
    const acc2 = AccountResponseSchema.parse(create2.json()).account;
    assert.equal(acc2.platformAccountCode, "0095270002");
    assert.equal(acc2.nickname, acc1.nickname);
    assert.equal(acc2.profileBindStatus, "pending_profile");
    console.log(
      "PASS [2/6]: Two same-nickname accounts with distinct leading-zero codes created & preserved cleanly.",
    );

    // 4. Duplicate (owner, platform, platformAccountCode) returns 409 CONFLICT
    const dupRes = await app.inject({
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
        nickname: "重复测试号",
      },
    });
    assert.equal(dupRes.statusCode, 409);
    assert.equal(GenericApiErrorSchema.parse(dupRes.json()).code, "CONFLICT");
    console.log("PASS [3/6]: Duplicate platformAccountCode rejected with 409 CONFLICT.");

    // 5. List & filter by keyword + posting list
    const listAll = await app.inject({
      method: "GET",
      url: "/api/accounts?q=0095270002",
      headers: { cookie: `wi_session=${cookieA}` },
    });
    assert.equal(listAll.statusCode, 200);
    const listParsed = AccountListResponseSchema.parse(listAll.json());
    assert.equal(listParsed.items.length, 1);
    assert.equal(listParsed.items[0]?.id, acc2.id);

    const listPosting = await app.inject({
      method: "GET",
      url: "/api/accounts?isMyPostingAccount=true",
      headers: { cookie: `wi_session=${cookieA}` },
    });
    assert.equal(listPosting.statusCode, 200);
    assert.equal(AccountListResponseSchema.parse(listPosting.json()).items.length, 1);
    console.log("PASS [4/6]: Account search by code/nickname & posting-list filter verified.");

    // 6. Update account default profile & verify bind status transitions + conflict check
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/accounts/${acc2.id}`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: {
        profileUrl: "https://www.xiaohongshu.com/user/profile/0095270002",
        defaultTone: "语气直接，突出工期透明",
        isMyPostingAccount: true,
      },
    });
    assert.equal(patchRes.statusCode, 200);
    const updatedAcc2 = AccountResponseSchema.parse(patchRes.json()).account;
    assert.equal(updatedAcc2.profileBindStatus, "bound");
    assert.equal(updatedAcc2.defaultTone, "语气直接，突出工期透明");
    assert.equal(updatedAcc2.isMyPostingAccount, true);

    const patchConflict = await app.inject({
      method: "PATCH",
      url: `/api/accounts/${acc2.id}`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieA}`,
        "x-csrf-token": csrfA,
      },
      payload: { platformAccountCode: "0095270001" },
    });
    assert.equal(patchConflict.statusCode, 409);
    console.log("PASS [5/6]: Account profile update, bind status sync & 409 code conflict verified.");

    // 7. Strict cross-user isolation
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/accounts/${acc1.id}`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossGet.statusCode, 404);

    const crossPatch = await app.inject({
      method: "PATCH",
      url: `/api/accounts/${acc1.id}`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieB}`,
        "x-csrf-token": csrfB,
      },
      payload: { nickname: "非法篡改" },
    });
    assert.equal(crossPatch.statusCode, 404);

    // Operator B can independently create the same code under their own owner_user_id
    const createB = await app.inject({
      method: "POST",
      url: "/api/accounts",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${cookieB}`,
        "x-csrf-token": csrfB,
      },
      payload: {
        platform: "xhs",
        platformAccountCode: "0095270001",
        nickname: "运营B独立账号",
      },
    });
    assert.equal(createB.statusCode, 201);
    console.log("PASS [6/6]: Cross-user owner isolation verified (404 on cross-read/write, isolated uniqueness).");
    console.log("ALL 6 PG 16 ACCOUNTS INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 accounts integration test failed:", error);
  process.exitCode = 1;
});
