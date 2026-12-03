import assert from "node:assert/strict";
import {
  createDb,
  createDbPool,
  imageGenerationAttempts,
  mediaAssets,
  resetDatabaseSchema,
  runMigrations,
  users,
} from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  ImageGenerationAttemptResponseSchema,
  ImageSlotListResponseSchema,
  ImageSlotResponseSchema,
  TaskDetailResponseSchema,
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
    throw new Error("DATABASE_URL is required for images integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  const enqueuedAttemptIds: string[] = [];

  const app = buildApp({
    logLevel: "silent",
    db,
    enqueueImageJob: async (payload) => {
      enqueuedAttemptIds.push(payload.attemptId);
    },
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

    const acc = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: headersA,
          payload: { platform: "xhs", platformAccountCode: "xhs_img_1", nickname: "贵阳老王瓦工" },
        })
      ).json(),
    ).account;

    const task = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersA,
          payload: { accountId: acc.id, topicAngle: "卫生间前后对比配图" },
        })
      ).json(),
    ).task;

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: `/api/tasks/${task.id}/image-slots` });
    assert.equal(unauth.statusCode, 401);

    const noCsrf = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots`,
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA}` },
      payload: { slotType: "before" },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/6]: /api/tasks/:taskId/image-slots enforces 401 and 403 CSRF_INVALID.");

    // 2. Create parent `before` slot + child `after` slot
    const beforeSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: {
            slotType: "before",
            isCover: false,
            renderedPrompt: "老房卫生间改造前自然光手机实拍，空鼓墙砖",
          },
        })
      ).json(),
    ).slot;
    assert.equal(beforeSlot.generationEpoch, 1);

    const afterSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: {
            slotType: "after",
            parentSlotId: beforeSlot.id,
            renderedPrompt: "同机位卫生间改造后，灰色柔光砖配暖光",
          },
        })
      ).json(),
    ).slot;
    assert.equal(afterSlot.parentSlotId, beforeSlot.id);
    assert.equal(afterSlot.generationEpoch, 1);

    // 3. Double-click idempotency: first submit -> 202 (attemptNo=1, reused=false), second -> 200 (reused=true, same attemptId!)
    const submit1Res = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}/attempts`,
      headers: headersA,
      payload: { endpointType: "generations", modelName: "gpt-image-1" },
    });
    assert.equal(submit1Res.statusCode, 202);
    const att1 = ImageGenerationAttemptResponseSchema.parse(submit1Res.json());
    assert.equal(att1.attemptNo, 1);
    assert.equal(att1.reused, false);
    assert.equal(att1.status, "queued");
    assert.equal(enqueuedAttemptIds.length, 1);

    const submitDupRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}/attempts`,
      headers: headersA,
      payload: { endpointType: "generations", modelName: "gpt-image-1" },
    });
    assert.equal(submitDupRes.statusCode, 200);
    const attDup = ImageGenerationAttemptResponseSchema.parse(submitDupRes.json());
    assert.equal(attDup.attemptId, att1.attemptId);
    assert.equal(attDup.reused, true);
    assert.equal(enqueuedAttemptIds.length, 1); // Did NOT enqueue a duplicate job!
    console.log("PASS [2/6]: Double-click / refresh reused active attempt (202 -> 200 reused=true, single enqueue).");

    // 4. Simulate uncertain_timeout -> without forceNewAttempt returns 200 (requiresManualRetryConfirm=true);
    //    with forceNewAttempt=true creates attemptNo=2 (202 Accepted)
    await db
      .update(imageGenerationAttempts)
      .set({ status: "uncertain_timeout", errorCode: "RELAY_TIMEOUT_UNCERTAIN", finishedAt: new Date() })
      .where(eq(imageGenerationAttempts.id, att1.attemptId));

    const blindRetryRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}/attempts`,
      headers: headersA,
      payload: { endpointType: "generations", modelName: "gpt-image-1" },
    });
    assert.equal(blindRetryRes.statusCode, 200);
    const blindRetry = ImageGenerationAttemptResponseSchema.parse(blindRetryRes.json());
    assert.equal(blindRetry.attemptId, att1.attemptId);
    assert.equal(blindRetry.status, "uncertain_timeout");
    assert.equal(blindRetry.requiresManualRetryConfirm, true);
    assert.equal(enqueuedAttemptIds.length, 1);

    const explicitRetryRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}/attempts`,
      headers: headersA,
      payload: { endpointType: "generations", modelName: "gpt-image-1", forceNewAttempt: true },
    });
    assert.equal(explicitRetryRes.statusCode, 202);
    const att2 = ImageGenerationAttemptResponseSchema.parse(explicitRetryRes.json());
    assert.equal(att2.attemptNo, 2);
    assert.equal(att2.reused, false);
    assert.notEqual(att2.idempotencyKey, att1.idempotencyKey);
    assert.equal(enqueuedAttemptIds.length, 2);
    console.log(
      "PASS [3/6]: uncertain_timeout guarded against blind retry and allowed explicit forceNewAttempt=true (attemptNo=2).",
    );

    // 5. Editing slot prompt bumps generation_epoch 1 -> 2
    const updatedBefore = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}`,
          headers: headersA,
          payload: { renderedPrompt: "改材料后的新提示词：浅灰色哑光砖" },
        })
      ).json(),
    ).slot;
    assert.equal(updatedBefore.generationEpoch, 2);
    console.log("PASS [4/6]: Updating slot prompt incremented generation_epoch 1 -> 2.");

    // 6. Selecting candidate asset A1 then switching to A2 on parent `before` slot cascades to child `after` slot!
    const [asset1, asset2] = await db
      .insert(mediaAssets)
      .values([
        {
          taskId: task.id,
          ownerUserId: userA.id,
          slotId: beforeSlot.id,
          storageKey: "tasks/u/t/before/a1.png",
          sha256: "1".repeat(64),
          mimeType: "image/png",
          width: 512,
          height: 512,
          fileSize: 1000,
          assetKind: "before",
        },
        {
          taskId: task.id,
          ownerUserId: userA.id,
          slotId: beforeSlot.id,
          storageKey: "tasks/u/t/before/a2.png",
          sha256: "2".repeat(64),
          mimeType: "image/png",
          width: 512,
          height: 512,
          fileSize: 1000,
          assetKind: "before",
        },
      ])
      .returning();

    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}/select-asset`,
      headers: headersA,
      payload: { assetId: asset1!.id },
    });
    // Switch from asset1 -> asset2
    const switchedBefore = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}/select-asset`,
          headers: headersA,
          payload: { assetId: asset2!.id },
        })
      ).json(),
    ).slot;
    assert.equal(switchedBefore.selectedAssetId, asset2!.id);
    assert.equal(switchedBefore.generationEpoch, 3);

    const allSlots = ImageSlotListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).items;
    const afterSlotRefetched = allSlots.find((s) => s.id === afterSlot.id)!;
    assert.equal(afterSlotRefetched.generationEpoch, 2);
    assert.equal(afterSlotRefetched.needsRecheck, true);
    console.log(
      "PASS [5/6]: Switching parent before-slot asset bumped child after-slot epoch (1 -> 2) and flagged needs_recheck=true.",
    );

    // 7. Cross-user isolation
    const crossList = await app.inject({
      method: "GET",
      url: `/api/tasks/${task.id}/image-slots`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossList.statusCode, 404);

    const crossSubmit = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${beforeSlot.id}/attempts`,
      headers: headersB,
      payload: { endpointType: "generations", modelName: "gpt-image-1" },
    });
    assert.equal(crossSubmit.statusCode, 404);
    console.log("PASS [6/6]: Cross-user isolation verified (404 on foreign task image slots & attempts).");
    console.log("ALL 6 PG 16 IMAGE SLOTS & ATTEMPT IDEMPOTENCY CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 images integration test failed:", error);
  process.exitCode = 1;
});
