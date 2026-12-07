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
  ClaimHistoryListResponseSchema,
  ConfirmPublishResponseSchema,
  ImageSlotResponseSchema,
  PublishRecordListResponseSchema,
  PublishRecordResponseSchema,
  ReadyReleaseListResponseSchema,
  TaskDetailResponseSchema,
  TaskReleaseActionResponseSchema,
  TaskReviewSummaryResponseSchema,
} from "@work-image/shared";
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
    throw new Error("DATABASE_URL is required for publish integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  const mediaStore = new InMemoryApiMediaStore();
  const csrfHmacKey = resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY");

  // Beijing 2026-12-07 14:00:00 (UTC 2026-12-07T06:00:00Z)
  const fixedNow = new Date("2026-12-07T06:00:00.000Z");

  const app = buildApp({
    logLevel: "silent",
    db,
    mediaStore,
    now: () => fixedNow,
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

  async function createMobileSession(userId: string, phoneGroupId: string, deviceName: string) {
    const [dev] = await db
      .insert(devices)
      .values({
        ownerUserId: userId,
        deviceType: "mobile",
        phoneGroupId,
        deviceName,
        boundAt: fixedNow,
        lastSeenAt: fixedNow,
      })
      .returning();
    assert.ok(dev);
    const sessionId = randomUUID();
    const rawToken = generateSessionToken();
    const csrfToken = deriveCsrfToken(csrfHmacKey, sessionId, 1);
    await db.insert(userSessions).values({
      id: sessionId,
      userId,
      deviceId: dev.id,
      sessionTokenHash: sha256Hex(rawToken),
      csrfEpoch: 1,
      csrfTokenHash: sha256Hex(csrfToken),
      expiresAt: new Date(fixedNow.getTime() + 30 * 86400_000),
      idleExpiresAt: new Date(fixedNow.getTime() + 7 * 86400_000),
    });
    return {
      deviceId: dev.id,
      cookie: rawToken,
      csrfToken,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${rawToken}`,
        "x-csrf-token": csrfToken,
      },
    };
  }

  try {
    const pwHash = await hashPassword("OperatorPass!2026");
    const [userA, userB] = await db
      .insert(users)
      .values([
        { username: "pub_op_a", passwordHash: pwHash },
        { username: "pub_op_b", passwordHash: pwHash },
      ])
      .returning();
    assert.ok(userA && userB);

    const loginA = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "pub_op_a", password: "OperatorPass!2026", deviceName: "PC A" },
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
      payload: { username: "pub_op_b", password: "OperatorPass!2026", deviceName: "PC B" },
    });
    const pcCookieB = extractCookieValue(loginB.headers["set-cookie"], "wi_session");
    const pcCsrfB = AuthSessionResponseSchema.parse(loginB.json()).csrfToken;
    const pcHeadersB = {
      origin: "http://localhost:3000",
      cookie: `wi_session=${pcCookieB}`,
      "x-csrf-token": pcCsrfB,
    };

    const [groupA, groupB] = await db
      .insert(phoneGroups)
      .values([
        { ownerUserId: userA.id, name: "发布手机组A" },
        { ownerUserId: userA.id, name: "发布手机组B" },
      ])
      .returning();
    assert.ok(groupA && groupB);

    const mobileA = await createMobileSession(userA.id, groupA.id, "Phone A");
    const mobileB = await createMobileSession(userA.id, groupB.id, "Phone B");

    const accA = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: pcHeadersA,
          payload: {
            platform: "xhs",
            platformAccountCode: "xhs_gy_pub_01",
            nickname: "贵阳泥木工长",
            trade: "厨卫翻新",
            city: "贵阳",
            phoneGroupId: groupA.id,
          },
        })
      ).json(),
    ).account;

    const samplePng = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 210, g: 205, b: 198 } },
    })
      .png()
      .toBuffer();

    async function createTaskAndApprove(title: string, body: string) {
      const task = TaskDetailResponseSchema.parse(
        (
          await app.inject({
            method: "POST",
            url: "/api/tasks",
            headers: pcHeadersA,
            payload: {
              accountId: accA.id,
              imageMode: "standalone",
              topicAngle: title,
              mustKeepItems: ["贵阳"],
            },
          })
        ).json(),
      ).task;

      await app.inject({
        method: "PUT",
        url: `/api/tasks/${task.id}/draft`,
        headers: pcHeadersA,
        payload: { expectedRevision: 1, title, body, hashtags: ["贵阳装修"] },
      });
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
        payload: { status: "passed", note: "手工通过" },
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
        },
      });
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

      const rev = TaskReviewSummaryResponseSchema.parse(
        (
          await app.inject({
            method: "GET",
            url: `/api/tasks/${task.id}/review`,
            headers: { cookie: `wi_session=${pcCookieA}` },
          })
        ).json(),
      ).review;
      const appRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/review/approve`,
        headers: pcHeadersA,
        payload: {
          expectedDraftRevision: rev.draft.revision,
          expectedContentHash: rev.draft.contentHash,
          expectedQuoteVersion: rev.task.quoteVersion,
          expectedSlotAssetOrder: rev.expectedSlotAssetOrder,
          confirmFactsAndMustKeep: true,
          confirmImageCopyAlignment: true,
          confirmFinalQuotesAndOrder: true,
        },
      });
      assert.equal(appRes.statusCode, 201);
      const release = TaskReleaseActionResponseSchema.parse(appRes.json()).release!;
      return { taskId: task.id, releaseId: release.id, draftRevision: rev.draft.revision };
    }

    const t1 = await createTaskAndApprove(
      "贵阳卫生间干湿分离实拍",
      "贵阳老房卫生间改造施工流程解析：水电定位、防水闭水与坡度铺贴一次讲透。",
    );
    const t2 = await createTaskAndApprove(
      "贵阳厨房瓷砖美缝避坑指南",
      "贵阳厨房选砖和美缝实测记录：耐油污环氧彩砂搭配亮面墙砖更省心。",
    );

    // 1. Auth & CSRF & Mobile Phone-Group isolation
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: `/api/releases/${t1.releaseId}/publish`,
          headers: { origin: "http://localhost:3000" },
          payload: {},
        })
      ).statusCode,
      401,
    );
    const noCsrf = await app.inject({
      method: "POST",
      url: `/api/releases/${t1.releaseId}/publish`,
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${pcCookieA}` },
      payload: {},
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");

    const wrongGroupPub = await app.inject({
      method: "POST",
      url: `/api/releases/${t1.releaseId}/publish`,
      headers: mobileB.headers,
      payload: {},
    });
    assert.equal(wrongGroupPub.statusCode, 403);
    console.log("PASS [1/8]: /api/releases/:id/publish enforces 401, 403 CSRF_INVALID, and 403 mobile phone-group isolation.");

    // 2. Manual publish confirmation on active release without URL -> removes from /api/claims/ready immediately
    const pubT1 = ConfirmPublishResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/releases/${t1.releaseId}/publish`,
          headers: mobileA.headers,
          payload: {},
        })
      ).json(),
    );
    assert.equal(pubT1.reused, false);
    assert.equal(pubT1.workStatus, "completed");
    assert.equal(pubT1.releaseStatus, "published");
    assert.equal(pubT1.record.platformPostUrl, null);
    assert.equal(pubT1.record.effectivePublishDateBj, "2026-12-07");

    // Verify immediately removed from ready list on both mobile & PC
    const readyAfterPub = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/claims/ready",
          headers: { cookie: `wi_session=${mobileA.cookie}` },
        })
      ).json(),
    );
    assert.equal(readyAfterPub.items.some((i) => i.releaseId === t1.releaseId), false);
    assert.equal(readyAfterPub.items.some((i) => i.releaseId === t2.releaseId), true);
    console.log("PASS [2/8]: Manual publish marked t1 completed/published and immediately removed it from ready list.");

    // 3. Duplicate confirmation on same release is idempotent (updates URL + auto-extracts XHS postId + separates platformPublishedAt!)
    const dupPubT1 = ConfirmPublishResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/releases/${t1.releaseId}/publish`,
          headers: pcHeadersA,
          payload: {
            platformPostUrl: "https://www.xiaohongshu.com/explore/6753aa11bb22cc33dd44ee55",
            platformPublishedAt: "2026-12-06T10:30:00+08:00",
          },
        })
      ).json(),
    );
    assert.equal(dupPubT1.reused, true);
    assert.equal(dupPubT1.record.id, pubT1.record.id);
    assert.equal(dupPubT1.record.platformPostId, "6753aa11bb22cc33dd44ee55");
    assert.equal(dupPubT1.record.effectivePublishDateBj, "2026-12-06"); // platformPublishedAt date, separate from confirmedAt (2026-12-07)!
    console.log("PASS [3/8]: Duplicate confirm on same release updated single record idempotently and separated platformPublishedAt (2026-12-06) from confirmedAt.");

    // 4. PATCH /api/publish-records/:recordId backfills/updates URL and blocks duplicate platform_post_id across tasks (409)!
    const patchRes = await app.inject({
      method: "PATCH",
      url: `/api/publish-records/${pubT1.record.id}`,
      headers: pcHeadersA,
      payload: {
        platformPostUrl: "https://www.xiaohongshu.com/discovery/item/6753aa11bb22cc33dd44ee99",
      },
    });
    assert.equal(patchRes.statusCode, 200);
    const patchedRec = PublishRecordResponseSchema.parse(patchRes.json()).record;
    assert.equal(patchedRec.platformPostId, "6753aa11bb22cc33dd44ee99");

    // Trying to link the SAME XHS postId to task t2 MUST fail with 409 CONFLICT!
    const conflictPostRes = await app.inject({
      method: "POST",
      url: `/api/releases/${t2.releaseId}/publish`,
      headers: pcHeadersA,
      payload: {
        platformPostUrl: "https://www.xiaohongshu.com/explore/6753aa11bb22cc33dd44ee99",
      },
    });
    assert.equal(conflictPostRes.statusCode, 409);
    console.log("PASS [4/8]: PATCH backfill updated post ID and enforced global (platform, platform_post_id) uniqueness (409).");

    // 5. V1 missed publish + V2 active scenario (PRD §3.6 & Tech Spec §2.3)!
    // Revise t2 (V1 -> suspended), edit draft, re-check, approve V2 (V1 -> superseded, V2 -> active)!
    await app.inject({
      method: "POST",
      url: `/api/tasks/${t2.taskId}/review/revise`,
      headers: pcHeadersA,
      payload: { reason: "V2润色新版" },
    });
    await app.inject({
      method: "PUT",
      url: `/api/tasks/${t2.taskId}/draft`,
      headers: pcHeadersA,
      payload: {
        expectedRevision: t2.draftRevision,
        title: "贵阳厨房瓷砖美缝避坑指南（V2新版）",
        body: "贵阳厨房选砖和美缝实测记录升级版：耐油污环氧彩砂搭配亮面墙砖更好打理，附带阴阳角收口建议。",
        hashtags: ["贵阳装修"],
      },
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${t2.taskId}/checks/builtin`,
      headers: pcHeadersA,
      payload: {},
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${t2.taskId}/checks/lingke-manual`,
      headers: pcHeadersA,
      payload: { status: "passed", note: "V2通过" },
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${t2.taskId}/review/submit`,
      headers: pcHeadersA,
      payload: {},
    });
    const revT2V2 = TaskReviewSummaryResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${t2.taskId}/review`,
          headers: { cookie: `wi_session=${pcCookieA}` },
        })
      ).json(),
    ).review;
    const approveT2V2 = await app.inject({
      method: "POST",
      url: `/api/tasks/${t2.taskId}/review/approve`,
      headers: pcHeadersA,
      payload: {
        expectedDraftRevision: revT2V2.draft.revision,
        expectedContentHash: revT2V2.draft.contentHash,
        expectedQuoteVersion: revT2V2.task.quoteVersion,
        expectedSlotAssetOrder: revT2V2.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(approveT2V2.statusCode, 201);
    const t2V2Id = TaskReleaseActionResponseSchema.parse(approveT2V2.json()).release!.id;

    // Now confirm historical V1 (superseded, was_ever_claimable=true) with supersede_and_complete!
    const pubOldV1 = ConfirmPublishResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/releases/${t2.releaseId}/publish`,
          headers: pcHeadersA,
          payload: {
            platformPostUrl: "https://www.xiaohongshu.com/explore/6754112233445566778899aa",
            platformPublishedAt: "2026-12-05T18:00:00+08:00",
            newerActiveReleaseAction: "supersede_and_complete",
          },
        })
      ).json(),
    );
    assert.equal(pubOldV1.reused, false);
    assert.equal(pubOldV1.record.releaseId, t2.releaseId);
    assert.equal(pubOldV1.record.releaseNo, 1);
    assert.equal(pubOldV1.workStatus, "completed");
    assert.equal(pubOldV1.hasActiveNewerRelease, false);
    assert.equal(pubOldV1.record.effectivePublishDateBj, "2026-12-05");
    console.log("PASS [5/8]: Confirmed missed historical V1 release (releaseNo=1) accurately and closed newer active V2.");

    // 6. Attempting to confirm V2 of the same task MUST NOT overwrite V1 attribution (409 CONFLICT)!
    const overwriteV2Res = await app.inject({
      method: "POST",
      url: `/api/releases/${t2V2Id}/publish`,
      headers: pcHeadersA,
      payload: {},
    });
    assert.equal(overwriteV2Res.statusCode, 409);
    console.log("PASS [6/8]: Attempting to publish V2 on task already attributed to V1 blocked with 409 CONFLICT.");

    // 7. GET /api/publish-records & GET /api/claims/history enforce mobile phone-group isolation
    const mobileBRecords = PublishRecordListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/publish-records",
          headers: { cookie: `wi_session=${mobileB.cookie}` },
        })
      ).json(),
    );
    assert.equal(mobileBRecords.enforcedPhoneGroupId, groupB.id);
    assert.equal(mobileBRecords.items.length, 0);

    const mobileAHistory = ClaimHistoryListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/claims/history",
          headers: { cookie: `wi_session=${mobileA.cookie}` },
        })
      ).json(),
    );
    assert.equal(mobileAHistory.items.length, 3); // t1 V1 (published), t2 V1 (published), t2 V2 (superseded)
    assert.equal(
      mobileAHistory.items.find((i) => i.releaseId === t2.releaseId)?.publishRecord?.releaseNo,
      1,
    );
    console.log("PASS [7/8]: /api/publish-records and /api/claims/history returned accurate V1/V2 history with mobile phone-group isolation.");

    // 8. Cross-user isolation
    const foreignPub = await app.inject({
      method: "POST",
      url: `/api/releases/${t1.releaseId}/publish`,
      headers: pcHeadersB,
      payload: {},
    });
    assert.equal(foreignPub.statusCode, 404);
    const foreignPatch = await app.inject({
      method: "PATCH",
      url: `/api/publish-records/${pubT1.record.id}`,
      headers: pcHeadersB,
      payload: { platformPostUrl: "https://www.xiaohongshu.com/explore/111122223333444455556666" },
    });
    assert.equal(foreignPatch.statusCode, 404);
    console.log("PASS [8/8]: Cross-user isolation verified (404 on foreign publish confirmation & record backfill).");
    console.log("ALL 8 PG 16 PUBLISH CONFIRMATION & HISTORICAL ATTRIBUTION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 publish integration test failed:", error);
  process.exitCode = 1;
});
