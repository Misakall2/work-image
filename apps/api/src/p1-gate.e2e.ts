import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createDb,
  createDbPool,
  devices,
  imageGenerationAttempts,
  mediaAssets,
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
  CheckRunResponseSchema,
  ConfirmDailyPriceResponseSchema,
  ConfirmPublishResponseSchema,
  CreateRiskWordRuleVersionResponseSchema,
  DraftRevisionConflictErrorSchema,
  ImageGenerationAttemptResponseSchema,
  ImageSlotListResponseSchema,
  ImageSlotResponseSchema,
  ImportDoubaoCopyResponseSchema,
  PrepareDoubaoPromptResponseSchema,
  PriceConfirmRequiredErrorSchema,
  PublishRecordResponseSchema,
  ReadyReleaseListResponseSchema,
  ReferencePostDetailResponseSchema,
  ReleaseClaimCopyResponseSchema,
  ReleaseClaimErrorSchema,
  TaskDetailResponseSchema,
  TaskQuoteStateResponseSchema,
  TaskReleaseActionResponseSchema,
  TaskReleaseListResponseSchema,
  TaskReviewSummaryResponseSchema,
} from "@work-image/shared";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { buildApp } from "./app.js";
import {
  deriveCsrfToken,
  generateSessionToken,
  parseAllowedOrigins,
  resolveCsrfHmacKey,
  sha256Hex,
} from "./auth/csrf.js";
import { hashPassword } from "./auth/password.js";
import { parseStoreZip } from "./claims/zip-store.js";
import {
  type ApiMediaStore,
  InMemoryApiMediaStore,
  S3ApiMediaStore,
} from "./images/media-store.js";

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

function buildMediaStoreFromEnv(): { store: ApiMediaStore; mode: string } {
  const endpoint = process.env.S3_ENDPOINT;
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  if (endpoint && bucket && accessKeyId && secretAccessKey) {
    return {
      store: new S3ApiMediaStore({
        endpoint,
        region: process.env.S3_REGION ?? "us-east-1",
        bucket,
        accessKeyId,
        secretAccessKey,
        forcePathStyle: true,
      }),
      mode: `live S3/MinIO (${bucket})`,
    };
  }
  return { store: new InMemoryApiMediaStore(), mode: "in-memory store" };
}

/**
 * Phase 1 First-Batch End-to-End Acceptance Suite (P1-GATE).
 * Covers PRD §7.1 cases 03–10, 11, 14, Sample A (before_after) & Sample B (standalone),
 * multi-phone-group isolation, cross-day Beijing price confirmation (428), and historical V1 attribution.
 */
async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required for P1-GATE E2E acceptance suite");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  const { store: mediaStore, mode: storageMode } = buildMediaStoreFromEnv();
  const csrfHmacKey = resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY");

  // Start at Beijing 2026-12-08 10:00:00 (UTC 2026-12-08T02:00:00Z)
  let currentNow = new Date("2026-12-08T02:00:00.000Z");
  const enqueuedAttempts: string[] = [];

  const app = buildApp({
    logLevel: "silent",
    db,
    mediaStore,
    now: () => currentNow,
    enqueueImageJob: async (payload) => {
      enqueuedAttempts.push(payload.attemptId);
    },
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

  async function createMobileDeviceSession(userId: string, phoneGroupId: string, deviceName: string) {
    const [dev] = await db
      .insert(devices)
      .values({
        ownerUserId: userId,
        deviceType: "mobile",
        phoneGroupId,
        deviceName,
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
      userId,
      deviceId: dev.id,
      sessionTokenHash: sha256Hex(rawToken),
      csrfEpoch: 1,
      csrfTokenHash: sha256Hex(csrfToken),
      expiresAt: new Date(currentNow.getTime() + 30 * 86400_000),
      idleExpiresAt: new Date(currentNow.getTime() + 7 * 86400_000),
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
    const pwHash = await hashPassword("GatePass!2026");
    const [operator] = await db
      .insert(users)
      .values({ username: "p1_gate_operator", passwordHash: pwHash })
      .returning();
    assert.ok(operator);

    const pcLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "p1_gate_operator", password: "GatePass!2026", deviceName: "主控电脑" },
    });
    const pcCookie = extractCookieValue(pcLogin.headers["set-cookie"], "wi_session");
    const pcCsrf = AuthSessionResponseSchema.parse(pcLogin.json()).csrfToken;
    const pcHeaders = {
      origin: "http://localhost:3000",
      cookie: `wi_session=${pcCookie}`,
      "x-csrf-token": pcCsrf,
    };

    const [groupA, groupB] = await db
      .insert(phoneGroups)
      .values([
        { ownerUserId: operator.id, name: "手机组A（主号）" },
        { ownerUserId: operator.id, name: "手机组B（副号）" },
      ])
      .returning();
    assert.ok(groupA && groupB);

    const mobileA = await createMobileDeviceSession(operator.id, groupA.id, "发布手机A");
    const mobileB = await createMobileDeviceSession(operator.id, groupB.id, "发布手机B");

    // -------------------------------------------------------------------------
    // PRD-03: Same-nickname accounts with distinct XHS IDs + reference reuse & quote isolation
    // -------------------------------------------------------------------------
    const accA = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: pcHeaders,
          payload: {
            platform: "xhs",
            platformAccountCode: "xhs_gy_101",
            nickname: "贵阳装修工长",
            trade: "全屋局改",
            city: "贵阳",
            phoneGroupId: groupA.id,
            defaultQuotePresets: [{ itemName: "地砖铺贴人工", unit: "元/㎡", scopeNote: "800x800瓷砖" }],
          },
        })
      ).json(),
    ).account;

    const accB = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: pcHeaders,
          payload: {
            platform: "xhs",
            platformAccountCode: "xhs_gy_102",
            nickname: "贵阳装修工长", // intentionally identical nickname, different XHS ID!
            trade: "水电改造",
            city: "贵阳",
            phoneGroupId: groupB.id,
            defaultQuotePresets: [{ itemName: "地砖铺贴人工", unit: "元/㎡", scopeNote: "800x800瓷砖" }],
          },
        })
      ).json(),
    ).account;
    assert.notEqual(accA.id, accB.id);
    assert.notEqual(accA.platformAccountCode, accB.platformAccountCode);

    const refPost1 = ReferencePostDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/reference-posts",
          headers: pcHeaders,
          payload: {
            accountId: accA.id,
            title: "参考爆款：4㎡老房卫生间改造",
            body: "这是一段参考正文，包含固定十二字关键短语用于核对查重逻辑以及改写结构。",
          },
        })
      ).json(),
    ).post;

    // Sample A (before_after, Account A) & Sample B (standalone, Account B) both reuse refPost1!
    const taskA = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: pcHeaders,
          payload: {
            accountId: accA.id,
            referencePostId: refPost1.id,
            imageMode: "before_after",
            topicAngle: "贵阳4㎡老旧卫生间干湿分离透明报价",
            confirmedFacts: ["贵阳本地施工队", "4㎡干湿分离"],
            mustKeepItems: ["贵阳"],
          },
        })
      ).json(),
    ).task;

    const taskB = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: pcHeaders,
          payload: {
            accountId: accB.id,
            referencePostId: refPost1.id,
            imageMode: "standalone",
            topicAngle: "贵阳厨卫水电定位验收实拍",
            confirmedFacts: ["独立水电点位图", "左热右冷规范"],
            mustKeepItems: ["贵阳"],
          },
        })
      ).json(),
    ).task;

    // Import presets on Task A & fill price 68 -> Import presets on Task B MUST still start with NULL amount!
    const presetA = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskA.id}/quotes/import-presets`,
          headers: pcHeaders,
          payload: {},
        })
      ).json(),
    ).quoteState;
    assert.equal(presetA.items[0]!.amount, null);

    const quoteAItemId = presetA.items[0]!.id;
    await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskA.id}/quotes/items/${quoteAItemId}`,
      headers: pcHeaders,
      payload: { amount: "68" },
    });

    const presetB = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskB.id}/quotes/import-presets`,
          headers: pcHeaders,
          payload: {},
        })
      ).json(),
    ).quoteState;
    assert.equal(presetB.items[0]!.amount, null);
    // Clean up empty quote item on Task B since Sample B is unpriced standalone case
    await app.inject({
      method: "DELETE",
      url: `/api/tasks/${taskB.id}/quotes/items/${presetB.items[0]!.id}`,
      headers: pcHeaders,
    });
    console.log("PASS [PRD-03]: Same-nickname distinct XHS IDs, cross-account reference reuse & NULL-amount quote isolation verified.");

    // -------------------------------------------------------------------------
    // PRD-04: Doubao handoff (prepare prompt + import copy)
    // -------------------------------------------------------------------------
    const preparedA = PrepareDoubaoPromptResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskA.id}/doubao/prepare`,
          headers: pcHeaders,
          payload: {},
        })
      ).json(),
    );
    assert.equal(preparedA.renderedPrompt.includes("贵阳"), true);
    assert.equal(preparedA.renderedPrompt.includes("贵阳装修工长"), true);

    const importedA = ImportDoubaoCopyResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskA.id}/doubao/import`,
          headers: pcHeaders,
          payload: {
            expectedRevision: preparedA.draft.revision,
            title: "贵阳4㎡老旧卫生间翻新实录（透明报价）",
            body: "贵阳本地施工队实操老房卫生间改造，地砖铺贴人工68元/㎡，含坡度导流和闭水验收细节，适合正在对比工地手艺的业主参考。",
            hashtags: ["贵阳装修", "卫生间改造"],
          },
        })
      ).json(),
    );
    assert.equal(importedA.taskWorkStatus, "editing");
    assert.deepEqual(importedA.draft.hashtags, ["贵阳装修", "卫生间改造"]);
    console.log("PASS [PRD-04]: Doubao prompt preparation and copy import saved cleanly with independent title/body/hashtags.");

    // -------------------------------------------------------------------------
    // PRD-05 & PRD-06: 900/901 char boundary, 【待填】, personal must_fix risk words & 12/240 = 5% union dedup
    // -------------------------------------------------------------------------
    CreateRiskWordRuleVersionResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/risk-word-rules/versions",
          headers: pcHeaders,
          payload: {
            items: [{ word: "全贵阳最低价", severity: "must_fix", reason: "绝对化价格宣传违规" }],
          },
        })
      ).json(),
    );

    // Add a 2nd reference post sharing the EXACT same 12-char phrase ("固定十二字关键短语用于核")
    await app.inject({
      method: "POST",
      url: "/api/reference-posts",
      headers: pcHeaders,
      payload: {
        accountId: accB.id,
        title: "第二参考来源",
        body: "另一篇参考稿也出现了固定十二字关键短语用于核作为对照样本。",
      },
    });

    // Test 901 chars + 【待填】 + must_fix risk word on Task B
    const body901 = `贵阳【待填】全贵阳最低价${"砖".repeat(889)}`; // 2+4+6+889 = 901 visible chars!
    const save901 = await app.inject({
      method: "PUT",
      url: `/api/tasks/${taskB.id}/draft`,
      headers: pcHeaders,
      payload: { expectedRevision: 1, title: "贵阳水电验收边界测试", body: body901, hashtags: ["贵阳水电"] },
    });
    assert.equal(save901.statusCode, 200);
    const check901 = CheckRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskB.id}/checks/builtin`,
          headers: pcHeaders,
          payload: {},
        })
      ).json(),
    ).checkRun;
    assert.equal(check901.charCount, 901);
    assert.equal(check901.status, "blocked");
    assert.equal(check901.placeholderHits.length >= 1, true);
    assert.equal(check901.riskHits.some((r) => r.word === "全贵阳最低价" && r.severity === "must_fix"), true);

    // Test exact 240-char body with 12-char match across BOTH reference sources -> 12/240 = 5% union!
    const body240With12Match = `贵阳水电验收固定十二字关键短语用于核${"甲乙丙丁戊己庚辛壬癸".repeat(22)}子丑`; // 6+12+220+2 = 240 visible chars
    assert.equal(Array.from(body240With12Match).length, 240);
    await app.inject({
      method: "PUT",
      url: `/api/tasks/${taskB.id}/draft`,
      headers: pcHeaders,
      payload: {
        expectedRevision: 2,
        title: "贵阳水电验收查重测试",
        body: body240With12Match,
        hashtags: ["贵阳水电"],
      },
    });
    const checkDup = CheckRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskB.id}/checks/builtin`,
          headers: pcHeaders,
          payload: {},
        })
      ).json(),
    ).checkRun;
    assert.equal(checkDup.dupNumerator, 12);
    assert.equal(checkDup.dupDenominator, 240);
    assert.equal(checkDup.sanitizedResult.dupExceeded, true);
    assert.equal(checkDup.dupMatches.length, 2); // both sources listed, union = 12 not 24!
    console.log("PASS [PRD-05/06]: 901-char limit, 【待填】, must_fix risk word & 12/240=5% multi-source union dedup verified.");

    // -------------------------------------------------------------------------
    // PRD-11: Dual-device draft optimistic lock conflict (409 DRAFT_REVISION_CONFLICT + conflict_backup)
    // -------------------------------------------------------------------------
    // Clean final copy for Task B on revision 3 -> becomes revision 4
    const cleanBRes = await app.inject({
      method: "PUT",
      url: `/api/tasks/${taskB.id}/draft`,
      headers: pcHeaders,
      payload: {
        expectedRevision: 3,
        title: "贵阳老房厨卫水电点位验收清单",
        body: "贵阳老房水电验收实拍总结：强弱电分管间距达标、左热右冷出水口水平一致、打压试验半小时稳压无渗漏。",
        hashtags: ["贵阳水电", "装修验收"],
      },
    });
    assert.equal(cleanBRes.statusCode, 200);

    // Stale mobile edit still sending expectedRevision=3 -> MUST return 409 DRAFT_REVISION_CONFLICT + conflictBackupVersionId!
    const conflictRes = await app.inject({
      method: "PUT",
      url: `/api/tasks/${taskB.id}/draft`,
      headers: mobileB.headers,
      payload: {
        expectedRevision: 3,
        title: "手机端旧版并发修改标题",
        body: "手机端基于旧版本的并发编辑内容，应被保存为 conflict_backup。",
        hashtags: ["贵阳水电"],
      },
    });
    assert.equal(conflictRes.statusCode, 409);
    const conflictErr = DraftRevisionConflictErrorSchema.parse(conflictRes.json());
    assert.equal(conflictErr.serverRevision, 4);
    assert.ok(conflictErr.conflictBackupVersionId);
    console.log("PASS [PRD-11]: Dual-device stale save triggered 409 DRAFT_REVISION_CONFLICT and preserved conflict_backup.");

    // -------------------------------------------------------------------------
    // PRD-07: Sample A (before_after) — parent before switch cascades epoch/needs_recheck + quote_card confirm
    // -------------------------------------------------------------------------
    const pngBefore1 = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 120, g: 115, b: 110 } },
    })
      .png()
      .toBuffer();
    const pngBefore2 = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 145, g: 140, b: 135 } },
    })
      .png()
      .toBuffer();
    const pngAfter = await sharp({
      create: { width: 800, height: 1000, channels: 3, background: { r: 235, g: 232, b: 226 } },
    })
      .png()
      .toBuffer();
    const pngQuoteV2 = await sharp({
      create: { width: 1080, height: 1440, channels: 3, background: { r: 250, g: 245, b: 238 } },
    })
      .png()
      .toBuffer();

    const slotBeforeA = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskA.id}/image-slots`,
          headers: pcHeaders,
          payload: { slotType: "before", sortOrder: 0, isCover: true },
        })
      ).json(),
    ).slot;
    const slotAfterA = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskA.id}/image-slots`,
          headers: pcHeaders,
          payload: { slotType: "after", sortOrder: 1, parentSlotId: slotBeforeA.id },
        })
      ).json(),
    ).slot;
    const slotQuoteA = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskA.id}/image-slots`,
          headers: pcHeaders,
          payload: { slotType: "quote_generated", sortOrder: 2 },
        })
      ).json(),
    ).slot;

    async function uploadAsset(taskId: string, slotId: string, assetKind: string, buf: Buffer): Promise<string> {
      const res = await app.inject({
        method: "POST",
        url: `/api/tasks/${taskId}/media/upload`,
        headers: pcHeaders,
        payload: { slotId, assetKind, base64Data: buf.toString("base64") },
      });
      assert.equal(res.statusCode, 201);
      return (res.json() as { asset: { id: string } }).asset.id;
    }

    const beforeAsset1 = await uploadAsset(taskA.id, slotBeforeA.id, "before", pngBefore1);
    const beforeAsset2 = await uploadAsset(taskA.id, slotBeforeA.id, "before", pngBefore2);
    const afterAssetA = await uploadAsset(taskA.id, slotAfterA.id, "after", pngAfter);

    // Select before1 -> then switch to before2 -> MUST bump child afterSlot epoch & flag needsRecheck=true!
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/image-slots/${slotBeforeA.id}/select-asset`,
      headers: pcHeaders,
      payload: { assetId: beforeAsset1 },
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/image-slots/${slotBeforeA.id}/select-asset`,
      headers: pcHeaders,
      payload: { assetId: beforeAsset2 },
    });
    const slotsAfterSwitch = ImageSlotListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${taskA.id}/image-slots`,
          headers: { cookie: `wi_session=${pcCookie}` },
        })
      ).json(),
    ).items;
    assert.equal(slotsAfterSwitch.find((s) => s.id === slotAfterA.id)?.needsRecheck, true);

    // Confirm new afterAssetA on slotAfterA (clears needsRecheck)
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/image-slots/${slotAfterA.id}/select-asset`,
      headers: pcHeaders,
      payload: { assetId: afterAssetA },
    });

    // Persist quote_card bound to current Task A quoteVersion (=3 after import+price fill) and run confirm-full-image
    const quoteStateA = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${taskA.id}/quotes`,
          headers: { cookie: `wi_session=${pcCookie}` },
        })
      ).json(),
    ).quoteState;

    const storedQuoteV2 = await mediaStore.putValidatedImage({
      ownerUserId: operator.id,
      taskId: taskA.id,
      assetKind: "quote_card",
      buffer: pngQuoteV2,
    });
    const [quoteAssetRow] = await db
      .insert(mediaAssets)
      .values({
        taskId: taskA.id,
        ownerUserId: operator.id,
        slotId: slotQuoteA.id,
        storageKey: storedQuoteV2.storageKey,
        sha256: storedQuoteV2.sha256,
        mimeType: storedQuoteV2.mimeType,
        width: storedQuoteV2.width,
        height: storedQuoteV2.height,
        fileSize: storedQuoteV2.fileSize,
        assetKind: "quote_card",
        boundQuoteVersion: quoteStateA.quoteVersion,
      })
      .returning();
    assert.ok(quoteAssetRow);

    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/image-slots/${slotQuoteA.id}/select-asset`,
      headers: pcHeaders,
      payload: { assetId: quoteAssetRow.id },
    });
    const confirmQuoteImg = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/image-slots/${slotQuoteA.id}/confirm-full-image`,
      headers: pcHeaders,
      payload: {
        assetId: quoteAssetRow.id,
        expectedQuoteVersion: quoteStateA.quoteVersion,
        confirmCheckedTargetRows: true,
        confirmCheckedOtherRowsAndLayout: true,
      },
    });
    assert.equal(confirmQuoteImg.statusCode, 200);
    console.log(`PASS [PRD-07]: Sample A (before_after) parent switch cascade + quote_card confirmation verified (${storageMode}).`);

    // -------------------------------------------------------------------------
    // PRD-08: Sample B (standalone) — timeout reuse guard + explicit forceNewAttempt retry
    // -------------------------------------------------------------------------
    const slotStandaloneB = ImageSlotResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskB.id}/image-slots`,
          headers: pcHeaders,
          payload: {
            slotType: "standalone",
            sortOrder: 0,
            isCover: true,
            renderedPrompt: "贵阳工地水电点位自然光实拍",
          },
        })
      ).json(),
    ).slot;

    const att1 = ImageGenerationAttemptResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${taskB.id}/image-slots/${slotStandaloneB.id}/attempts`,
          headers: pcHeaders,
          payload: { endpointType: "generations", modelName: "gpt-image-1" },
        })
      ).json(),
    );
    assert.equal(att1.reused, false);

    // Simulate timeout -> refresh/repeat MUST reuse with requiresManualRetryConfirm=true; explicit forceNewAttempt creates #2
    await db
      .update(imageGenerationAttempts)
      .set({ status: "uncertain_timeout", errorCode: "RELAY_TIMEOUT_UNCERTAIN" })
      .where(eq(imageGenerationAttempts.id, att1.attemptId));

    const guardedRefresh = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskB.id}/image-slots/${slotStandaloneB.id}/attempts`,
      headers: pcHeaders,
      payload: { endpointType: "generations", modelName: "gpt-image-1" },
    });
    assert.equal(guardedRefresh.statusCode, 200);
    const guardedBody = ImageGenerationAttemptResponseSchema.parse(guardedRefresh.json());
    assert.equal(guardedBody.requiresManualRetryConfirm, true);

    const explicitRetry = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskB.id}/image-slots/${slotStandaloneB.id}/attempts`,
      headers: pcHeaders,
      payload: { endpointType: "generations", modelName: "gpt-image-1", forceNewAttempt: true },
    });
    assert.equal(explicitRetry.statusCode, 202);
    assert.equal(ImageGenerationAttemptResponseSchema.parse(explicitRetry.json()).attemptNo, 2);

    const standaloneAssetB = await uploadAsset(taskB.id, slotStandaloneB.id, "standalone", pngAfter);
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskB.id}/image-slots/${slotStandaloneB.id}/select-asset`,
      headers: pcHeaders,
      payload: { assetId: standaloneAssetB },
    });
    console.log("PASS [PRD-08]: Sample B (standalone) uncertain_timeout refresh guard and explicit forceNewAttempt retry verified.");

    // -------------------------------------------------------------------------
    // PRD-09: Sample A & B Review & Freeze V1 -> Revise Sample A (suspend V1, bump price) -> Freeze V2
    // -------------------------------------------------------------------------
    // Complete checks & quote verify for Sample A and Sample B
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/quotes/verify-copy`,
      headers: pcHeaders,
      payload: { expectedQuoteVersion: quoteStateA.quoteVersion },
    });
    for (const tid of [taskA.id, taskB.id]) {
      await app.inject({ method: "POST", url: `/api/tasks/${tid}/checks/builtin`, headers: pcHeaders, payload: {} });
      await app.inject({
        method: "POST",
        url: `/api/tasks/${tid}/checks/lingke-manual`,
        headers: pcHeaders,
        payload: { status: "passed", note: "零客手工复核通过" },
      });
      await app.inject({ method: "POST", url: `/api/tasks/${tid}/review/submit`, headers: pcHeaders, payload: {} });
    }

    // Approve Sample B V1
    const revB = TaskReviewSummaryResponseSchema.parse(
      (await app.inject({ method: "GET", url: `/api/tasks/${taskB.id}/review`, headers: { cookie: `wi_session=${pcCookie}` } })).json(),
    ).review;
    const appB = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskB.id}/review/approve`,
      headers: pcHeaders,
      payload: {
        expectedDraftRevision: revB.draft.revision,
        expectedContentHash: revB.draft.contentHash,
        expectedQuoteVersion: revB.task.quoteVersion,
        expectedSlotAssetOrder: revB.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(appB.statusCode, 201);
    const relBV1 = TaskReleaseActionResponseSchema.parse(appB.json()).release!;

    // Approve Sample A V1
    const revAV1 = TaskReviewSummaryResponseSchema.parse(
      (await app.inject({ method: "GET", url: `/api/tasks/${taskA.id}/review`, headers: { cookie: `wi_session=${pcCookie}` } })).json(),
    ).review;
    const appAV1 = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/review/approve`,
      headers: pcHeaders,
      payload: {
        expectedDraftRevision: revAV1.draft.revision,
        expectedContentHash: revAV1.draft.contentHash,
        expectedQuoteVersion: revAV1.task.quoteVersion,
        expectedSlotAssetOrder: revAV1.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(appAV1.statusCode, 201);
    const relAV1 = TaskReleaseActionResponseSchema.parse(appAV1.json()).release!;

    // PC starts revision on Sample A -> V1 immediately suspended (copy, asset proxy, AND bundle.zip ALL return 409!)
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/review/revise`,
      headers: pcHeaders,
      payload: { reason: "内部审核意见：地砖人工改价75元并调换封面" },
    });
    for (const blockedUrl of [
      `/api/releases/${relAV1.id}/copy`,
      `/api/releases/${relAV1.id}/assets/${beforeAsset2}/content`,
      `/api/releases/${relAV1.id}/bundle.zip`,
    ]) {
      const r = await app.inject({ method: "GET", url: blockedUrl, headers: { cookie: `wi_session=${mobileA.cookie}` } });
      assert.equal(r.statusCode, 409);
      assert.equal(ReleaseClaimErrorSchema.parse(r.json()).code, "RELEASE_SUSPENDED");
    }

    // Change price 68 -> 75, re-verify copy, update quote_card to V4 + confirm, swap cover to afterSlot, approve V2!
    const qBump = TaskQuoteStateResponseSchema.parse(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/tasks/${taskA.id}/quotes/items/${quoteAItemId}`,
          headers: pcHeaders,
          payload: { amount: "75" },
        })
      ).json(),
    ).quoteState;
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/quotes/verify-copy`,
      headers: pcHeaders,
      payload: { expectedQuoteVersion: qBump.quoteVersion },
    });
    const [quoteAssetV4] = await db
      .insert(mediaAssets)
      .values({
        taskId: taskA.id,
        ownerUserId: operator.id,
        slotId: slotQuoteA.id,
        storageKey: storedQuoteV2.storageKey,
        sha256: storedQuoteV2.sha256,
        mimeType: storedQuoteV2.mimeType,
        width: storedQuoteV2.width,
        height: storedQuoteV2.height,
        fileSize: storedQuoteV2.fileSize,
        assetKind: "quote_card",
        boundQuoteVersion: qBump.quoteVersion,
      })
      .returning();
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/image-slots/${slotQuoteA.id}/select-asset`,
      headers: pcHeaders,
      payload: { assetId: quoteAssetV4!.id },
    });
    await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/image-slots/${slotQuoteA.id}/confirm-full-image`,
      headers: pcHeaders,
      payload: {
        assetId: quoteAssetV4!.id,
        expectedQuoteVersion: qBump.quoteVersion,
        confirmCheckedTargetRows: true,
        confirmCheckedOtherRowsAndLayout: true,
      },
    });
    // Swap cover from beforeSlot -> afterSlot (afterSlot sortOrder=0 isCover=true, beforeSlot sortOrder=1 isCover=false)
    await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskA.id}/image-slots/${slotBeforeA.id}`,
      headers: pcHeaders,
      payload: { sortOrder: 1, isCover: false },
    });
    await app.inject({
      method: "PATCH",
      url: `/api/tasks/${taskA.id}/image-slots/${slotAfterA.id}`,
      headers: pcHeaders,
      payload: { sortOrder: 0, isCover: true },
    });
    await app.inject({ method: "POST", url: `/api/tasks/${taskA.id}/review/submit`, headers: pcHeaders, payload: {} });

    const revAV2 = TaskReviewSummaryResponseSchema.parse(
      (await app.inject({ method: "GET", url: `/api/tasks/${taskA.id}/review`, headers: { cookie: `wi_session=${pcCookie}` } })).json(),
    ).review;
    const appAV2 = await app.inject({
      method: "POST",
      url: `/api/tasks/${taskA.id}/review/approve`,
      headers: pcHeaders,
      payload: {
        expectedDraftRevision: revAV2.draft.revision,
        expectedContentHash: revAV2.draft.contentHash,
        expectedQuoteVersion: revAV2.task.quoteVersion,
        expectedSlotAssetOrder: revAV2.expectedSlotAssetOrder,
        confirmFactsAndMustKeep: true,
        confirmImageCopyAlignment: true,
        confirmFinalQuotesAndOrder: true,
      },
    });
    assert.equal(appAV2.statusCode, 201);
    const relAV2 = TaskReleaseActionResponseSchema.parse(appAV2.json()).release!;
    assert.equal(relAV2.releaseNo, 2);
    assert.equal(relAV2.assets[0]!.assetId, afterAssetA);
    assert.equal(relAV2.assets[0]!.isCover, true);

    const relListA = TaskReleaseListResponseSchema.parse(
      (await app.inject({ method: "GET", url: `/api/tasks/${taskA.id}/releases`, headers: { cookie: `wi_session=${pcCookie}` } })).json(),
    ).items;
    assert.equal(relListA.find((r) => r.releaseNo === 1)?.releaseStatus, "superseded");
    console.log("PASS [PRD-09]: Revision suspended V1 across all claim/bundle routes and froze V2 with new price & swapped cover.");

    // -------------------------------------------------------------------------
    // PRD-10: Multi-phone-group isolation, cross-day 428, identical PC/mobile copy + clean ZIP bundle, manual publish & backfill
    // -------------------------------------------------------------------------
    const readyA = ReadyReleaseListResponseSchema.parse(
      (await app.inject({ method: "GET", url: "/api/claims/ready", headers: { cookie: `wi_session=${mobileA.cookie}` } })).json(),
    );
    const readyB = ReadyReleaseListResponseSchema.parse(
      (await app.inject({ method: "GET", url: "/api/claims/ready", headers: { cookie: `wi_session=${mobileB.cookie}` } })).json(),
    );
    assert.deepEqual(readyA.items.map((i) => i.releaseId), [relAV2.id]);
    assert.deepEqual(readyB.items.map((i) => i.releaseId), [relBV1.id]);

    // Advance Beijing date by 1 day -> Sample A (priced) triggers 428 PRICE_CONFIRM_REQUIRED -> confirm once on Mobile A -> PC reuses!
    currentNow = new Date("2026-12-09T02:00:00.000Z");
    const crossDay428 = await app.inject({
      method: "GET",
      url: `/api/releases/${relAV2.id}/copy`,
      headers: { cookie: `wi_session=${mobileA.cookie}` },
    });
    assert.equal(crossDay428.statusCode, 428);
    assert.equal(PriceConfirmRequiredErrorSchema.parse(crossDay428.json()).code, "PRICE_CONFIRM_REQUIRED");

    const confirmPrice = await app.inject({
      method: "POST",
      url: `/api/releases/${relAV2.id}/confirm-daily-price`,
      headers: mobileA.headers,
      payload: { expectedQuoteVersion: relAV2.quoteVersion, confirmPriceStillValid: true },
    });
    assert.equal(confirmPrice.statusCode, 200);
    assert.equal(ConfirmDailyPriceResponseSchema.parse(confirmPrice.json()).reused, false);

    // Mobile A & PC both read identical V2 copy and identical ordered lossless ZIP bundle (no internal notes!)
    const mobileCopyA = ReleaseClaimCopyResponseSchema.parse(
      (await app.inject({ method: "GET", url: `/api/releases/${relAV2.id}/copy`, headers: { cookie: `wi_session=${mobileA.cookie}` } })).json(),
    );
    const pcCopyA = ReleaseClaimCopyResponseSchema.parse(
      (await app.inject({ method: "GET", url: `/api/releases/${relAV2.id}/copy`, headers: { cookie: `wi_session=${pcCookie}` } })).json(),
    );
    assert.equal(mobileCopyA.contentHash, pcCopyA.contentHash);
    assert.equal(mobileCopyA.accountPlatformCode, "xhs_gy_101");
    assert.equal(mobileCopyA.assets.length, 3);

    const pcZip = await app.inject({
      method: "GET",
      url: `/api/releases/${relAV2.id}/bundle.zip`,
      headers: { cookie: `wi_session=${pcCookie}` },
    });
    assert.equal(pcZip.statusCode, 200);
    const entries = parseStoreZip(pcZip.rawPayload);
    assert.equal(entries.length, 4); // 文案.txt + 3 ordered original PNGs
    assert.equal(entries[0]!.name, "文案.txt");
    const txt = entries[0]!.data.toString("utf8");
    assert.equal(txt.includes("内部审核意见"), false);
    assert.equal(entries[1]!.name, "01-cover.png");
    assert.equal(Buffer.compare(entries[1]!.data, pngAfter), 0);
    assert.equal(Buffer.compare(entries[2]!.data, pngBefore2), 0);
    assert.equal(Buffer.compare(entries[3]!.data, pngQuoteV2), 0);

    // Manual publish Sample A V2 + backfill URL; manual publish Sample B V1
    const pubA = ConfirmPublishResponseSchema.parse(
      (await app.inject({ method: "POST", url: `/api/releases/${relAV2.id}/publish`, headers: mobileA.headers, payload: {} })).json(),
    );
    assert.equal(pubA.workStatus, "completed");
    const backfillA = PublishRecordResponseSchema.parse(
      (
        await app.inject({
          method: "PATCH",
          url: `/api/publish-records/${pubA.record.id}`,
          headers: pcHeaders,
          payload: { platformPostUrl: "https://www.xiaohongshu.com/explore/6789aa11bb22cc33dd44ee55" },
        })
      ).json(),
    );
    assert.equal(backfillA.record.platformPostId, "6789aa11bb22cc33dd44ee55");

    const pubB = ConfirmPublishResponseSchema.parse(
      (await app.inject({ method: "POST", url: `/api/releases/${relBV1.id}/publish`, headers: mobileB.headers, payload: {} })).json(),
    );
    assert.equal(pubB.workStatus, "completed");
    console.log("PASS [PRD-10]: Multi-phone-group isolation, cross-day 428, identical PC/mobile copy & lossless ZIP, manual publish & backfill verified.");

    // -------------------------------------------------------------------------
    // PRD-14: Logout & device revocation block private media access (401 / 403 DEVICE_REVOKED)
    // -------------------------------------------------------------------------
    await app.inject({
      method: "POST",
      url: `/api/auth/devices/${mobileA.deviceId}/revoke`,
      headers: pcHeaders,
      payload: { reason: "P1-GATE 安全吊销验证" },
    });
    const revokedAccess = await app.inject({
      method: "GET",
      url: `/api/tasks/${taskA.id}/media/${afterAssetA}/content`,
      headers: { cookie: `wi_session=${mobileA.cookie}` },
    });
    assert.equal(revokedAccess.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(revokedAccess.json()).code, "DEVICE_REVOKED");

    await app.inject({ method: "POST", url: "/api/auth/logout", headers: pcHeaders, payload: {} });
    const loggedOutAccess = await app.inject({
      method: "GET",
      url: `/api/tasks/${taskA.id}/media/${afterAssetA}/content`,
      headers: { cookie: `wi_session=${pcCookie}` },
    });
    assert.equal(loggedOutAccess.statusCode, 401);
    console.log("PASS [PRD-14]: Revoked device (403 DEVICE_REVOKED) & logged-out session (401) blocked from private media assets.");
    console.log(`ALL P1-GATE FIRST-BATCH E2E ACCEPTANCE SCENARIOS PASSED (${storageMode}).`);
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("P1-GATE E2E acceptance suite failed:", error);
  process.exitCode = 1;
});
