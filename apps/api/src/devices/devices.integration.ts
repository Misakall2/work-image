import assert from "node:assert/strict";
import {
  createDb,
  createDbPool,
  deviceBindTokens,
  resetDatabaseSchema,
  runMigrations,
  users,
} from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  BindDeviceResponseSchema,
  CreateDeviceBindTokenResponseSchema,
  DeletePhoneGroupResponseSchema,
  DeviceAuditLogListResponseSchema,
  DeviceListResponseSchema,
  GenericApiErrorSchema,
  PhoneGroupListResponseSchema,
  PhoneGroupResponseSchema,
  ReadyReleaseListResponseSchema,
  RevokeDeviceResponseSchema,
  TaskDetailResponseSchema,
  TaskReleaseActionResponseSchema,
  TaskReviewSummaryResponseSchema,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey, sha256Hex } from "../auth/csrf.js";
import { hashPassword } from "../auth/password.js";
import { InMemoryApiMediaStore } from "../images/media-store.js";
import { BindCodeRateLimiter } from "./bind-rate-limit.js";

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

async function createSamplePng(): Promise<Buffer> {
  return sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: 30, g: 120, b: 190 } },
  })
    .png()
    .toBuffer();
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for devices integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 8);
  const db = createDb(pool);

  let fakeNow = new Date("2026-12-08T02:00:00.000Z"); // 10:00 Beijing time
  const mediaStore = new InMemoryApiMediaStore();

  const app = buildApp({
    logLevel: "silent",
    db,
    mediaStore,
    now: () => fakeNow,
    bindCodeRateLimiter: new BindCodeRateLimiter({
      maxAttempts: 5,
      windowMs: 10 * 60 * 1000,
      now: () => fakeNow.getTime(),
    }),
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
      { username: "ops_owner", passwordHash: pwHash },
      { username: "ops_other", passwordHash: pwHash },
    ]);

    const loginPc = async (username: string, deviceName: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const parsed = AuthSessionResponseSchema.parse(res.json());
      return {
        cookie,
        csrf: parsed.csrfToken,
        deviceId: parsed.device.id,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": parsed.csrfToken,
        },
        readHeaders: {
          cookie: `wi_session=${cookie}`,
        },
      };
    };

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/phone-groups" });
    assert.equal(unauth.statusCode, 401);

    const pcA = await loginPc("ops_owner", "Desktop-Main");
    const pcB = await loginPc("ops_other", "Desktop-Other");

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/phone-groups",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${pcA.cookie}` },
      payload: { name: "A组-主发手机" },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/10]: /api/phone-groups enforces 401 auth & 403 CSRF_INVALID.");

    // 2. Create accounts & two phone groups, test duplicate name 409, assign accounts & delete temp group
    const accA = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: pcA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "001001",
            nickname: "贵阳工长A组号",
            isMyPostingAccount: true,
          },
        })
      ).json(),
    ).account;

    const accB = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: pcA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "002002",
            nickname: "贵阳工长B组号",
            isMyPostingAccount: true,
          },
        })
      ).json(),
    ).account;

    const groupA = PhoneGroupResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/phone-groups",
          headers: pcA.headers,
          payload: {
            name: "A组-发帖手机1",
            note: "主力瓷砖号",
            accountIds: [accA.id],
          },
        })
      ).json(),
    ).phoneGroup;
    assert.equal(groupA.accountCount, 1);
    assert.equal(groupA.accounts[0]?.id, accA.id);

    const dupGroup = await app.inject({
      method: "POST",
      url: "/api/phone-groups",
      headers: pcA.headers,
      payload: { name: "A组-发帖手机1" },
    });
    assert.equal(dupGroup.statusCode, 409);

    const groupB = PhoneGroupResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/phone-groups",
          headers: pcA.headers,
          payload: {
            name: "B组-发帖手机2",
            note: "副发水电号",
          },
        })
      ).json(),
    ).phoneGroup;

    // Assign accB via PATCH
    const patchedGroupB = PhoneGroupResponseSchema.parse(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/phone-groups/${groupB.id}`,
          headers: pcA.headers,
          payload: { accountIds: [accB.id] },
        })
      ).json(),
    ).phoneGroup;
    assert.equal(patchedGroupB.accountCount, 1);

    // Create and delete an unreferenced temp group
    const tempGroup = PhoneGroupResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/phone-groups",
          headers: pcA.headers,
          payload: { name: "临时测试组" },
        })
      ).json(),
    ).phoneGroup;
    const delRes = await app.inject({
      method: "DELETE",
      url: `/api/phone-groups/${tempGroup.id}`,
      headers: pcA.headers,
    });
    assert.equal(delRes.statusCode, 200);
    assert.equal(DeletePhoneGroupResponseSchema.parse(delRes.json()).deletedId, tempGroup.id);
    console.log(
      "PASS [2/10]: Phone groups CRUD, 409 duplicate name, account assignment & safe delete verified.",
    );

    // 3. Issue 10-min single-use bind token (>=128-bit entropy, hash-only DB storage)
    const tokenARes = await app.inject({
      method: "POST",
      url: `/api/phone-groups/${groupA.id}/bind-tokens`,
      headers: pcA.headers,
    });
    assert.equal(tokenARes.statusCode, 201);
    const tokenA = CreateDeviceBindTokenResponseSchema.parse(tokenARes.json());
    assert.equal(tokenA.ttlSeconds, 600);
    assert.ok(tokenA.bindCode.length >= 24);
    assert.ok(tokenA.bindUrlPath.includes(encodeURIComponent(tokenA.bindCode)));

    const dbTokenRow = (
      await db
        .select()
        .from(deviceBindTokens)
        .where(eq(deviceBindTokens.id, tokenA.bindTokenId))
        .limit(1)
    )[0];
    assert.ok(dbTokenRow);
    assert.equal(dbTokenRow.tokenHash, sha256Hex(tokenA.bindCode));
    assert.notEqual(dbTokenRow.tokenHash, tokenA.bindCode);
    console.log(
      "PASS [3/10]: 10-min >=128-bit bind token issued with hash-only DB storage.",
    );

    // 4. Bind Mobile A1 (via username/password + bindCode) & Mobile B1
    const bindA1Res = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      remoteAddress: "10.0.1.1",
      headers: { origin: "http://localhost:3000" },
      payload: {
        bindCode: tokenA.bindCode,
        deviceName: "iPhone-A1",
        username: "ops_owner",
        password: "OperatorPass!2026",
      },
    });
    assert.equal(bindA1Res.statusCode, 200);
    const mobileA1Cookie = extractCookieValue(bindA1Res.headers["set-cookie"], "wi_session");
    const mobileA1 = BindDeviceResponseSchema.parse(bindA1Res.json());
    assert.equal(mobileA1.device.deviceType, "mobile");
    assert.equal(mobileA1.device.phoneGroupId, groupA.id);
    assert.equal(mobileA1.bindAction, "bind");
    assert.equal(mobileA1.previousPhoneGroupId, null);

    const tokenB = CreateDeviceBindTokenResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/phone-groups/${groupB.id}/bind-tokens`,
          headers: pcA.headers,
        })
      ).json(),
    );
    const bindB1Res = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      remoteAddress: "10.0.1.2",
      headers: { origin: "http://localhost:3000" },
      payload: {
        bindCode: tokenB.bindCode,
        deviceName: "Android-B1",
        username: "ops_owner",
        password: "OperatorPass!2026",
      },
    });
    assert.equal(bindB1Res.statusCode, 200);
    const mobileB1Cookie = extractCookieValue(bindB1Res.headers["set-cookie"], "wi_session");
    const mobileB1 = BindDeviceResponseSchema.parse(bindB1Res.json());
    assert.equal(mobileB1.device.phoneGroupId, groupB.id);
    console.log("PASS [4/10]: Mobile A1 & B1 bound to distinct groups with rotated sessions.");

    // 5. Concurrent replay attack on a single bind token (SELECT ... FOR UPDATE atomic consumption)
    const tokenRace = CreateDeviceBindTokenResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/phone-groups/${groupA.id}/bind-tokens`,
          headers: pcA.headers,
        })
      ).json(),
    );
    const [race1, race2] = await Promise.all([
      app.inject({
        method: "POST",
        url: "/api/devices/bind",
        remoteAddress: "10.0.1.3",
        headers: { origin: "http://localhost:3000" },
        payload: {
          bindCode: tokenRace.bindCode,
          deviceName: "Race-Phone-1",
          username: "ops_owner",
          password: "OperatorPass!2026",
        },
      }),
      app.inject({
        method: "POST",
        url: "/api/devices/bind",
        remoteAddress: "10.0.1.4",
        headers: { origin: "http://localhost:3000" },
        payload: {
          bindCode: tokenRace.bindCode,
          deviceName: "Race-Phone-2",
          username: "ops_owner",
          password: "OperatorPass!2026",
        },
      }),
    ]);
    const raceStatuses = [race1.statusCode, race2.statusCode].sort();
    assert.deepEqual(raceStatuses, [200, 409]);
    console.log(
      "PASS [5/10]: Concurrent bind-token replay locked via SELECT ... FOR UPDATE (strictly 1x 200, 1x 409).",
    );

    // 6. Expired bind token (>10 min) & cross-user bind token rejected
    const tokenExpired = CreateDeviceBindTokenResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/phone-groups/${groupA.id}/bind-tokens`,
          headers: pcA.headers,
        })
      ).json(),
    );

    // Cross-user attempt BEFORE expiry
    const crossBindRes = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      remoteAddress: "10.0.1.5",
      headers: { origin: "http://localhost:3000" },
      payload: {
        bindCode: tokenExpired.bindCode,
        deviceName: "Attacker-Phone",
        username: "ops_other",
        password: "OperatorPass!2026",
      },
    });
    assert.equal(crossBindRes.statusCode, 403);

    // Advance clock 11 minutes -> expired!
    fakeNow = new Date(fakeNow.getTime() + 11 * 60 * 1000);
    const expiredBindRes = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      remoteAddress: "10.0.1.6",
      headers: { origin: "http://localhost:3000" },
      payload: {
        bindCode: tokenExpired.bindCode,
        deviceName: "Late-Phone",
        username: "ops_owner",
        password: "OperatorPass!2026",
      },
    });
    assert.equal(expiredBindRes.statusCode, 400);
    console.log("PASS [6/10]: Cross-user (403) and expired >10m (400) bind tokens rejected.");

    // 7. Create frozen Releases for Group A and Group B -> verify two-phone isolation & mobile cannot mutate groups
    const pngBase64 = (await createSamplePng()).toString("base64");
    const createReadyRelease = async (accountId: string, bodyText: string) => {
      const task = TaskDetailResponseSchema.parse(
        (
          await app.inject({
            method: "POST",
            url: "/api/tasks",
            headers: pcA.headers,
            payload: {
              accountId,
              imageMode: "standalone",
              topicAngle: bodyText.slice(0, 20),
              confirmedFacts: ["贵阳施工"],
              mustKeepItems: ["贵阳"],
            },
          })
        ).json(),
      ).task;
      await app.inject({
        method: "PUT",
        url: `/api/tasks/${task.id}/draft`,
        headers: pcA.headers,
        payload: {
          expectedRevision: task.draft.revision,
          title: bodyText.slice(0, 18),
          body: bodyText,
          hashtags: ["贵阳装修"],
        },
      });
      await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/checks/builtin`,
        headers: pcA.headers,
        payload: {},
      });
      await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/checks/lingke-manual`,
        headers: pcA.headers,
        payload: { status: "passed", note: "OK" },
      });
      const slotRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/image-slots`,
        headers: pcA.headers,
        payload: {
          slotType: "standalone",
          sortOrder: 0,
          isCover: true,
          renderedPrompt: "贵阳装修实景照片",
        },
      });
      assert.equal(slotRes.statusCode, 201);
      const slot = (slotRes.json() as { slot: { id: string } }).slot;

      const uploadRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/media/upload`,
        headers: pcA.headers,
        payload: {
          slotId: slot.id,
          assetKind: "standalone",
          base64Data: pngBase64,
        },
      });
      assert.equal(uploadRes.statusCode, 201);
      const assetId = (uploadRes.json() as { asset: { id: string } }).asset.id;

      const selectRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/image-slots/${slot.id}/select-asset`,
        headers: pcA.headers,
        payload: { assetId },
      });
      assert.equal(selectRes.statusCode, 200);

      const submitRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/review/submit`,
        headers: pcA.headers,
        payload: {},
      });
      assert.equal(submitRes.statusCode, 200);

      const rev = TaskReviewSummaryResponseSchema.parse(
        (
          await app.inject({
            method: "GET",
            url: `/api/tasks/${task.id}/review`,
            headers: pcA.readHeaders,
          })
        ).json(),
      ).review;
      const appRes = await app.inject({
        method: "POST",
        url: `/api/tasks/${task.id}/review/approve`,
        headers: pcA.headers,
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
      const approved = TaskReleaseActionResponseSchema.parse(appRes.json()).release;
      assert.ok(approved);
      return approved;
    };

    const releaseA = await createReadyRelease(
      accA.id,
      "贵阳卫生间地砖坡度与闭水验收流程拆解，工期透明无增项适合老房翻新。",
    );
    const releaseB = await createReadyRelease(
      accB.id,
      "贵阳厨房水电点位定位规范与左热右冷布管工艺分享，方便业主现场查验。",
    );

    // Phone A1 spoofs ?phoneGroupId=groupB -> server MUST ignore spoofed param and return ONLY releaseA!
    const readyA1 = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/claims/ready?phoneGroupId=${groupB.id}`,
          headers: { cookie: `wi_session=${mobileA1Cookie}` },
        })
      ).json(),
    );
    assert.equal(readyA1.items.length, 1);
    assert.equal(readyA1.items[0]?.releaseId, releaseA.id);

    const readyB1 = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/claims/ready",
          headers: { cookie: `wi_session=${mobileB1Cookie}` },
        })
      ).json(),
    );
    assert.equal(readyB1.items.length, 1);
    assert.equal(readyB1.items[0]?.releaseId, releaseB.id);

    // Mobile device attempting to mutate phone groups or issue bind tokens -> 403 FORBIDDEN!
    const mobileMutateGroup = await app.inject({
      method: "POST",
      url: "/api/phone-groups",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobileA1Cookie}`,
        "x-csrf-token": mobileA1.csrfToken,
      },
      payload: { name: "手机越权建组" },
    });
    assert.equal(mobileMutateGroup.statusCode, 403);

    const mobileIssueToken = await app.inject({
      method: "POST",
      url: `/api/phone-groups/${groupB.id}/bind-tokens`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobileA1Cookie}`,
        "x-csrf-token": mobileA1.csrfToken,
      },
    });
    assert.equal(mobileIssueToken.statusCode, 403);
    console.log(
      "PASS [7/10]: Two-phone ready-list isolation (ignoring spoofed phoneGroupId) & mobile-mutation 403 guard verified.",
    );

    // 8. Rebind Mobile A1 from Group A -> Group B using a fresh bind token while authenticated
    const tokenRebind = CreateDeviceBindTokenResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/phone-groups/${groupB.id}/bind-tokens`,
          headers: pcA.headers,
        })
      ).json(),
    );
    const rebindRes = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      remoteAddress: "10.0.1.7",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${mobileA1Cookie}`,
      },
      payload: {
        bindCode: tokenRebind.bindCode,
        deviceName: "iPhone-A1-Rebound",
        rebindCurrentDevice: true,
      },
    });
    assert.equal(rebindRes.statusCode, 200);
    const mobileA1ReboundCookie = extractCookieValue(rebindRes.headers["set-cookie"], "wi_session");
    const mobileA1Rebound = BindDeviceResponseSchema.parse(rebindRes.json());
    assert.equal(mobileA1Rebound.bindAction, "rebind");
    assert.equal(mobileA1Rebound.device.id, mobileA1.device.id);
    assert.equal(mobileA1Rebound.previousPhoneGroupId, groupA.id);
    assert.equal(mobileA1Rebound.device.phoneGroupId, groupB.id);

    // Old Mobile A1 session cookie must be revoked (401)
    const oldSessionCheck = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `wi_session=${mobileA1Cookie}` },
    });
    assert.equal(oldSessionCheck.statusCode, 401);

    // Rebound Mobile A1 now sees ONLY Group B's release!
    const readyA1AfterRebind = ReadyReleaseListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/claims/ready",
          headers: { cookie: `wi_session=${mobileA1ReboundCookie}` },
        })
      ).json(),
    );
    assert.equal(readyA1AfterRebind.items.length, 1);
    assert.equal(readyA1AfterRebind.items[0]?.releaseId, releaseB.id);
    console.log(
      "PASS [8/10]: Rebinding Mobile A1 (Group A -> Group B) rotated session, invalidated old cookie & switched ready list.",
    );

    // 9. Desktop revokes Mobile A1 -> immediate 403 DEVICE_REVOKED + full bind/rebind/revoke audit trail
    const revokeRes = await app.inject({
      method: "POST",
      url: `/api/devices/${mobileA1.device.id}/revoke`,
      headers: pcA.headers,
      payload: { reason: "手机遗失立即吊销" },
    });
    assert.equal(revokeRes.statusCode, 200);
    const revokedInfo = RevokeDeviceResponseSchema.parse(revokeRes.json());
    assert.equal(revokedInfo.revokedSessionsCount, 1);

    const revokedAccess = await app.inject({
      method: "GET",
      url: "/api/claims/ready",
      headers: { cookie: `wi_session=${mobileA1ReboundCookie}` },
    });
    assert.equal(revokedAccess.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(revokedAccess.json()).code, "DEVICE_REVOKED");

    const devicesList = DeviceListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/devices",
          headers: pcA.readHeaders,
        })
      ).json(),
    ).items;
    const revokedDev = devicesList.find((d) => d.id === mobileA1.device.id);
    assert.ok(revokedDev?.revokedAt);
    assert.equal(revokedDev?.activeSessionCount, 0);

    const auditLogs = DeviceAuditLogListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/devices/audit-logs?deviceId=${mobileA1.device.id}`,
          headers: pcA.readHeaders,
        })
      ).json(),
    ).items;
    const actions = auditLogs.map((l) => l.action);
    assert.deepEqual(actions.sort(), ["bind", "rebind", "revoke"]);
    const rebindLog = auditLogs.find((l) => l.action === "rebind");
    assert.equal(rebindLog?.oldPhoneGroupId, groupA.id);
    assert.equal(rebindLog?.newPhoneGroupId, groupB.id);

    const groupsAfter = PhoneGroupListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/phone-groups",
          headers: pcA.readHeaders,
        })
      ).json(),
    ).items;
    const groupBStats = groupsAfter.find((g) => g.id === groupB.id);
    assert.equal(groupBStats?.activeDeviceCount, 1); // Mobile B1 still active
    assert.equal(groupBStats?.revokedDeviceCount, 1); // Mobile A1 revoked
    console.log(
      "PASS [9/10]: Desktop revocation blocked Mobile A1 with 403 DEVICE_REVOKED & recorded bind/rebind/revoke audit logs.",
    );

    // 10. IP rate limit (5 attempts / 10 min -> 6th returns 429 RATE_LIMITED) + cross-user isolation
    for (let i = 0; i < 5; i += 1) {
      const badTry = await app.inject({
        method: "POST",
        url: "/api/devices/bind",
        remoteAddress: "198.51.100.77",
        headers: { origin: "http://localhost:3000" },
        payload: {
          bindCode: `invalid-token-guess-${i}-000000`,
          username: "ops_owner",
          password: "OperatorPass!2026",
        },
      });
      assert.equal(badTry.statusCode, 400);
    }
    const sixthTry = await app.inject({
      method: "POST",
      url: "/api/devices/bind",
      remoteAddress: "198.51.100.77",
      headers: { origin: "http://localhost:3000" },
      payload: {
        bindCode: "invalid-token-guess-6-000000",
        username: "ops_owner",
        password: "OperatorPass!2026",
      },
    });
    assert.equal(sixthTry.statusCode, 429);
    assert.equal(GenericApiErrorSchema.parse(sixthTry.json()).code, "RATE_LIMITED");
    assert.ok(sixthTry.headers["retry-after"]);

    const crossIssueToken = await app.inject({
      method: "POST",
      url: `/api/phone-groups/${groupA.id}/bind-tokens`,
      headers: pcB.headers,
    });
    assert.equal(crossIssueToken.statusCode, 404);

    const crossRevoke = await app.inject({
      method: "POST",
      url: `/api/devices/${mobileB1.device.id}/revoke`,
      headers: pcB.headers,
      payload: { reason: "cross-user attack" },
    });
    assert.equal(crossRevoke.statusCode, 404);
    console.log(
      "PASS [10/10]: /api/devices/bind IP 5/10min 429 rate limit & cross-user 404 isolation verified.",
    );
    console.log("ALL 10 PG 16 PHONE GROUPS, BIND TOKENS & DEVICE AUDIT INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 devices integration test failed:", error);
  process.exitCode = 1;
});
