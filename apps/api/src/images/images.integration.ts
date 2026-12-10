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
  ADR_0001_QUOTE_EDIT_NOTICE,
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  type ImageComposeJobPayload,
  ImageGenerationAttemptResponseSchema,
  ImageSlotListResponseSchema,
  ImageSlotResponseSchema,
  TaskDetailResponseSchema,
  TaskQuoteStateResponseSchema,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";
import { InMemoryApiMediaStore } from "./media-store.js";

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
  const enqueuedComposeJobs: ImageComposeJobPayload[] = [];
  const mediaStore = new InMemoryApiMediaStore();

  const app = buildApp({
    logLevel: "silent",
    db,
    enqueueImageJob: async (payload) => {
      enqueuedAttemptIds.push(payload.attemptId);
    },
    enqueueComposeJob: async (payload) => {
      enqueuedComposeJobs.push(payload);
    },
    mediaStore,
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
    console.log("PASS [1/11]: /api/tasks/:taskId/image-slots enforces 401 and 403 CSRF_INVALID.");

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
    console.log("PASS [2/11]: Double-click / refresh reused active attempt (202 -> 200 reused=true, single enqueue).");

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
      "PASS [3/11]: uncertain_timeout guarded against blind retry and allowed explicit forceNewAttempt=true (attemptNo=2).",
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
    console.log("PASS [4/11]: Updating slot prompt incremented generation_epoch 1 -> 2.");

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
      "PASS [5/11]: Switching parent before-slot asset bumped child after-slot epoch (1 -> 2) and flagged needs_recheck=true.",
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
    console.log("PASS [6/11]: Cross-user isolation verified (404 on foreign task image slots & attempts).");

    // 8. Private media upload rejects SVG disguise & accepts valid PNG; private media proxy enforces 401/404 & private no-store
    const svgUpload = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/media/upload`,
      headers: headersA,
      payload: {
        assetKind: "uploaded_quote_source",
        base64Data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64"),
        filename: "fake.png",
      },
    });
    assert.equal(svgUpload.statusCode, 400);

    const validPng = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 245, g: 242, b: 235 } },
    })
      .png()
      .toBuffer();

    const uploadRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/media/upload`,
      headers: headersA,
      payload: {
        assetKind: "uploaded_quote_source",
        base64Data: validPng.toString("base64"),
        filename: "source-quote.png",
      },
    });
    assert.equal(uploadRes.statusCode, 201);
    const uploadedQuoteSource = (uploadRes.json() as { asset: { id: string; width: number; height: number } }).asset;
    assert.equal(uploadedQuoteSource.width, 800);
    assert.equal(uploadedQuoteSource.height, 1000);

    const proxyOk = await app.inject({
      method: "GET",
      url: `/api/tasks/${task.id}/media/${uploadedQuoteSource.id}/content`,
      headers: { cookie: `wi_session=${cookieA}` },
    });
    assert.equal(proxyOk.statusCode, 200);
    assert.equal(proxyOk.headers["content-type"], "image/png");
    assert.equal(proxyOk.headers["cache-control"], "private, no-store");
    assert.equal(Buffer.compare(proxyOk.rawPayload, validPng), 0);

    const proxyUnauth = await app.inject({
      method: "GET",
      url: `/api/tasks/${task.id}/media/${uploadedQuoteSource.id}/content`,
    });
    assert.equal(proxyUnauth.statusCode, 401);

    const proxyForeign = await app.inject({
      method: "GET",
      url: `/api/tasks/${task.id}/media/${uploadedQuoteSource.id}/content`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(proxyForeign.statusCode, 404);
    console.log("PASS [7/11]: Private media upload rejected SVG disguise & media proxy enforced 200/401/404 with private, no-store.");

    // 9. render-quote-card blocks unfilled quote amounts (400), enqueues valid render (202), rejects stale expectedQuoteVersion (409)
    const quoteCardSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: { slotType: "quote_generated", sortOrder: 3 },
        })
      ).json(),
    ).slot;

    // Add quote item with empty amount first
    const addedQuoteItemRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/quotes/items`,
      headers: headersA,
      payload: { itemName: "地砖铺贴人工", unit: "元/㎡", amount: null, scopeNote: "800x800瓷砖" },
    });
    assert.equal(addedQuoteItemRes.statusCode, 201);
    const quoteItemId = TaskQuoteStateResponseSchema.parse(addedQuoteItemRes.json()).quoteState
      .items[0]!.id;

    const renderUnfilled = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/render-quote-card`,
      headers: headersA,
      payload: { config: { title: "贵阳报价清单" } },
    });
    assert.equal(renderUnfilled.statusCode, 400);

    // Fill price -> quoteVersion increments
    const filledRes = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${task.id}/quotes/items/${quoteItemId}`,
      headers: headersA,
      payload: { amount: "68" },
    });
    assert.equal(filledRes.statusCode, 200);
    const currentQuoteVersion = TaskQuoteStateResponseSchema.parse(filledRes.json()).quoteState
      .quoteVersion;

    const renderStaleVer = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/render-quote-card`,
      headers: headersA,
      payload: { config: { title: "旧版清单" }, expectedQuoteVersion: currentQuoteVersion - 1 },
    });
    assert.equal(renderStaleVer.statusCode, 409);

    const renderCardOk = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/render-quote-card`,
      headers: headersA,
      payload: {
        config: { title: "贵阳局改透明清单", theme: "warm_ivory" },
        expectedQuoteVersion: currentQuoteVersion,
      },
    });
    assert.equal(renderCardOk.statusCode, 202);
    assert.equal(enqueuedComposeJobs.some((j) => j.kind === "quote_card" && j.slotId === quoteCardSlot.id), true);
    console.log("PASS [8/11]: render-quote-card blocked empty amount (400), guarded stale version (409), and enqueued V3 card (202).");

    // 10. render-quote-overlay & render-collage-cover enqueue image-compose jobs cleanly
    const collageSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: { slotType: "collage_cover", sortOrder: 0, isCover: true },
        })
      ).json(),
    ).slot;

    const overlayRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${afterSlot.id}/render-quote-overlay`,
      headers: headersA,
      payload: {
        config: { baseAssetId: asset2!.id, position: "bottom_card", title: "参考价" },
        expectedQuoteVersion: currentQuoteVersion,
      },
    });
    assert.equal(overlayRes.statusCode, 202);

    const collageRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${collageSlot.id}/render-collage-cover`,
      headers: headersA,
      payload: {
        config: { beforeAssetId: asset1!.id, afterAssetId: asset2!.id, layout: "split_horizontal" },
      },
    });
    assert.equal(collageRes.statusCode, 202);
    assert.equal(enqueuedComposeJobs.some((j) => j.kind === "quote_overlay"), true);
    assert.equal(enqueuedComposeJobs.some((j) => j.kind === "collage_cover"), true);
    console.log("PASS [9/11]: render-quote-overlay & render-collage-cover validated assets and enqueued compose jobs (202).");

    // 11. quote-edits submits idempotent edits attempt with preview-only regions & ADR-0001 notice
    const quoteEditSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: { slotType: "quote_edited", sortOrder: 4 },
        })
      ).json(),
    ).slot;

    const quoteEditPayload = {
      sourceAssetId: uploadedQuoteSource.id,
      modelName: "gpt-image-1",
      regions: [
        {
          id: "row-tile",
          label: "地砖铺贴人工",
          x: 0.08,
          y: 0.3,
          width: 0.84,
          height: 0.1,
          originalText: "85 元/㎡",
          targetText: "68 元/㎡",
          quoteItemId,
        },
      ],
      expectedQuoteVersion: currentQuoteVersion,
    };

    const quoteEdit1 = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteEditSlot.id}/quote-edits`,
      headers: headersA,
      payload: quoteEditPayload,
    });
    assert.equal(quoteEdit1.statusCode, 202);
    const quoteEdit1Body = quoteEdit1.json() as {
      attemptId: string;
      reused: boolean;
      boundQuoteVersion: number;
      experimentalRelayEditNotice: string;
    };
    assert.equal(quoteEdit1Body.reused, false);
    assert.equal(quoteEdit1Body.boundQuoteVersion, currentQuoteVersion);
    assert.equal(quoteEdit1Body.experimentalRelayEditNotice, ADR_0001_QUOTE_EDIT_NOTICE);

    // Double-click same quote-edit request reuses active queued attempt (200 reused: true)
    const quoteEdit2 = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteEditSlot.id}/quote-edits`,
      headers: headersA,
      payload: quoteEditPayload,
    });
    assert.equal(quoteEdit2.statusCode, 200);
    assert.equal((quoteEdit2.json() as { attemptId: string; reused: boolean }).reused, true);
    assert.equal((quoteEdit2.json() as { attemptId: string }).attemptId, quoteEdit1Body.attemptId);
    console.log("PASS [10/11]: quote-edits enforced idempotent edits lock (202 -> 200 reused=true) and returned ADR-0001 notice.");

    // 12. One-shot full-image confirmation & quote_version drift invalidation (409)
    const [quoteCardAsset] = await db
      .insert(mediaAssets)
      .values({
        taskId: task.id,
        ownerUserId: userA.id,
        slotId: quoteCardSlot.id,
        storageKey: "tasks/u/t/quote_card/v3.png",
        sha256: "3".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 2048,
        assetKind: "quote_card",
        boundQuoteVersion: currentQuoteVersion,
      })
      .returning();
    assert.ok(quoteCardAsset);

    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/select-asset`,
      headers: headersA,
      payload: { assetId: quoteCardAsset.id },
    });

    const confirmOk = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/confirm-full-image`,
      headers: headersA,
      payload: {
        assetId: quoteCardAsset.id,
        expectedQuoteVersion: currentQuoteVersion,
        confirmCheckedTargetRows: true,
        confirmCheckedOtherRowsAndLayout: true,
      },
    });
    assert.equal(confirmOk.statusCode, 200);
    const confirmBody = confirmOk.json() as {
      slot: { needsRecheck: boolean };
      asset: { fullImageConfirmedAt: string | null; fullImageConfirmedQuoteVersion: number | null };
    };
    assert.equal(confirmBody.slot.needsRecheck, false);
    assert.ok(confirmBody.asset.fullImageConfirmedAt);
    assert.equal(confirmBody.asset.fullImageConfirmedQuoteVersion, currentQuoteVersion);

    // Edit price -> bumps quoteVersion, flags quoteCardSlot.needsRecheck = true, and blocks confirming stale asset with 409!
    const bumpPriceRes = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${task.id}/quotes/items/${quoteItemId}`,
      headers: headersA,
      payload: { amount: "75" },
    });
    assert.equal(bumpPriceRes.statusCode, 200);
    const nextQuoteVersion = TaskQuoteStateResponseSchema.parse(bumpPriceRes.json()).quoteState
      .quoteVersion;
    assert.equal(nextQuoteVersion, currentQuoteVersion + 1);

    const confirmStaleAsset = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/confirm-full-image`,
      headers: headersA,
      payload: {
        assetId: quoteCardAsset.id,
        expectedQuoteVersion: nextQuoteVersion,
        confirmCheckedTargetRows: true,
        confirmCheckedOtherRowsAndLayout: true,
      },
    });
    assert.equal(confirmStaleAsset.statusCode, 409);
    console.log("PASS [11/11]: confirm-full-image confirmed V3 quote card and rejected stale asset confirmation (409) after price bump.");
    console.log("ALL 11 PG 16 IMAGE SLOTS, QUOTE COMPOSE & MEDIA PROXY CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 images integration test failed:", error);
  process.exitCode = 1;
});
