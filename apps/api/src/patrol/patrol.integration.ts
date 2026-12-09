import assert from "node:assert/strict";
import {
  createDb,
  createDbPool,
  patrolAccountResults,
  patrolRuns,
  postMetricSnapshots,
  referencePosts,
  resetDatabaseSchema,
  runMigrations,
  users,
} from "@work-image/db";
import {
  AccountResponseSchema,
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  type PatrolAccountJobPayload,
  PatrolRunListResponseSchema,
  PatrolRunResponseSchema,
  RetryPatrolAccountResponseSchema,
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
    throw new Error("DATABASE_URL is required for patrol API integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);
  const enqueuedJobs: PatrolAccountJobPayload[] = [];

  const app = buildApp({
    logLevel: "silent",
    db,
    enqueuePatrolAccountJob: async (payload) => {
      enqueuedJobs.push(payload);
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
    const [ownerA] = await db
      .insert(users)
      .values([
        { username: "patrol_api_a", passwordHash: pwHash },
        { username: "patrol_api_b", passwordHash: pwHash },
      ])
      .returning();
    assert.ok(ownerA);

    const login = async (username: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username, password: "OperatorPass!2026", deviceName: `PC-${username}` },
      });
      assert.equal(res.statusCode, 200);
      const cookie = extractCookieValue(res.headers["set-cookie"], "wi_session");
      const csrf = AuthSessionResponseSchema.parse(res.json()).csrfToken;
      return {
        cookie,
        headers: {
          origin: "http://localhost:3000",
          cookie: `wi_session=${cookie}`,
          "x-csrf-token": csrf,
        },
        readHeaders: { cookie: `wi_session=${cookie}` },
      };
    };

    // 1. Auth & CSRF enforcement
    const unauth = await app.inject({ method: "GET", url: "/api/patrol/runs" });
    assert.equal(unauth.statusCode, 401);

    const sessA = await login("patrol_api_a");
    const sessB = await login("patrol_api_b");

    const noCsrf = await app.inject({
      method: "POST",
      url: "/api/patrol/runs",
      headers: { origin: "http://localhost:3000", cookie: `wi_session=${sessA.cookie}` },
      payload: { platform: "xhs", mode: "manual_boot" },
    });
    assert.equal(noCsrf.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(noCsrf.json()).code, "CSRF_INVALID");
    console.log("PASS [1/5]: /api/patrol/* enforces 401 session auth and 403 CSRF_INVALID.");

    // 2. Create 2 bound accounts + 1 pending_profile account -> start run enqueues 2 and immediately records 1 pending_profile
    const accBound1 = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "007001",
            nickname: "巡查绑定号1",
            profileUrl: "https://www.xiaohongshu.com/user/profile/007001",
          },
        })
      ).json(),
    ).account;
    const accBound2 = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "007002",
            nickname: "巡查绑定号2",
            profileUrl: "https://www.xiaohongshu.com/user/profile/007002",
          },
        })
      ).json(),
    ).account;
    const accPending = AccountResponseSchema.parse(
      (
        await app.inject({
          method: "POST",
          url: "/api/accounts",
          headers: sessA.headers,
          payload: {
            platform: "xhs",
            platformAccountCode: "007003",
            nickname: "待补主页号3",
          },
        })
      ).json(),
    ).account;

    const startRes = await app.inject({
      method: "POST",
      url: "/api/patrol/runs",
      headers: sessA.headers,
      payload: { platform: "xhs", mode: "manual_boot" },
    });
    assert.equal(startRes.statusCode, 202);
    const started = PatrolRunResponseSchema.parse(startRes.json());
    assert.equal(started.enqueuedAccountCount, 2);
    assert.equal(enqueuedJobs.length, 2);
    assert.equal(started.run.coverage.totalAccounts, 3);
    assert.equal(started.run.coverage.pendingProfileCount, 1);
    assert.equal(started.run.coverage.hasCoverageGap, true);
    assert.equal(started.run.accountResults.length, 1);
    assert.equal(started.run.accountResults[0]?.accountId, accPending.id);
    assert.equal(started.run.accountResults[0]?.status, "pending_profile");
    console.log(
      "PASS [2/5]: POST /api/patrol/runs immediately recorded pending_profile (1/3) & enqueued bound accounts (2/3).",
    );

    // 3. Simulate worker completion (1 valid with ok body + 1 partial with missing body) -> verify coverage & bodyAvailabilityRatio
    const now = new Date("2026-12-08T01:05:00.000Z");
    const [p1] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        accountId: accBound1.id,
        platformPostId: "api_test_p1",
        sourceType: "patrol",
        title: "有正文作品",
        body: "正文内容",
        bodyFetchStatus: "ok",
        publishedDateBj: "2026-12-07",
      })
      .returning();
    const [p2] = await db
      .insert(referencePosts)
      .values({
        ownerUserId: ownerA.id,
        platform: "xhs",
        accountId: accBound2.id,
        platformPostId: "api_test_p2",
        sourceType: "patrol",
        title: "缺正文作品",
        body: null,
        bodyFetchStatus: "missing",
        publishedDateBj: "2026-12-07",
      })
      .returning();
    await db.insert(postMetricSnapshots).values([
      {
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: p1!.id,
        patrolRunId: started.run.id,
        observationAttemptNo: 1,
        observedAt: now,
        observedDateBj: "2026-12-08",
        dayAge: 2,
        likesCount: 20,
        commentsCount: 3,
        isInitialIngest: true,
      },
      {
        ownerUserId: ownerA.id,
        platform: "xhs",
        postId: p2!.id,
        patrolRunId: started.run.id,
        observationAttemptNo: 1,
        observedAt: now,
        observedDateBj: "2026-12-08",
        dayAge: 2,
        likesCount: 10,
        commentsCount: null,
        isInitialIngest: true,
      },
    ]);
    await db.insert(patrolAccountResults).values([
      {
        ownerUserId: ownerA.id,
        platform: "xhs",
        patrolRunId: started.run.id,
        accountId: accBound1.id,
        status: "valid",
        isEmptyVerified: false,
        postsSeen: 1,
        missingFields: [],
        observedAt: now,
      },
      {
        ownerUserId: ownerA.id,
        platform: "xhs",
        patrolRunId: started.run.id,
        accountId: accBound2.id,
        status: "partial",
        isEmptyVerified: false,
        postsSeen: 1,
        missingFields: ["partial_pages"],
        observedAt: now,
      },
    ]);
    await db
      .update(patrolRuns)
      .set({ validCount: 1, partialCount: 1, finishedAt: now })
      .where(eq(patrolRuns.id, started.run.id));

    const detailRes = await app.inject({
      method: "GET",
      url: `/api/patrol/runs/${started.run.id}`,
      headers: sessA.readHeaders,
    });
    assert.equal(detailRes.statusCode, 200);
    const detail = PatrolRunResponseSchema.parse(detailRes.json()).run;
    assert.equal(detail.coverage.validCount, 1);
    assert.equal(detail.coverage.partialCount, 1);
    assert.equal(detail.coverage.pendingProfileCount, 1);
    assert.equal(detail.coverage.bodyAvailableCount, 1);
    assert.equal(detail.coverage.bodyMissingCount, 1);
    assert.equal(detail.coverage.bodyAvailabilityRatio, 0.5);

    const listRes = await app.inject({
      method: "GET",
      url: "/api/patrol/runs?platform=xhs",
      headers: sessA.readHeaders,
    });
    assert.equal(listRes.statusCode, 200);
    assert.equal(PatrolRunListResponseSchema.parse(listRes.json()).items.length, 1);
    console.log(
      "PASS [3/5]: GET /api/patrol/runs & /:runId computed validCoverageRatio & decoupled bodyAvailabilityRatio (0.5).",
    );

    // 4. Single-account retry increments attemptNo -> 2; pending_profile account retry blocked with 409
    const retryPending = await app.inject({
      method: "POST",
      url: `/api/patrol/runs/${started.run.id}/retry-account`,
      headers: sessA.headers,
      payload: { accountId: accPending.id },
    });
    assert.equal(retryPending.statusCode, 409);

    const retryBound = await app.inject({
      method: "POST",
      url: `/api/patrol/runs/${started.run.id}/retry-account`,
      headers: sessA.headers,
      payload: { accountId: accBound2.id },
    });
    assert.equal(retryBound.statusCode, 202);
    const retried = RetryPatrolAccountResponseSchema.parse(retryBound.json());
    assert.equal(retried.attemptNo, 2);
    assert.equal(enqueuedJobs.length, 3);
    assert.equal(enqueuedJobs[2]?.attemptNo, 2);
    console.log(
      "PASS [4/5]: Single-account retry blocked pending_profile (409) & enqueued bound account with attemptNo=2.",
    );

    // 5. Cross-user isolation (404)
    const crossGet = await app.inject({
      method: "GET",
      url: `/api/patrol/runs/${started.run.id}`,
      headers: sessB.readHeaders,
    });
    assert.equal(crossGet.statusCode, 404);

    const crossRetry = await app.inject({
      method: "POST",
      url: `/api/patrol/runs/${started.run.id}/retry-account`,
      headers: sessB.headers,
      payload: { accountId: accBound2.id },
    });
    assert.equal(crossRetry.statusCode, 404);
    console.log("PASS [5/5]: Cross-user isolation enforced on patrol runs & single-account retry (404).");
    console.log("ALL 5 PG 16 PATROL RUNS & COVERAGE API CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 patrol API integration test failed:", error);
  process.exitCode = 1;
});
