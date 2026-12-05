import assert from "node:assert/strict";
import {
  createDb,
  createDbPool,
  mediaAssets,
  resetDatabaseSchema,
  runMigrations,
  users,
} from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  ImageSlotResponseSchema,
  TaskDetailResponseSchema,
  TaskQuoteStateResponseSchema,
  TaskReleaseActionResponseSchema,
  TaskReleaseListResponseSchema,
  TaskReviewSummaryResponseSchema,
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
    throw new Error("DATABASE_URL is required for reviews integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  // Fixed instant: 2026-12-05T16:30:00Z -> Beijing 2026-12-06 00:30:00 (verifies Asia/Shanghai approved_date_bj!)
  const fixedNow = new Date("2026-12-05T16:30:00.000Z");

  const app = buildApp({
    logLevel: "silent",
    db,
    now: () => fixedNow,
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
        { username: "reviewer_a", passwordHash: pwHash },
        { username: "reviewer_b", passwordHash: pwHash },
      ])
      .returning();
    const userA = insertedUsers[0]!;

    const loginA = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "reviewer_a", password: "OperatorPass!2026", deviceName: "PC A" },
    });
    const cookieA = extractCookieValue(loginA.headers["set-cookie"], "wi_session");
    const csrfA = AuthSessionResponseSchema.parse(loginA.json()).csrfToken;

    const loginB = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "reviewer_b", password: "OperatorPass!2026", deviceName: "PC B" },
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

    // Create account + before_after task
    const acc = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: headersA,
          payload: {
            platform: "xhs",
            platformAccountCode: "xhs_gy_review_01",
            nickname: "贵阳工长老周",
            trade: "全屋局改",
            city: "贵阳",
          },
        })
      ).json(),
    ).account;

    const task = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersA,
          payload: {
            accountId: acc.id,
            imageMode: "before_after",
            topicAngle: "4㎡卫生间局改实拍与明码报价",
            confirmedFacts: ["贵阳本地施工团队", "4㎡老旧卫生间干湿分离"],
            mustKeepItems: ["贵阳"],
          },
        })
      ).json(),
    ).task;

    // 1. Auth & CSRF enforcement
    const unauthRes = await app.inject({ method: "GET", url: `/api/tasks/${task.id}/review` });
    assert.equal(unauthRes.statusCode, 401);

    const badCsrf = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/submit`,
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA}` },
      payload: {},
    });
    assert.equal(badCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(badCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/8]: /api/tasks/:taskId/review/* enforces 401 session auth and 403 CSRF_INVALID.");

    // 2. Empty draft & incomplete prerequisites -> blockers accurately surfaced & approve blocked (400)
    await app.inject({
      method: "PUT",
      url: `/api/tasks/${task.id}/draft`,
      headers: headersA,
      payload: {
        expectedRevision: 1,
        title: "贵阳4㎡老旧卫生间翻新实录",
        body: "贵阳本地施工队实测施工，先留一个【待填】占位符看看拦截效果。",
        hashtags: ["贵阳装修", "卫生间改造"],
      },
    });

    const submitRes1 = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/submit`,
      headers: headersA,
      payload: { note: "首次提审" },
    });
    assert.equal(submitRes1.statusCode, 200);
    assert.equal(TaskReleaseActionResponseSchema.parse(submitRes1.json()).workStatus, "pending_review");

    const reviewBlocked = TaskReviewSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/review`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).review;
    assert.equal(reviewBlocked.canApprove, false);
    const blockerCodes1 = new Set(reviewBlocked.blockers.map((b) => b.code));
    assert.equal(blockerCodes1.has("BUILTIN_CHECK_MISSING"), true);
    assert.equal(blockerCodes1.has("LINGKE_CHECK_MISSING"), true);
    assert.equal(blockerCodes1.has("NO_SELECTED_IMAGES"), true);

    // Reject back to editing with internal note
    const rejectRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/reject`,
      headers: headersA,
      payload: { reason: "内部备注：清理待填项并补齐前后图和报价确认" },
    });
    assert.equal(rejectRes.statusCode, 200);
    assert.equal(TaskReleaseActionResponseSchema.parse(rejectRes.json()).workStatus, "editing");
    console.log("PASS [2/8]: Submit -> blockers detection -> reject to editing flow verified.");

    // 3. Clean copy + builtin check + lingke_manual check + quote item + before/after/quote_card slots
    const updatedDraftRes = await app.inject({
      method: "PUT",
      url: `/api/tasks/${task.id}/draft`,
      headers: headersA,
      payload: {
        expectedRevision: 2,
        title: "贵阳4㎡老旧卫生间翻新实录（透明报价）",
        body: "贵阳本地团队实操4㎡老房卫生间改造，防水涂刷58元/㎡、地砖铺贴68元/㎡，全流程明码标价，适合正在看工地细节的业主参考。",
        hashtags: ["贵阳装修", "卫生间改造"],
      },
    });
    assert.equal(updatedDraftRes.statusCode, 200);

    // Add quote item with filled amount & verify copy quotes
    const addQuoteRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/quotes/items`,
      headers: headersA,
      payload: { itemName: "地砖铺贴人工", unit: "元/㎡", amount: "68", scopeNote: "800x800瓷砖" },
    });
    assert.equal(addQuoteRes.statusCode, 201);
    const quoteStateV2 = TaskQuoteStateResponseSchema.parse(addQuoteRes.json()).quoteState;
    const quoteItemId = quoteStateV2.items[0]!.id;

    const verifyCopyQuoteRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/quotes/verify-copy`,
      headers: headersA,
      payload: { expectedQuoteVersion: quoteStateV2.quoteVersion },
    });
    assert.equal(verifyCopyQuoteRes.statusCode, 200);

    // Run builtin check + lingke_manual check
    const builtinRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/checks/builtin`,
      headers: headersA,
      payload: {},
    });
    assert.equal(builtinRes.statusCode, 201);

    const lingkeRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/checks/lingke-manual`,
      headers: headersA,
      payload: { status: "passed", note: "零客手工复核无违禁词" },
    });
    assert.equal(lingkeRes.statusCode, 201);

    // Create before + after + quote_generated slots
    const beforeSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: { slotType: "before", sortOrder: 0, isCover: true },
        })
      ).json(),
    ).slot;
    const afterSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: { slotType: "after", sortOrder: 1, parentSlotId: beforeSlot.id },
        })
      ).json(),
    ).slot;
    const quoteCardSlot = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/image-slots`,
          headers: headersA,
          payload: { slotType: "quote_generated", sortOrder: 2 },
        })
      ).json(),
    ).slot;

    // Insert selected media_assets (before, after, and quote_card initially UNCONFIRMED!)
    const [beforeAsset, afterAsset, quoteCardAssetV2] = await db
      .insert(mediaAssets)
      .values([
        {
          taskId: task.id,
          ownerUserId: userA.id,
          slotId: beforeSlot.id,
          storageKey: "tasks/u/t/before/1.png",
          sha256: "1".repeat(64),
          mimeType: "image/png",
          width: 1080,
          height: 1440,
          fileSize: 4000,
          assetKind: "before",
        },
        {
          taskId: task.id,
          ownerUserId: userA.id,
          slotId: afterSlot.id,
          storageKey: "tasks/u/t/after/1.png",
          sha256: "2".repeat(64),
          mimeType: "image/png",
          width: 1080,
          height: 1440,
          fileSize: 4200,
          assetKind: "after",
        },
        {
          taskId: task.id,
          ownerUserId: userA.id,
          slotId: quoteCardSlot.id,
          storageKey: "tasks/u/t/quote_card/v2.png",
          sha256: "3".repeat(64),
          mimeType: "image/png",
          width: 1080,
          height: 1440,
          fileSize: 3800,
          assetKind: "quote_card",
          boundQuoteVersion: quoteStateV2.quoteVersion,
          fullImageConfirmedAt: null,
          fullImageConfirmedQuoteVersion: null,
        },
      ])
      .returning();

    for (const [slotId, assetId] of [
      [beforeSlot.id, beforeAsset!.id],
      [afterSlot.id, afterAsset!.id],
      [quoteCardSlot.id, quoteCardAssetV2!.id],
    ] as const) {
      await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/image-slots/${slotId}/select-asset`,
        headers: headersA,
        payload: { assetId },
      });
    }

    // Re-submit for review; quote_card is NOT full-image confirmed yet -> MUST block approve (400 QUOTE_IMAGE_UNCONFIRMED)!
    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/submit`,
      headers: headersA,
      payload: {},
    });

    const reviewUnconfirmedQuote = TaskReviewSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/review`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).review;
    assert.equal(reviewUnconfirmedQuote.canApprove, false);
    assert.equal(
      reviewUnconfirmedQuote.blockers.some((b) => b.code === "QUOTE_IMAGE_UNCONFIRMED"),
      true,
    );

    const approveUnconfirmedRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/approve`,
      headers: headersA,
      payload: {
        expectedDraftRevision: reviewUnconfirmedQuote.draft.revision,
        expectedContentHash: reviewUnconfirmedQuote.draft.contentHash,
        expectedQuoteVersion: reviewUnconfirmedQuote.task.quoteVersion,
        expectedSlotAssetOrder: reviewUnconfirmedQuote.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(approveUnconfirmedRes.statusCode, 400);
    console.log("PASS [3/8]: Unconfirmed quote_card blocked release approval (400 QUOTE_IMAGE_UNCONFIRMED).");

    // 4. Complete full-image confirmation -> stale view check (409) -> valid approve creates Release V1 (201)!
    const confirmQuoteImgRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/confirm-full-image`,
      headers: headersA,
      payload: {
        assetId: quoteCardAssetV2!.id,
        expectedQuoteVersion: quoteStateV2.quoteVersion,
        confirmCheckedTargetRows: true,
        confirmCheckedOtherRowsAndLayout: true,
      },
    });
    assert.equal(confirmQuoteImgRes.statusCode, 200);

    const reviewReady = TaskReviewSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/review`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).review;
    assert.equal(reviewReady.canApprove, true);
    assert.equal(reviewReady.blockers.length, 0);

    // Concurrency / stale-view guard: wrong expectedDraftRevision -> 409 CONFLICT
    const staleApproveRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/approve`,
      headers: headersA,
      payload: {
        expectedDraftRevision: reviewReady.draft.revision - 1,
        expectedContentHash: reviewReady.draft.contentHash,
        expectedQuoteVersion: reviewReady.task.quoteVersion,
        expectedSlotAssetOrder: reviewReady.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(staleApproveRes.statusCode, 409);

    // Valid approve -> creates immutable Release V1
    const approveV1Res = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/approve`,
      headers: headersA,
      payload: {
        expectedDraftRevision: reviewReady.draft.revision,
        expectedContentHash: reviewReady.draft.contentHash,
        expectedQuoteVersion: reviewReady.task.quoteVersion,
        expectedSlotAssetOrder: reviewReady.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(approveV1Res.statusCode, 201);
    const v1Action = TaskReleaseActionResponseSchema.parse(approveV1Res.json());
    assert.equal(v1Action.workStatus, "ready_to_publish");
    assert.ok(v1Action.release);
    assert.equal(v1Action.release.releaseNo, 1);
    assert.equal(v1Action.release.releaseStatus, "active");
    assert.equal(v1Action.release.wasEverClaimable, true);
    assert.equal(v1Action.release.approvedDateBj, "2026-12-06"); // UTC 16:30 -> BJ next day!
    assert.equal(v1Action.release.assets.length, 3);
    assert.equal(v1Action.release.assets[0]!.isCover, true);
    assert.equal(v1Action.release.assets[0]!.sortOrder, 0);
    // Internal reject note MUST NOT leak into release body snapshot!
    assert.equal(v1Action.release.bodySnapshot.includes("内部备注"), false);
    console.log("PASS [4/8]: Stale-view guard (409) & immutable Release V1 freeze (active, BJ date 2026-12-06, 3 ordered assets) passed.");

    // 5. Start revision -> IMMEDIATELY suspends V1 (active -> suspended, was_ever_claimable=true) & moves task to editing!
    const reviseRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/revise`,
      headers: headersA,
      payload: { reason: "临时改价 68 -> 75 元/㎡" },
    });
    assert.equal(reviseRes.statusCode, 200);
    const reviseBody = TaskReleaseActionResponseSchema.parse(reviseRes.json());
    assert.equal(reviseBody.workStatus, "editing");
    assert.equal(reviseBody.suspendedReleaseId, v1Action.release.id);
    assert.equal(reviseBody.release?.releaseStatus, "suspended");
    assert.equal(reviseBody.release?.wasEverClaimable, true);
    console.log("PASS [5/8]: Starting revision immediately suspended Release V1 (active -> suspended, was_ever_claimable=true).");

    // 6. Edit a single punctuation mark in body -> old builtin & lingke checks instantly become stale!
    const punctEditRes = await app.inject({
      method: "PUT",
      url: `/api/tasks/${task.id}/draft`,
      headers: headersA,
      payload: {
        expectedRevision: reviewReady.draft.revision,
        title: "贵阳4㎡老旧卫生间翻新实录（最新报价）",
        body: "贵阳本地团队实操4㎡老房卫生间改造，防水涂刷58元/㎡、地砖铺贴75元/㎡，全流程明码标价，适合正在看工地细节的业主参考！",
        hashtags: ["贵阳装修", "卫生间改造"],
      },
    });
    assert.equal(punctEditRes.statusCode, 200);

    // Bump quote price 68 -> 75 -> invalidates copy quote verification & quote_card image!
    const bumpQuoteRes = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${task.id}/quotes/items/${quoteItemId}`,
      headers: headersA,
      payload: { amount: "75" },
    });
    assert.equal(bumpQuoteRes.statusCode, 200);
    const quoteStateV3 = TaskQuoteStateResponseSchema.parse(bumpQuoteRes.json()).quoteState;

    const reviewAfterEdits = TaskReviewSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/review`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).review;
    const staleCodes = new Set(reviewAfterEdits.blockers.map((b) => b.code));
    assert.equal(staleCodes.has("BUILTIN_CHECK_STALE"), true);
    assert.equal(staleCodes.has("LINGKE_CHECK_STALE"), true);
    assert.equal(staleCodes.has("COPY_QUOTE_NOT_VERIFIED"), true);
    assert.equal(staleCodes.has("QUOTE_IMAGE_STALE"), true);
    console.log("PASS [6/8]: Editing copy & quote price instantly surfaced BUILTIN_CHECK_STALE, LINGKE_CHECK_STALE, COPY_QUOTE_NOT_VERIFIED & QUOTE_IMAGE_STALE.");

    // 7. Re-verify copy quote, re-run builtin & lingke, select & confirm new V3 quote_card -> approve V2 supersedes V1!
    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/quotes/verify-copy`,
      headers: headersA,
      payload: { expectedQuoteVersion: quoteStateV3.quoteVersion },
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/checks/builtin`,
      headers: headersA,
      payload: {},
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/checks/lingke-manual`,
      headers: headersA,
      payload: { status: "passed", note: "V2复查通过" },
    });

    const [quoteCardAssetV3] = await db
      .insert(mediaAssets)
      .values({
        taskId: task.id,
        ownerUserId: userA.id,
        slotId: quoteCardSlot.id,
        storageKey: "tasks/u/t/quote_card/v3.png",
        sha256: "4".repeat(64),
        mimeType: "image/png",
        width: 1080,
        height: 1440,
        fileSize: 3900,
        assetKind: "quote_card",
        boundQuoteVersion: quoteStateV3.quoteVersion,
      })
      .returning();

    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/select-asset`,
      headers: headersA,
      payload: { assetId: quoteCardAssetV3!.id },
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/image-slots/${quoteCardSlot.id}/confirm-full-image`,
      headers: headersA,
      payload: {
        assetId: quoteCardAssetV3!.id,
        expectedQuoteVersion: quoteStateV3.quoteVersion,
        confirmCheckedTargetRows: true,
        confirmCheckedOtherRowsAndLayout: true,
      },
    });

    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/submit`,
      headers: headersA,
      payload: {},
    });

    const reviewReadyV2 = TaskReviewSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/review`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).review;
    assert.equal(reviewReadyV2.canApprove, true);

    const approveV2Res = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/approve`,
      headers: headersA,
      payload: {
        expectedDraftRevision: reviewReadyV2.draft.revision,
        expectedContentHash: reviewReadyV2.draft.contentHash,
        expectedQuoteVersion: reviewReadyV2.task.quoteVersion,
        expectedSlotAssetOrder: reviewReadyV2.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(approveV2Res.statusCode, 201);
    const v2Action = TaskReleaseActionResponseSchema.parse(approveV2Res.json());
    assert.equal(v2Action.release?.releaseNo, 2);
    assert.equal(v2Action.release?.releaseStatus, "active");

    const allReleases = TaskReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/releases`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    ).items;
    assert.equal(allReleases.length, 2);
    const relV2 = allReleases.find((r) => r.releaseNo === 2)!;
    const relV1 = allReleases.find((r) => r.releaseNo === 1)!;
    assert.equal(relV2.releaseStatus, "active");
    assert.equal(relV1.releaseStatus, "superseded");
    assert.equal(relV1.wasEverClaimable, true);
    assert.equal(relV1.quoteVersion, quoteStateV2.quoteVersion);
    assert.equal(relV2.quoteVersion, quoteStateV3.quoteVersion);
    console.log("PASS [7/8]: Approving Release V2 transitioned V1 suspended -> superseded while keeping V1 immutable snapshot intact.");

    // 8. Cross-user isolation
    const crossReview = await app.inject({
      method: "GET",
      url: `/api/tasks/${task.id}/review`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossReview.statusCode, 404);

    const crossRevise = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/review/revise`,
      headers: headersB,
      payload: {},
    });
    assert.equal(crossRevise.statusCode, 404);
    console.log("PASS [8/8]: Cross-user isolation verified (404 on foreign task review & release actions).");
    console.log("ALL 8 PG 16 REVIEW GATES & IMMUTABLE RELEASE CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 reviews integration test failed:", error);
  process.exitCode = 1;
});
