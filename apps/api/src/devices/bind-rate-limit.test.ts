import { describe, expect, it } from "vitest";
import { BindCodeRateLimiter } from "./bind-rate-limit.js";

describe("BindCodeRateLimiter (P2A-02 Spec §2.2)", () => {
  it("allows up to 5 attempts per IP within 10 minutes and blocks the 6th with Retry-After", () => {
    let nowMs = 1_700_000_000_000;
    const limiter = new BindCodeRateLimiter({
      maxAttempts: 5,
      windowMs: 10 * 60 * 1000,
      now: () => nowMs,
    });

    for (let i = 0; i < 5; i += 1) {
      const res = limiter.consume("203.0.113.10");
      expect(res.allowed).toBe(true);
      nowMs += 10_000;
    }

    const blocked = limiter.consume("203.0.113.10");
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) {
      expect(blocked.retryAfterSeconds).toBeGreaterThan(500);
    }

    // Distinct IP is unaffected
    expect(limiter.consume("203.0.113.11").allowed).toBe(true);

    // After 10 minutes elapse from the first attempt, window allows again
    nowMs = 1_700_000_000_000 + 10 * 60 * 1000 + 1_000;
    expect(limiter.consume("203.0.113.10").allowed).toBe(true);
  });
});
