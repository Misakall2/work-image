import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createDb,
  createDbPool,
  devices,
  phoneGroups,
  resetDatabaseSchema,
  runMigrations,
  userSessions,
  users,
} from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  ConfirmDailyPriceResponseSchema,
  ImageSlotResponseSchema,
  PriceConfirmRequiredErrorSchema,
  ReadyReleaseListResponseSchema,
  ReleaseClaimCheckResponseSchema,
  ReleaseClaimCopyResponseSchema,
  ReleaseClaimErrorSchema,
  TaskDetailResponseSchema,
  TaskQuoteStateResponseSchema,
  TaskReleaseActionResponseSchema,
  TaskReviewSummaryResponseSchema,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { buildApp } from "../app.js";
import {
  deriveCsrfToken,
  generateSessionToken,
  parseAllowedOrigins,
  resolveCsrfHmacKey,
  sha256Hex,
} from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";
import { InMemoryApiMediaStore } from "../images/media-store.js";
import { parseStoreZip } from "./zip-store.js";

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
    throw new Error("DATABASE_URL is required for claims integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  const mediaStore = new InMemoryApiMediaStore();
  const csrfHmacKey = resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY");

  // Mutable test clock: starts at Beijing 2026-12-05 23:30:00 (UTC 2026-12-05T15:30:00Z)
  let currentNow = new Date("2026-12-05T15:30:00.000Z");

  const app = buildApp({
    logLevel: "silent",
    db,
    mediaStore,
    now: () => currentNow,
    authConfig: {
      cookieName: "wi_session",
      cookieSecure: false,
      absoluteTtlDays: 30,
      idleTtlDays: 7,
      csrfHmacKey,
      allowedOrigins: parseAllowedOrigins("http://localhost:3000"),
    },
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 1 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 1 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 1 }),
    },
  });

  async function createMobileDeviceSession(params: {
    userId: string;
    phoneGroupId: string;
    deviceName: string;
  }): Promise<{ deviceId: string; cookie: string; csrfToken: string }> {
    const [dev] = await db
      .insert(devices)
      .values({
        ownerUserId: params.userId,
        deviceType: "mobile",
        phoneGroupId: params.phoneGroupId,
        deviceName: params.deviceName,
        boundAt: currentNow,
        lastSeenAt: currentNow,
      })
      .returning();
    assert.ok(dev);

    const sessionId = randomUUID();
    const rawToken = generateSessionToken();
    const csrfToken = deriveCsrfToken(csrfHmacKey, sessionId, 1);

    await db.insert(userSessions).values({
      id: sessionId,
      userId: params.userId,
      deviceId: dev.id,
      sessionTokenHash: sha256Hex(rawToken),
      csrfEpoch: 1,
      csrfTokenHash: sha256Hex(csrfToken),
      expiresAt: new Date(currentNow.getTime() + 30 * 86400_000),
      idleExpiresAt: new Date(currentNow.getTime() + 7 * 86400_000),
    });

    return { deviceId: dev.id, cookie: rawToken, csrfToken };
  }

  try {
    const pwHash = await hashPassword("OperatorPass!2026");
    const [userA, userB] = await db
      .insert(users)
      .values([
        { username: "claim_op_a", passwordHash: pwHash },
        { username: "claim_op_b", passwordHash: pwHash },
      ])
      .returning();
    assert.ok(userA && userB);

    // Login PC A & PC B
    const loginA = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "claim_op_a", password: "OperatorPass!2026", deviceName: "PC A" },
    });
    const pcCookieA = extractCookieValue(loginA.headers["set-cookie"], "wi_session");
    const pcCsrfA = AuthSessionResponseSchema.parse(loginA.json()).csrfToken;
    const pcHeadersA = {
      origin: "http://localhost:3000",
      cookie: `wi_session=${pcCookieA}`,
      "x-csrf-token": pcCsrfA,
    };

    const loginB = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "claim_op_b", password: "OperatorPass!2026", deviceName: "PC B" },
    });
    const pcCookieB = extractCookieValue(loginB.headers["set-cookie"], "wi_session");

    // Create 2 phone groups (Group A & Group B) and 3 mobile devices
    const [groupA, groupB] = await db
      .insert(phoneGroups)
      .values([
        { ownerUserId: userA.id, name: "主力发布手机A组" },
        { ownerUserId: userA.id, name: "副机发布手机B组" },
      ])
      .returning();
    assert.ok(groupA && groupB);

    const mobileA1 = await createMobileDeviceSession({
      userId: userA.id,
      phoneGroupId: groupA.id,
      deviceName: "iPhone A1",
    });
    const mobileA2 = await createMobileDeviceSession({
      userId: userA.id,
      phoneGroupId: groupA.id,
      deviceName: "iPhone A2",
    });
    const mobileB1 = await createMobileDeviceSession({
      userId: userA.id,
      phoneGroupId: groupB.id,
      deviceName: "Android B1",
    });

    // Create Account A bound to Group A
    const accA = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: pcHeadersA,
          payload: {
            platform: "xhs",
            platformAccountCode: "xhs_gy_claim_01",
            nickname: "贵阳瓦工老陈",
            trade: "厨卫贴砖",
            city: "贵阳",
            phoneGroupId: groupA.id,
          },
        })
      ).json(),
    ).account;

    const samplePng = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 220, g: 215, b: 205 } },
    })
      .png()
      .toBuffer();

    // Helper: create & approve a task (priced or unpriced) -> returns { taskId, release, assetId, quoteItemId }
    async function createApprovedRelease(opts: {
      priced: boolean;
      title: string;
      body: string;
    }): Promise<{ taskId: string; releaseId: string; assetId: string; quoteItemId: string | null }> {
      const task = TaskDetailResponseSchema.parse(
        (
          await app.inject({
            method: "POST",
            url: "/api/tasks",
            headers: pcHeadersA,
            payload: {
              accountId: accA.id,
              imageMode: "standalone",
              topicAngle: opts.title,
              mustKeepItems: ["贵阳"],
            },
          })
        ).json(),
      ).task;

      await app.inject({
        method: "PUT",
        url: `/api/tasks/${task.id}/draft`,
        headers: pcHeadersA,
        payload: {
          expectedRevision: 1,
          title: opts.title,
          body: opts.body,
          hashtags: ["贵阳装修", "工地实拍"],
        },
      });

      let quoteItemId: string | null = null;
      if (opts.priced) {
        const addedQ = TaskQuoteStateResponseSchema.parse(
          (
            await app.inject({
              method: "POST",
              url: `/api/tasks/${task.id}/quotes/items`,
              headers: pcHeadersA,
              payload: { itemName: "瓷砖铺贴", unit: "元/㎡", amount: "68", scopeNote: "800x800地砖" },
            })
          ).json(),
        ).quoteState;
        quoteItemId = addedQ.items[0]!.id;
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/quotes/verify-copy`,
          headers: pcHeadersA,
          payload: { expectedQuoteVersion: addedQ.quoteVersion },
        });
      }

      await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/checks/builtin`,
        headers: pcHeadersA,
        payload: {},
      });
      await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/checks/lingke-manual`,
        headers: pcHeadersA,
        payload: { status: "passed", note: "手工查词通过" },
      });

      const slot = ImageSlotResponseSchema.parse(
        (
          await app.inject({
            method: "POST",
            url: `/api/tasks/${task.id}/image-slots`,
            headers: pcHeadersA,
            payload: { slotType: "standalone", sortOrder: 0, isCover: true },
          })
        ).json(),
      ).slot;

      const uploaded = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/media/upload`,
        headers: pcHeadersA,
        payload: {
          slotId: slot.id,
          assetKind: "standalone",
          base64Data: samplePng.toString("base64"),
          filename: "cover.png",
        },
      });
      assert.equal(uploaded.statusCode, 201);
      const assetId = (uploaded.json() as { asset: { id: string } }).asset.id;

      await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/image-slots/${slot.id}/select-asset`,
        headers: pcHeadersA,
        payload: { assetId },
      });

      await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/review/submit`,
        headers: pcHeadersA,
        payload: {},
      });

      const summary = TaskReviewSummaryResponseSchema.parse(
        (
          await app.inject({
            method: "GET",
            url: `/api/tasks/${task.id}/review`,
            headers: { cookie: `wi_session=${pcCookieA}` },
          })
        ).json(),
      ).review;

      const approved = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/review/approve`,
        headers: pcHeadersA,
        payload: {
          expectedDraftRevision: summary.draft.revision,
          expectedContentHash: summary.draft.contentHash,
          expectedQuoteVersion: summary.task.quoteVersion,
          expectedSlotAssetOrder: summary.expectedSlotAssetOrder,
          confirmFactsAndMustKeep: true,
          confirmImageCopyAlignment: true,
          confirmFinalQuotesAndOrder: true,
        },
      });
      assert.equal(approved.statusCode, 201);
      const release = TaskReleaseActionResponseSchema.parse(approved.json()).release!;
      return { taskId: task.id, releaseId: release.id, assetId, quoteItemId };
    }

    const pricedRel = await createApprovedRelease({
      priced: true,
      title: "贵阳贴砖68元透明报价版",
      body: "贵阳本地老师傅实拍工地经验分享，地砖铺贴68元/㎡明码标价，工艺细节透明。",
    });
    const freeRel = await createApprovedRelease({
      priced: false,
      title: "贵阳瓦工避坑干货无价版",
      body: "贵阳老房厨卫验收五个关键检查点：空鼓锤轻敲四角、坡度导流测试与阴角直度核验。",
    });

    // 1. Auth & CSRF enforcement
    assert.equal(
      (await app.inject({ method: "GET", url: `/api/releases/${pricedRel.releaseId}/claim-check` }))
        .statusCode,
      401,
    );
    const badCsrf = await app.inject({
      method: "POST",
      url: `/api/releases/${pricedRel.releaseId}/confirm-daily-price`,
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${pcCookieA}` },
      payload: { expectedQuoteVersion: 2, confirmPriceStillValid: true },
    });
    assert.equal(badCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(badCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/12]: Claim endpoints enforce 401 session auth and 403 CSRF_INVALID.");

    // 2. Same Beijing day (2026-12-05): PC & Mobile A1 can immediately claim check, copy & original asset binary
    const sameDayCheck = ReleaseClaimCheckResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/releases/${pricedRel.releaseId}/claim-check`,
          headers: { cookie: `wi_session=${mobileA1.cookie}` },
        })
      ).json(),
    );
    assert.equal(sameDayCheck.claimable, true);
    assert.equal(sameDayCheck.approvedDateBj, "2026-12-05");
    assert.equal(sameDayCheck.todayDateBj, "2026-12-05");

    const sameDayCopy = ReleaseClaimCopyResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/releases/${pricedRel.releaseId}/copy`,
          headers: { cookie: `wi_session=${mobileA1.cookie}` },
        })
      ).json(),
    );
    assert.equal(sameDayCopy.accountPlatformCode, "xhs_gy_claim_01");
    assert.equal(sameDayCopy.assets.length, 1);
    assert.equal(sameDayCopy.assets[0]!.suggestedFilename, "01-cover.png");

    const sameDayImg = await app.inject({
      method: "GET",
      url: `/api/releases/${pricedRel.releaseId}/assets/${pricedRel.assetId}/content`,
      headers: { cookie: `wi_session=${mobileA1.cookie}` },
    });
    assert.equal(sameDayImg.statusCode, 200);
    assert.equal(sameDayImg.headers["cache-control"], "private, no-store");
    assert.equal(Buffer.compare(sameDayImg.rawPayload, samplePng), 0);
    console.log("PASS [2/12]: Same-day priced release passed ClaimGuard on Mobile A1 (claim-check, copy, private original image).");

    // 3. Mobile Phone-Group strict isolation: Mobile B1 (Group B) MUST be blocked (403) on Group A's account!
    for (const url of [
      `/api/releases/${pricedRel.releaseId}/claim-check`,
      `/api/releases/${pricedRel.releaseId}/copy`,
      `/api/releases/${pricedRel.releaseId}/assets/${pricedRel.assetId}/content`,
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { cookie: `wi_session=${mobileB1.cookie}` },
      });
      assert.equal(res.statusCode, 403, `Expected 403 for wrong mobile group on ${url}`);
    }
    const crossGroupConfirm = await app.inject({
      method: "POST",
      url: `/api/releases/${pricedRel.releaseId}/confirm-daily-price`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobileB1.cookie}`,
        "x-csrf-token": mobileB1.csrfToken,
      },
      payload: { expectedQuoteVersion: 2, confirmPriceStillValid: true },
    });
    assert.equal(crossGroupConfirm.statusCode, 403);
    console.log("PASS [3/12]: Mobile phone-group isolation strictly blocked Mobile B1 (403) across all claim & confirm endpoints.");

    // 4. Device revocation cascade -> frozen 403 DEVICE_REVOKED { requiresRelogin: true }
    const revokeRes = await app.inject({
      method: "POST",
      url: `/api/auth/devices/${mobileA1.deviceId}/revoke`,
      headers: pcHeadersA,
      payload: { reason: "手机遗失吊销测试" },
    });
    assert.equal(revokeRes.statusCode, 200);

    const revokedClaim = await app.inject({
      method: "GET",
      url: `/api/releases/${pricedRel.releaseId}/copy`,
      headers: { cookie: `wi_session=${mobileA1.cookie}` },
    });
    assert.equal(revokedClaim.statusCode, 403);
    const revokedErr = AuthSecurityErrorSchema.parse(revokedClaim.json());
    assert.equal(revokedErr.code, "DEVICE_REVOKED");
    assert.equal(revokedErr.requiresRelogin, true);
    console.log("PASS [4/12]: Revoked Mobile A1 immediately blocked with frozen 403 DEVICE_REVOKED.");

    // 5. Cross Beijing midnight: UTC 2026-12-05T16:05:00Z => Beijing 2026-12-06 00:05:00!
    // Priced release MUST return 428 PRICE_CONFIRM_REQUIRED on ALL claim endpoints; unpriced release passes 200!
    currentNow = new Date("2026-12-05T16:05:00.000Z");

    for (const url of [
      `/api/releases/${pricedRel.releaseId}/claim-check`,
      `/api/releases/${pricedRel.releaseId}/copy`,
      `/api/releases/${pricedRel.releaseId}/assets/${pricedRel.assetId}/content`,
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { cookie: `wi_session=${mobileA2.cookie}` },
      });
      assert.equal(res.statusCode, 428, `Expected 428 PRICE_CONFIRM_REQUIRED on ${url}`);
      const err428 = PriceConfirmRequiredErrorSchema.parse(res.json());
      assert.equal(err428.code, "PRICE_CONFIRM_REQUIRED");
      assert.equal(err428.approvedDateBj, "2026-12-05");
      assert.equal(err428.todayDateBj, "2026-12-06");
      assert.equal(err428.quoteSnapshot.items[0]!.itemName, "瓷砖铺贴");
      assert.equal(err428.quoteSnapshot.items[0]!.amountText, "68");
    }

    // Unpriced release from yesterday passes without daily price confirmation!
    const freeNextDay = await app.inject({
      method: "GET",
      url: `/api/releases/${freeRel.releaseId}/copy`,
      headers: { cookie: `wi_session=${mobileA2.cookie}` },
    });
    assert.equal(freeNextDay.statusCode, 200);
    console.log("PASS [5/12]: Crossing Beijing midnight enforced 428 PRICE_CONFIRM_REQUIRED on priced release (all 3 endpoints) while allowing unpriced release.");

    // 6. One-shot daily price confirmation on Mobile A2 -> idempotent repeat -> reused by PC on same Beijing day -> expires next day!
    const confirm1 = await app.inject({
      method: "POST",
      url: `/api/releases/${pricedRel.releaseId}/confirm-daily-price`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobileA2.cookie}`,
        "x-csrf-token": mobileA2.csrfToken,
      },
      payload: { expectedQuoteVersion: 2, confirmPriceStillValid: true },
    });
    assert.equal(confirm1.statusCode, 200);
    const confirmBody1 = ConfirmDailyPriceResponseSchema.parse(confirm1.json());
    assert.equal(confirmBody1.reused, false);
    assert.equal(confirmBody1.confirmation.confirmDateBj, "2026-12-06");

    // Idempotent repeat returns reused=true
    const confirm2 = await app.inject({
      method: "POST",
      url: `/api/releases/${pricedRel.releaseId}/confirm-daily-price`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobileA2.cookie}`,
        "x-csrf-token": mobileA2.csrfToken,
      },
      payload: { expectedQuoteVersion: 2, confirmPriceStillValid: true },
    });
    assert.equal(ConfirmDailyPriceResponseSchema.parse(confirm2.json()).reused, true);

    // PC immediately reuses Mobile A2's confirmation for 2026-12-06!
    const pcReusedCopy = await app.inject({
      method: "GET",
      url: `/api/releases/${pricedRel.releaseId}/copy`,
      headers: { cookie: `wi_session=${pcCookieA}` },
    });
    assert.equal(pcReusedCopy.statusCode, 200);

    // Advance to Beijing 2026-12-07 -> requires fresh confirmation for new Beijing day!
    currentNow = new Date("2026-12-06T16:10:00.000Z");
    const day3Check = await app.inject({
      method: "GET",
      url: `/api/releases/${pricedRel.releaseId}/claim-check`,
      headers: { cookie: `wi_session=${pcCookieA}` },
    });
    assert.equal(day3Check.statusCode, 428);
    assert.equal(PriceConfirmRequiredErrorSchema.parse(day3Check.json()).todayDateBj, "2026-12-07");
    console.log("PASS [6/12]: Daily price confirmation is idempotent, shared across devices on same Beijing day, and re-prompts on next Beijing day.");

    // 7. PC starts revision -> V1 immediately suspended -> ALL claim endpoints return frozen 409 RELEASE_SUSPENDED!
    const reviseRes = await app.inject({
      method: "POST",
      url: `/api/tasks/${pricedRel.taskId}/review/revise`,
      headers: pcHeadersA,
      payload: { reason: "今日材料涨价改价" },
    });
    assert.equal(reviseRes.statusCode, 200);

    for (const url of [
      `/api/releases/${pricedRel.releaseId}/claim-check`,
      `/api/releases/${pricedRel.releaseId}/copy`,
      `/api/releases/${pricedRel.releaseId}/assets/${pricedRel.assetId}/content`,
    ]) {
      const res = await app.inject({
        method: "GET",
        url,
        headers: { cookie: `wi_session=${mobileA2.cookie}` },
      });
      assert.equal(res.statusCode, 409, `Expected 409 RELEASE_SUSPENDED on ${url}`);
      const err409 = ReleaseClaimErrorSchema.parse(res.json());
      assert.equal(err409.code, "RELEASE_SUSPENDED");
      assert.equal(err409.activeReleaseId, null);
      assert.equal(err409.taskWorkStatus, "editing");
      assert.equal(err409.canArchiveOldRelease, true);
    }
    console.log("PASS [7/12]: Starting revision immediately triggered frozen 409 RELEASE_SUSPENDED across check, copy, and image proxy.");

    // 8. Approve V2 -> old V1 returns frozen 409 RELEASE_SUPERSEDED pointing to V2; V2 succeeds 200!
    const bumpQ = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/tasks/${pricedRel.taskId}/quotes/items/${pricedRel.quoteItemId!}`,
          headers: pcHeadersA,
          payload: { amount: "75" },
        })
      ).json(),
    ).quoteState;
    await app.inject({
      method: "POST",
      url: `/api/tasks/${pricedRel.taskId}/quotes/verify-copy`,
      headers: pcHeadersA,
      payload: { expectedQuoteVersion: bumpQ.quoteVersion },
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${pricedRel.taskId}/review/submit`,
      headers: pcHeadersA,
      payload: {},
    });
    const revV2 = TaskReviewSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${pricedRel.taskId}/review`,
          headers: { cookie: `wi_session=${pcCookieA}` },
        })
      ).json(),
    ).review;
    const approveV2 = await app.inject({
      method: "POST",
      url: `/api/tasks/${pricedRel.taskId}/review/approve`,
      headers: pcHeadersA,
      payload: {
        expectedDraftRevision: revV2.draft.revision,
        expectedContentHash: revV2.draft.contentHash,
        expectedQuoteVersion: revV2.task.quoteVersion,
        expectedSlotAssetOrder: revV2.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(approveV2.statusCode, 201);
    const v2Id = TaskReleaseActionResponseSchema.parse(approveV2.json()).release!.id;

    const oldV1Res = await app.inject({
      method: "GET",
      url: `/api/releases/${pricedRel.releaseId}/copy`,
      headers: { cookie: `wi_session=${mobileA2.cookie}` },
    });
    assert.equal(oldV1Res.statusCode, 409);
    const supersededErr = ReleaseClaimErrorSchema.parse(oldV1Res.json());
    assert.equal(supersededErr.code, "RELEASE_SUPERSEDED");
    assert.equal(supersededErr.activeReleaseId, v2Id);
    assert.equal(supersededErr.canArchiveOldRelease, true);

    const newV2Res = await app.inject({
      method: "GET",
      url: `/api/releases/${v2Id}/copy`,
      headers: { cookie: `wi_session=${mobileA2.cookie}` },
    });
    assert.equal(newV2Res.statusCode, 200);
    console.log("PASS [8/12]: Old V1 returned frozen 409 RELEASE_SUPERSEDED pointing to V2 while V2 claimed cleanly.");

    // 9. Cross-user isolation (User B gets 404 on User A's release)
    const foreignRes = await app.inject({
      method: "GET",
      url: `/api/releases/${v2Id}/claim-check`,
      headers: { cookie: `wi_session=${pcCookieB}` },
    });
    assert.equal(foreignRes.statusCode, 404);

    // Ensure session still clean
    const devCheck = await db.select().from(devices).where(eq(devices.id, mobileA1.deviceId)).limit(1);
    assert.ok(devCheck[0]?.revokedAt);
    console.log("PASS [9/12]: Cross-user isolation verified (404 on foreign release claim).");

    // 10. Ready list (/api/claims/ready): mobile ignores spoofed ?phoneGroupId=groupA & sees only its own group; PC sees all
    const readyMobileB = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/claims/ready?phoneGroupId=${groupA.id}`,
          headers: { cookie: `wi_session=${mobileB1.cookie}` },
        })
      ).json(),
    );
    assert.equal(readyMobileB.deviceType, "mobile");
    assert.equal(readyMobileB.enforcedPhoneGroupId, groupB.id);
    assert.equal(readyMobileB.items.length, 0);

    const readyMobileA = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/claims/ready",
          headers: { cookie: `wi_session=${mobileA2.cookie}` },
        })
      ).json(),
    );
    assert.equal(readyMobileA.enforcedPhoneGroupId, groupA.id);
    assert.equal(readyMobileA.items.some((i) => i.releaseId === v2Id), true);
    assert.equal(readyMobileA.items.some((i) => i.releaseId === freeRel.releaseId), true);

    const readyPc = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/claims/ready",
          headers: { cookie: `wi_session=${pcCookieA}` },
        })
      ).json(),
    );
    assert.equal(readyPc.deviceType, "pc");
    assert.equal(readyPc.enforcedPhoneGroupId, null);
    assert.equal(readyPc.items.length, 2);
    console.log("PASS [10/12]: /api/claims/ready enforced server-side phoneGroupId for mobile (ignoring spoofed query) and showed all owned groups on PC.");

    // 11. Lossless ZIP release bundle (/api/releases/:releaseId/bundle.zip): clean 文案.txt + exact PNG bytes matching /copy order
    const bundleRes = await app.inject({
      method: "GET",
      url: `/api/releases/${v2Id}/bundle.zip`,
      headers: { cookie: `wi_session=${pcCookieA}` },
    });
    assert.equal(bundleRes.statusCode, 200);
    assert.equal(bundleRes.headers["content-type"], "application/zip");
    assert.equal(bundleRes.headers["cache-control"], "private, no-store");

    const zipEntries = parseStoreZip(bundleRes.rawPayload);
    assert.equal(zipEntries.length, 2);
    assert.equal(zipEntries[0]!.name, "文案.txt");
    const copyTxt = zipEntries[0]!.data.toString("utf8");
    assert.equal(copyTxt.includes("贵阳贴砖68元透明报价版"), true);
    assert.equal(copyTxt.includes("#贵阳装修"), true);
    assert.equal(copyTxt.includes("今日材料涨价改价"), false); // internal revise note MUST NOT leak!
    assert.equal(zipEntries[1]!.name, "01-cover.png");
    assert.equal(Buffer.compare(zipEntries[1]!.data, samplePng), 0);
    console.log("PASS [11/12]: /api/releases/:id/bundle.zip packed clean 文案.txt + lossless 01-cover.png with zero internal notes.");

    // 12. bundle.zip strictly enforces ClaimGuard (409 on superseded V1, 403 on wrong mobile group, 428 on next Beijing day)
    const bundleOldV1 = await app.inject({
      method: "GET",
      url: `/api/releases/${pricedRel.releaseId}/bundle.zip`,
      headers: { cookie: `wi_session=${pcCookieA}` },
    });
    assert.equal(bundleOldV1.statusCode, 409);
    assert.equal(ReleaseClaimErrorSchema.parse(bundleOldV1.json()).code, "RELEASE_SUPERSEDED");

    const bundleWrongGroup = await app.inject({
      method: "GET",
      url: `/api/releases/${v2Id}/bundle.zip`,
      headers: { cookie: `wi_session=${mobileB1.cookie}` },
    });
    assert.equal(bundleWrongGroup.statusCode, 403);

    // Advance Beijing clock by 1 day -> bundle.zip MUST block with 428 PRICE_CONFIRM_REQUIRED!
    currentNow = new Date(currentNow.getTime() + 24 * 60 * 60 * 1000);
    const bundleNextDay = await app.inject({
      method: "GET",
      url: `/api/releases/${v2Id}/bundle.zip`,
      headers: { cookie: `wi_session=${pcCookieA}` },
    });
    assert.equal(bundleNextDay.statusCode, 428);
    assert.equal(PriceConfirmRequiredErrorSchema.parse(bundleNextDay.json()).code, "PRICE_CONFIRM_REQUIRED");
    console.log("PASS [12/12]: bundle.zip enforced full ClaimGuard (409 RELEASE_SUPERSEDED, 403 wrong mobile group, 428 cross-day price).");
    console.log("ALL 12 PG 16 CLAIMGUARD, READY LIST & RELEASE BUNDLE CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 claims integration test failed:", error);
  process.exitCode = 1;
});
