import { describe, expect, it } from "vitest";
import {
  deriveCsrfToken,
  isRequestOriginAllowed,
  parseAllowedOrigins,
  resolveCsrfHmacKey,
  sha256Hex,
  verifyCsrfTokenHash,
} from "./csrf.js";
import { hashPassword, verifyPassword } from "./password.js";
import { LoginRateLimiter } from "./rate-limit.js";

describe("auth primitives (Argon2id, Synchronizer CSRF, Origin, dual rate limiter)", () => {
  it("hashes and verifies passwords with Argon2id", async () => {
    const hashed = await hashPassword("StrongPass!2026");
    expect(hashed.startsWith("$argon2id$")).toBe(true);
    expect(await verifyPassword(hashed, "StrongPass!2026")).toBe(true);
    expect(await verifyPassword(hashed, "WrongPass!2026")).toBe(false);
    expect(await verifyPassword("not-a-valid-hash", "StrongPass!2026")).toBe(false);
  });

  it("derives deterministic multi-tab Synchronizer CSRF tokens and verifies via timingSafeEqual", () => {
    const key = resolveCsrfHmacKey("CHANGE_ME_BASE64_32_BYTE_CSRF_HMAC_KEY");
    const token1 = deriveCsrfToken(key, "session-uuid-1", 1);
    const token2 = deriveCsrfToken(key, "session-uuid-1", 1);
    const tokenEpoch2 = deriveCsrfToken(key, "session-uuid-1", 2);

    expect(token1).toBe(token2);
    expect(token1).not.toBe(tokenEpoch2);

    const storedHash = sha256Hex(token1);
    expect(storedHash).toHaveLength(64);
    expect(verifyCsrfTokenHash(token1, storedHash)).toBe(true);
    expect(verifyCsrfTokenHash(tokenEpoch2, storedHash)).toBe(false);
    expect(verifyCsrfTokenHash("", storedHash)).toBe(false);
  });

  it("enforces strict Origin/Referer allowlist", () => {
    const allowed = parseAllowedOrigins("http://localhost:3000,https://desk.example.com");

    expect(isRequestOriginAllowed("http://localhost:3000", undefined, allowed)).toBe(true);
    expect(isRequestOriginAllowed(undefined, "https://desk.example.com/login", allowed)).toBe(true);
    expect(isRequestOriginAllowed("https://evil.example.com", undefined, allowed)).toBe(false);
    expect(isRequestOriginAllowed(undefined, "https://evil.example.com/x", allowed)).toBe(false);
    expect(isRequestOriginAllowed(undefined, undefined, allowed)).toBe(false);
  });

  it("applies dual-dimension IP + username exponential backoff lockout", () => {
    let nowMs = 1_700_000_000_000;
    const limiter = new LoginRateLimiter({
      maxFailures: 5,
      windowMs: 15 * 60 * 1000,
      baseLockoutMs: 60_000,
      now: () => nowMs,
    });

    for (let i = 0; i < 4; i++) {
      expect(limiter.check("10.0.0.1", "operator").allowed).toBe(true);
      limiter.recordFailure("10.0.0.1", "operator");
    }
    expect(limiter.check("10.0.0.1", "operator").allowed).toBe(true);

    // 5th failure locks both IP and username for 60s
    limiter.recordFailure("10.0.0.1", "operator");
    const blockedSameIp = limiter.check("10.0.0.1", "other_user");
    expect(blockedSameIp.allowed).toBe(false);
    if (!blockedSameIp.allowed) {
      expect(blockedSameIp.dimension).toBe("ip");
      expect(blockedSameIp.retryAfterSeconds).toBe(60);
    }

    const blockedDiffIp = limiter.check("10.0.0.2", "operator");
    expect(blockedDiffIp.allowed).toBe(false);
    if (!blockedDiffIp.allowed) {
      expect(blockedDiffIp.dimension).toBe("username");
      expect(blockedDiffIp.retryAfterSeconds).toBe(60);
    }

    // Advance 61s -> unlocked; another failure triggers 120s exponential backoff
    nowMs += 61_000;
    expect(limiter.check("10.0.0.1", "operator").allowed).toBe(true);
    limiter.recordFailure("10.0.0.1", "operator");
    const blocked2 = limiter.check("10.0.0.1", "operator");
    expect(blocked2.allowed).toBe(false);
    if (!blocked2.allowed) {
      expect(blocked2.retryAfterSeconds).toBe(120);
    }
  });
});
