import assert from "node:assert/strict";
import { createDb, createDbPool, resetDatabaseSchema, runMigrations, users } from "@work-image/db";
import {
  AuthSecurityErrorSchema,
  AuthSessionResponseSchema,
  GenericApiErrorSchema,
  LogoutResponseSchema,
  RevokeDeviceResponseSchema,
} from "@work-image/shared";
import { buildApp } from "../app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "./csrf.js";
import { hashPassword } from "./password.js";
import { LoginRateLimiter } from "./rate-limit.js";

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
    throw new Error("DATABASE_URL is required for auth integration test");
  }

  await resetDatabaseSchema(databaseUrl);
  await runMigrations(databaseUrl);

  const pool = createDbPool(databaseUrl, 4);
  const db = createDb(pool);

  let currentNow = new Date("2026-11-27T10:00:00.000Z");
  const limiter = new LoginRateLimiter({
    maxFailures: 5,
    windowMs: 15 * 60 * 1000,
    baseLockoutMs: 60_000,
    now: () => currentNow.getTime(),
  });

  const app = buildApp({
    logLevel: "silent",
    db,
    now: () => currentNow,
    loginRateLimiter: limiter,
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
    const initialHash = await hashPassword("OperatorPass!2026");
    await db.insert(users).values({
      username: "operator_main",
      passwordHash: initialHash,
    });

    // 1. Login without valid Origin must fail 403 CSRF_INVALID
    const badOriginLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "https://evil.example.invalid" },
      payload: { username: "operator_main", password: "OperatorPass!2026" },
    });
    assert.equal(badOriginLogin.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(badOriginLogin.json()).code, "CSRF_INVALID");
    console.log("PASS [1/7]: Login with disallowed Origin rejected with 403 CSRF_INVALID.");

    // 2. Successful login returns HttpOnly SameSite=Lax cookie + csrfToken, storing only hashes in PG
    const loginRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000", "user-agent": "Vitest-PC" },
      payload: {
        username: "operator_main",
        password: "OperatorPass!2026",
        deviceName: "MacBook Pro",
      },
    });
    assert.equal(loginRes.statusCode, 200);
    const setCookie = String(loginRes.headers["set-cookie"]);
    assert.ok(setCookie.includes("HttpOnly"), "Session cookie must be HttpOnly");
    assert.ok(setCookie.includes("SameSite=Lax"), "Session cookie must be SameSite=Lax");
    assert.ok(setCookie.includes("Path=/"), "Session cookie must have Path=/");

    const sessionCookie = extractCookieValue(loginRes.headers["set-cookie"], "wi_session");
    const loginBody = AuthSessionResponseSchema.parse(loginRes.json());
    assert.equal(loginBody.user.username, "operator_main");
    assert.equal(loginBody.device.deviceType, "pc");

    // Verify DB does not contain raw session token or raw CSRF token
    const dbSessionRows = await pool.query(
      "SELECT id, session_token_hash, csrf_epoch, csrf_token_hash, idle_expires_at FROM user_sessions",
    );
    assert.equal(dbSessionRows.rows.length, 1);
    const stored = dbSessionRows.rows[0] as {
      id: string;
      session_token_hash: string;
      csrf_epoch: number;
      csrf_token_hash: string;
      idle_expires_at: Date;
    };
    assert.notEqual(stored.session_token_hash, sessionCookie);
    assert.notEqual(stored.csrf_token_hash, loginBody.csrfToken);
    console.log(
      "PASS [2/7]: Argon2id login issued HttpOnly SameSite=Lax cookie + csrfToken with hash-only DB storage.",
    );

    // 3. GET /api/auth/me across multiple tabs returns same csrfToken & slides idle expiry without changing csrf_epoch/hash
    currentNow = new Date("2026-11-28T10:00:00.000Z"); // +1 day
    const meRes1 = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `wi_session=${sessionCookie}` },
    });
    assert.equal(meRes1.statusCode, 200);
    const meBody1 = AuthSessionResponseSchema.parse(meRes1.json());
    assert.equal(meBody1.csrfToken, loginBody.csrfToken);

    const dbSessionAfterSlide = (
      await pool.query("SELECT csrf_epoch, csrf_token_hash, idle_expires_at FROM user_sessions WHERE id = $1", [
        stored.id,
      ])
    ).rows[0] as { csrf_epoch: number; csrf_token_hash: string; idle_expires_at: Date };
    assert.equal(dbSessionAfterSlide.csrf_epoch, stored.csrf_epoch);
    assert.equal(dbSessionAfterSlide.csrf_token_hash, stored.csrf_token_hash);
    assert.ok(dbSessionAfterSlide.idle_expires_at > stored.idle_expires_at);
    console.log(
      "PASS [3/7]: GET /api/auth/me preserved multi-tab CSRF token and slid idle expiry without altering csrf_epoch.",
    );

    // 4. Mutating request with missing/invalid X-CSRF-Token returns 403 CSRF_INVALID
    const badCsrfLogout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${sessionCookie}`,
        "x-csrf-token": "tampered-token",
      },
    });
    assert.equal(badCsrfLogout.statusCode, 403);
    assert.equal(AuthSecurityErrorSchema.parse(badCsrfLogout.json()).code, "CSRF_INVALID");
    console.log("PASS [4/7]: Mutating request with invalid X-CSRF-Token rejected with 403 CSRF_INVALID.");

    // 5. Password change rotates session & CSRF token and invalidates old session cookie
    const changePwRes = await app.inject({
      method: "POST",
      url: "/api/auth/change-password",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${sessionCookie}`,
        "x-csrf-token": loginBody.csrfToken,
      },
      payload: {
        currentPassword: "OperatorPass!2026",
        newPassword: "RotatedPass!2026",
      },
    });
    assert.equal(changePwRes.statusCode, 200);
    const rotatedCookie = extractCookieValue(changePwRes.headers["set-cookie"], "wi_session");
    const rotatedBody = AuthSessionResponseSchema.parse(changePwRes.json());
    assert.notEqual(rotatedCookie, sessionCookie);
    assert.notEqual(rotatedBody.csrfToken, loginBody.csrfToken);

    const staleSessionMe = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `wi_session=${sessionCookie}` },
    });
    assert.equal(staleSessionMe.statusCode, 401);
    console.log("PASS [5/7]: Password change rotated session & CSRF tokens and revoked previous session.");

    // 6. Revoking a second device cascades session revocation and returns 403 DEVICE_REVOKED
    const secondLogin = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: {
        username: "operator_main",
        password: "RotatedPass!2026",
        deviceName: "Office PC 2",
      },
    });
    assert.equal(secondLogin.statusCode, 200);
    const secondCookie = extractCookieValue(secondLogin.headers["set-cookie"], "wi_session");
    const secondBody = AuthSessionResponseSchema.parse(secondLogin.json());

    const revokeRes = await app.inject({
      method: "POST",
      url: `/api/auth/devices/${secondBody.device.id}/revoke`,
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${rotatedCookie}`,
        "x-csrf-token": rotatedBody.csrfToken,
      },
      payload: { reason: "Lost device" },
    });
    assert.equal(revokeRes.statusCode, 200);
    const revokeBody = RevokeDeviceResponseSchema.parse(revokeRes.json());
    assert.equal(revokeBody.revokedSessionsCount, 1);

    const revokedDeviceMe = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { cookie: `wi_session=${secondCookie}` },
    });
    assert.equal(revokedDeviceMe.statusCode, 403);
    const revokedErr = AuthSecurityErrorSchema.parse(revokedDeviceMe.json());
    assert.equal(revokedErr.code, "DEVICE_REVOKED");
    assert.equal(revokedErr.requiresRelogin, true);

    // Logout primary session cleanly
    const logoutRes = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: {
        origin: "http://localhost:3000",
        cookie: `wi_session=${rotatedCookie}`,
        "x-csrf-token": rotatedBody.csrfToken,
      },
    });
    assert.equal(logoutRes.statusCode, 200);
    assert.equal(LogoutResponseSchema.parse(logoutRes.json()).loggedOut, true);
    console.log("PASS [6/7]: Device revocation cascaded session invalidation (403 DEVICE_REVOKED) & logout verified.");

    // 7. Brute-force login rate limiter blocks after 5 failed attempts with 429 RATE_LIMITED
    for (let i = 0; i < 5; i++) {
      const failRes = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: "http://localhost:3000" },
        payload: { username: "operator_main", password: "WrongPassword!" },
      });
      assert.equal(failRes.statusCode, 401);
    }

    const blockedRes = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: "http://localhost:3000" },
      payload: { username: "operator_main", password: "RotatedPass!2026" },
    });
    assert.equal(blockedRes.statusCode, 429);
    assert.equal(GenericApiErrorSchema.parse(blockedRes.json()).code, "RATE_LIMITED");
    assert.ok(Number(blockedRes.headers["retry-after"]) >= 60);
    console.log("PASS [7/7]: Login brute-force limiter enforced 429 RATE_LIMITED with Retry-After.");
    console.log("ALL 7 PG 16 AUTH & SECURITY INTEGRATION CHECKS PASSED.");
  } finally {
    await app.close();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error("PG 16 auth integration test failed:", error);
  process.exitCode = 1;
});
