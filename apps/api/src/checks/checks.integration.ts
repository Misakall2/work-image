import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  CheckRunListResponseSchema,
  CheckRunResponseSchema,
  CreateRiskWordRuleVersionResponseSchema,
  GenericApiErrorSchema,
  ReferencePostDetailResponseSchema,
  RiskWordRuleVersionsResponseSchema,
  TaskDetailResponseSchema,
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
    throw new Error("DATABASE_URL is required for checks integration test");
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

    const unauth = await app.inject({ method: "GET", url: "/api/risk-word-rules" });
    assert.equal(unauth.statusCode, 401);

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

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/risk-word-rules/versions",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${cookieA}` },
      payload: { items: [] },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: /api/risk-word-rules enforces 401 session auth and 403 CSRF_INVALID.");

    // 2. Personal risk-word lexicon starts empty, then v1 -> v2 active version switch
    const initialRules = RiskWordRuleVersionsResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/risk-word-rules",
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    );
    assert.equal(initialRules.activeVersion, null);
    assert.equal(initialRules.versions.length, 0);

    const ruleV1 = CreateRiskWordRuleVersionResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/risk-word-rules/versions",
          headers: headersA,
          payload: {
            items: [
              { word: "全贵阳最低价", severity: "must_fix", reason: "绝对化价格承诺" },
              { word: "漏水", severity: "context_warn", reason: "结合上下文核对" },
            ],
          },
        })
      ).json(),
    ).version;
    assert.equal(ruleV1.versionNo, 1);
    assert.equal(ruleV1.isActive, true);

    const ruleV2 = CreateRiskWordRuleVersionResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/risk-word-rules/versions",
          headers: headersA,
          payload: {
            items: [
              {
                word: "全贵阳最低价",
                severity: "must_fix",
                reason: "绝对化价格承诺",
                suggestion: "改为按施工项透明报价",
              },
              { word: "漏水", severity: "context_warn", reason: "结合上下文核对" },
            ],
          },
        })
      ).json(),
    ).version;
    assert.equal(ruleV2.versionNo, 2);
    assert.equal(ruleV2.isActive, true);

    const listedRules = RiskWordRuleVersionsResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: "/api/risk-word-rules",
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    );
    assert.equal(listedRules.activeVersion?.id, ruleV2.id);
    assert.equal(listedRules.versions.filter((v) => v.isActive).length, 1);
    console.log("PASS [2/7]: Personal risk-word lexicon starts empty and rotates active version v1 -> v2.");

    // Seed account, reference post, and task
    const acc = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: headersA,
          payload: { platform: "xhs", platformAccountCode: "xhs_chk_1", nickname: "贵阳老王瓦工" },
        })
      ).json(),
    ).account;

    const overlapPhrase = "原始开发商砂浆层起砂必须铲除到红砖";
    const refPost = ReferencePostDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/reference-posts",
          headers: headersA,
          payload: {
            accountId: acc.id,
            title: "卫生间墙面空鼓排查",
            body: `现场敲墙发现${overlapPhrase}，再刷界面剂薄贴。`,
          },
        })
      ).json(),
    ).post;

    const task = TaskDetailResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/tasks",
          headers: headersA,
          payload: {
            accountId: acc.id,
            referencePostId: refPost.id,
            mustKeepItems: ["闭水试验满48小时"],
          },
        })
      ).json(),
    ).task;

    // 3. Draft with 【待填】 and must_fix risk word -> blocked, and overrides on blocked rejected (400)
    await app.inject({
      method: "PUT",
      url: `/api/tasks/${task.id}/draft`,
      headers: headersA,
      payload: {
        expectedRevision: 1,
        title: "老王【待填】报价实录",
        body: "我们全贵阳最低价贴砖，卫生间不会漏水。",
        hashtags: ["贵阳装修"],
      },
    });

    const blockedRun = CheckRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/checks/builtin`,
          headers: headersA,
          payload: {},
        })
      ).json(),
    ).checkRun;
    assert.equal(blockedRun.status, "blocked");
    assert.equal(blockedRun.ruleVersionId, ruleV2.id);
    assert.equal(blockedRun.placeholderHits.length, 1);
    assert.equal(blockedRun.riskHits.length, 2);
    assert.equal(blockedRun.isStale, false);

    const blockedOverride = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${task.id}/checks/${blockedRun.id}/overrides`,
      headers: headersA,
      payload: { overrides: { risk_0: { reason: "试图强行忽略必改词" } } },
    });
    assert.equal(blockedOverride.statusCode, 400);
    assert.equal(GenericApiErrorSchema.parse(blockedOverride.json()).code, "VALIDATION_ERROR");
    console.log("PASS [3/7]: Blocked check detected placeholder & must_fix word, and rejected override with 400.");

    // 4. Fix blockers, include >=12-char overlap with refPost + context_warn word -> warn (NOT blocked), save checkpoint (self history MUST be excluded from dedup!)
    const warnBody = `${overlapPhrase}，另外卫生间防水要做到位防止漏水，施工完成后闭水试验满48小时再贴砖验收合格。`;
    await app.inject({
      method: "PUT",
      url: `/api/tasks/${task.id}/draft`,
      headers: headersA,
      payload: {
        expectedRevision: 2,
        title: "贵阳老房卫生间墙面验收实录",
        body: warnBody,
        hashtags: ["贵阳装修"],
      },
    });
    // Snapshot own task copy version — must NOT inflate dedup ratio to 100%!
    await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/versions`,
      headers: headersA,
      payload: {},
    });

    const warnRun = CheckRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/checks/builtin`,
          headers: headersA,
          payload: {},
        })
      ).json(),
    ).checkRun;
    assert.equal(warnRun.status, "warn");
    assert.equal(warnRun.placeholderHits.length, 0);
    assert.equal(warnRun.dupNumerator, overlapPhrase.length);
    assert.ok((warnRun.dupRatio ?? 0) >= 0.05 && (warnRun.dupRatio ?? 0) < 0.8);
    assert.equal(warnRun.sanitizedResult.dupExceeded, true);
    assert.equal(warnRun.sanitizedResult.mustKeepChecks?.[0]?.found, true);

    // Warn check CAN record reviewer overrides
    const overrideRes = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${task.id}/checks/${warnRun.id}/overrides`,
      headers: headersA,
      payload: {
        overrides: {
          dup_5pct: { reason: "重合片段为行业通用基层施工术语，已人工核对" },
          context_word_leak: { reason: "上下文为提醒验收防水，无夸大承诺" },
        },
      },
    });
    assert.equal(overrideRes.statusCode, 200);
    const overridden = CheckRunResponseSchema.parse(overrideRes.json()).checkRun;
    assert.equal(Object.keys(overridden.reviewerOverrides).length, 2);
    console.log(
      "PASS [4/7]: 5% union dedup excluded own copy versions, returned warn, and persisted reviewer overrides.",
    );

    // 5. Record Lingke manual fallback check bound to current content_hash
    const lingkeRun = CheckRunResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: `/api/tasks/${task.id}/checks/lingke-manual`,
          headers: headersA,
          payload: { status: "passed", note: "已在零客人工复查本版，无高风险违禁词" },
        })
      ).json(),
    ).checkRun;
    assert.equal(lingkeRun.checkType, "lingke_manual");
    assert.equal(lingkeRun.isStale, false);
    assert.equal(lingkeRun.contentHash, warnRun.contentHash);
    console.log("PASS [5/7]: Lingke manual check recorded and bound to current draft content_hash.");

    // 6. Edit a SINGLE punctuation mark in body -> ALL prior checks (builtin & lingke_manual) immediately become isStale=true!
    await app.inject({
      method: "PUT",
      url: `/api/tasks/${task.id}/draft`,
      headers: headersA,
      payload: {
        expectedRevision: 3,
        title: "贵阳老房卫生间墙面验收实录",
        body: `${warnBody}！`,
        hashtags: ["贵阳装修"],
      },
    });

    const listAfterEdit = CheckRunListResponseSchema.parse(
      (
        await app.inject({
          method: "GET",
          url: `/api/tasks/${task.id}/checks`,
          headers: { cookie: `wi_session=${cookieA}` },
        })
      ).json(),
    );
    assert.equal(listAfterEdit.items.length, 3);
    assert.ok(listAfterEdit.items.every((item) => item.isStale === true));
    assert.notEqual(listAfterEdit.currentContentHash, lingkeRun.contentHash);
    console.log(
      "PASS [6/7]: Editing a single punctuation mark invalidated all prior builtin and lingke_manual checks (isStale=true).",
    );

    // 7. Strict cross-user isolation
    const crossList = await app.inject({
      method: "GET",
      url: `/api/tasks/${task.id}/checks`,
      headers: { cookie: `wi_session=${cookieB}` },
    });
    assert.equal(crossList.statusCode, 404);

    const crossRun = await app.inject({
      method: "POST",
      url: `/api/tasks/${task.id}/checks/builtin`,
      headers: headersB,
      payload: {},
    });
    assert.equal(crossRun.statusCode, 404);

    const crossOverride = await app.inject({
      method: "PATCH",
      url: `/api/tasks/${task.id}/checks/${warnRun.id}/overrides`,
      headers: headersB,
      payload: { overrides: { x: { reason: "跨用户非法覆盖" } } },
    });
    assert.equal(crossOverride.statusCode, 404);
    console.log("PASS [7/7]: Cross-user isolation verified (404 on foreign task checks & overrides).");
    console.log("ALL 7 PG 16 COPY CHECKS & RISK-WORD RULES INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 checks integration test failed:", error);
  process.exitCode = 1;
});
