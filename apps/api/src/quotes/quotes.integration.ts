import assert from "node:assert/strict";
import {
  createDb,
  createDbPool,
  mediaAssets,
  resetDatabaseSchema,
  runMigrations,
  taskImageSlots,
  users,
} from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
  TaskDetailResponseSchema,
  TaskQuoteStateResponseSchema,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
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
    throw new Error("DATABASE_URL is required for quotes integration test");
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
    const insertedUsers = await db
      .insert(users)
      .values([
        { username: "operator_a", passwordHash: pwHash },
        { username: "operator_b", passwordHash: pwHash },
      ])
      .returning();
    const userA = insertedUsers[0]!;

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

    // Create account with quote presets (itemName + unit + scopeNote, NO amounts)
    const acc = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: headersA,
          payload: {
            platform: "xhs",
            platformAccountCode: "xhs_quote_1",
            nickname: "贵阳老王瓦工",
            defaultQuotePresets: [
              { itemName: "卫生间贴砖", unit: "元/平", scopeNote: "不含主材" },
              { itemName: "防水涂刷", unit: "元/平" },
            ],
          },
        })
      ).json(),
    ).account;

    const task1 = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersA,
          payload: { accountId: acc.id, topicAngle: "第一篇含报价" },
        })
      ).json(),
    ).task;

    // 1. Auth & CSRF check
    const unauth = await app.inject({ method: "GET", url: `/api/tasks/${task1.id}/quotes` });
    assert.equal(unauth.statusCode, 401);

    const noCsrf = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/quotes/import-presets`,
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA}` },
      payload: {},
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/6]: /api/tasks/:taskId/quotes enforces 401 session auth and 403 CSRF_INVALID.");

    // 2. Task 1 fills a price; Task 2 imports same account presets -> Task 2 MUST start with NULL amounts!
    const addT1 = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task1.id}/quotes/items`,
          headers: headersA,
          payload: { itemName: "卫生间贴砖", unit: "元/平", amount: "85.00" },
        })
      ).json(),
    ).quoteState;
    assert.equal(addT1.quoteVersion, 2);
    assert.equal(addT1.hasPrice, true);

    const task2 = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersA,
          payload: { accountId: acc.id, topicAngle: "新篇独立核价" },
        })
      ).json(),
    ).task;

    const importedT2 = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task2.id}/quotes/import-presets`,
          headers: headersA,
          payload: { presetIndices: [0, 1] },
        })
      ).json(),
    ).quoteState;
    assert.equal(importedT2.quoteVersion, 2);
    assert.equal(importedT2.items.length, 2);
    assert.equal(importedT2.items[0]?.amount, null);
    assert.equal(importedT2.items[1]?.amount, null);
    assert.equal(importedT2.hasPrice, false);
    assert.equal(importedT2.unfilledAmountCount, 2);
    assert.equal(importedT2.isCopyQuoteStale, true);
    console.log(
      "PASS [2/6]: New task preset import starts with NULL amounts regardless of prior task prices.",
    );

    // 3. Cannot verify copy while unfilled amounts remain (400), fill amounts -> verify succeeds!
    const blockedVerify = await app.inject({
      method: "POST",
      url: `/api/tasks/${task2.id}/quotes/verify-copy`,
      headers: headersA,
      payload: { expectedQuoteVersion: 2 },
    });
    assert.equal(blockedVerify.statusCode, 400);
    assert.equal(GenericApiErrorSchema.parse(blockedVerify.json()).code, "VALIDATION_ERROR");

    const item0Id = importedT2.items[0]!.id;
    const item1Id = importedT2.items[1]!.id;

    await app.inject({
      method: "PATCH",
      url: `/api/tasks/${task2.id}/quotes/items/${item0Id}`,
      headers: headersA,
      payload: { amount: 90 },
    });
    const filledState = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/tasks/${task2.id}/quotes/items/${item1Id}`,
          headers: headersA,
          payload: { amount: "55.50" },
        })
      ).json(),
    ).quoteState;
    assert.equal(filledState.quoteVersion, 4);
    assert.equal(filledState.hasPrice, true);
    assert.equal(filledState.unfilledAmountCount, 0);

    // Stale expectedQuoteVersion rejected with 409 CONFLICT
    const staleVerify = await app.inject({
      method: "POST",
      url: `/api/tasks/${task2.id}/quotes/verify-copy`,
      headers: headersA,
      payload: { expectedQuoteVersion: 3 },
    });
    assert.equal(staleVerify.statusCode, 409);
    assert.equal(GenericApiErrorSchema.parse(staleVerify.json()).code, "CONFLICT");

    // Current expectedQuoteVersion=4 succeeds -> isCopyQuoteStale becomes false
    const verifiedState = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task2.id}/quotes/verify-copy`,
          headers: headersA,
          payload: { expectedQuoteVersion: 4 },
        })
      ).json(),
    ).quoteState;
    assert.equal(verifiedState.quoteVerifiedVersion, 4);
    assert.equal(verifiedState.isCopyQuoteStale, false);
    console.log("PASS [3/6]: Unfilled-amount guard, 409 version guard, and copy quote verification passed.");

    // 4. Seed TWO image slots on task2:
    //    (a) spatial base image (`bound_quote_version = NULL`) -> MUST stay valid (needs_recheck=false)!
    //    (b) quote list image (`bound_quote_version = 4`) -> MUST invalidate (needs_recheck=true)!
    const [baseSlot, quoteSlot] = await db
      .insert(taskImageSlots)
      .values([
        { taskId: task2.id, ownerUserId: userA.id, slotType: "before", sortOrder: 1 },
        { taskId: task2.id, ownerUserId: userA.id, slotType: "quote_generated", sortOrder: 2 },
      ])
      .returning();

    const [baseAsset, quoteAsset] = await db
      .insert(mediaAssets)
      .values([
        {
          taskId: task2.id,
          ownerUserId: userA.id,
          slotId: baseSlot!.id,
          storageKey: "test/base.png",
          sha256: "a".repeat(64),
          mimeType: "image/png",
          width: 1024,
          height: 1024,
          fileSize: 1000,
          assetKind: "before",
          boundQuoteVersion: null,
        },
        {
          taskId: task2.id,
          ownerUserId: userA.id,
          slotId: quoteSlot!.id,
          storageKey: "test/quote.png",
          sha256: "b".repeat(64),
          mimeType: "image/png",
          width: 1024,
          height: 1024,
          fileSize: 1000,
          assetKind: "quote_generated",
          boundQuoteVersion: 4,
        },
      ])
      .returning();

    await db
      .update(taskImageSlots)
      .set({ selectedAssetId: baseAsset!.id })
      .where(eq(taskImageSlots.id, baseSlot!.id));
    await db
      .update(taskImageSlots)
      .set({ selectedAssetId: quoteAsset!.id })
      .where(eq(taskImageSlots.id, quoteSlot!.id));

    // Now edit price of item0 (90 -> 95): quoteVersion 4 -> 5!
    const afterPriceChange = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/tasks/${task2.id}/quotes/items/${item0Id}`,
          headers: headersA,
          payload: { amount: 95, unit: "元/平米" },
        })
      ).json(),
    ).quoteState;

    assert.equal(afterPriceChange.quoteVersion, 5);
    assert.equal(afterPriceChange.isCopyQuoteStale, true);
    assert.equal(afterPriceChange.staleQuoteSlots.length, 1);
    assert.equal(afterPriceChange.staleQuoteSlots[0]?.slotId, quoteSlot!.id);
    assert.equal(afterPriceChange.staleQuoteSlots[0]?.needsRecheck, true);

    // Double-check DB directly: spatial base slot MUST remain needsRecheck = false!
    const [baseSlotAfter] = await db
      .select()
      .from(taskImageSlots)
      .where(eq(taskImageSlots.id, baseSlot!.id));
    assert.equal(baseSlotAfter?.needsRecheck, false);
    console.log(
      "PASS [4/6]: Price/unit edit incremented quote_version 4 -> 5, invalidated copy & quote-bound image, and kept spatial base image valid.",
    );

    // 5. Deleting all quote items resets hasPrice=false and increments quoteVersion
    await app.inject({
      method: "DELETE",
      url: `/api/tasks/${task2.id}/quotes/items/${item0Id}`,
      headers: headersA,
    });
    const afterDeleteAll = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/tasks/${task2.id}/quotes/items/${item1Id}`,
          headers: headersA,
        })
      ).json(),
    ).quoteState;
    assert.equal(afterDeleteAll.items.length, 0);
    assert.equal(afterDeleteAll.hasPrice, false);
    assert.equal(afterDeleteAll.quoteVersion, 7);
    assert.equal(afterDeleteAll.isCopyQuoteStale, false);
    console.log("PASS [5/6]: Deleting quote items decrements list cleanly, resets hasPrice=false, and bumps quoteVersion.");

    // 6. Strict cross-user isolation
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/tasks/${task1.id}/quotes`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossGet.statusCode, 404);

    const crossAdd = await app.inject({
      method: "POST",
      url: `/api/tasks/${task1.id}/quotes/items`,
      headers: headersB,
      payload: { itemName: "非法改价", unit: "元/平", amount: 1 },
    });
    assert.equal(crossAdd.statusCode, 404);
    console.log("PASS [6/6]: Cross-user isolation verified (404 on foreign task quote read/write).");
    console.log("ALL 6 PG 16 QUOTES & VERSION INVALIDATION INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 quotes integration test failed:", error);
  process.exitCode = 1;
});
