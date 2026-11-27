interface FailureBucket {
  failures: number;
  windowStartedAt: number;
  lockedUntil: number;
}

export interface LoginRateLimiterOptions {
  maxFailures: number;
  windowMs: number;
  baseLockoutMs?: number;
  now?: () => number;
}

export type RateLimitDecision =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; dimension: "ip" | "username" };

/**
 * Dual-dimension (IP + username) login brute-force limiter with exponential backoff lockout (Spec §2.2).
 */
export class LoginRateLimiter {
  private readonly buckets = new Map<string, FailureBucket>();
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly baseLockoutMs: number;
  private readonly now: () => number;

  constructor(options: LoginRateLimiterOptions) {
    this.maxFailures = options.maxFailures;
    this.windowMs = options.windowMs;
    this.baseLockoutMs = options.baseLockoutMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  private getActiveBucket(key: string, currentMs: number): FailureBucket | null {
    const bucket = this.buckets.get(key);
    if (!bucket) return null;
    if (currentMs - bucket.windowStartedAt >= this.windowMs && currentMs >= bucket.lockedUntil) {
      this.buckets.delete(key);
      return null;
    }
    return bucket;
  }

  private evictIfNeeded(currentMs: number): void {
    if (this.buckets.size < 5_000) return;
    for (const [key, bucket] of this.buckets) {
      if (currentMs - bucket.windowStartedAt >= this.windowMs && currentMs >= bucket.lockedUntil) {
        this.buckets.delete(key);
      }
    }
  }

  check(ip: string, username: string): RateLimitDecision {
    const currentMs = this.now();
    const ipKey = `ip:${ip}`;
    const userKey = `user:${username.trim().toLowerCase()}`;

    const ipBucket = this.getActiveBucket(ipKey, currentMs);
    if (ipBucket && ipBucket.lockedUntil > currentMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((ipBucket.lockedUntil - currentMs) / 1000)),
        dimension: "ip",
      };
    }

    const userBucket = this.getActiveBucket(userKey, currentMs);
    if (userBucket && userBucket.lockedUntil > currentMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((userBucket.lockedUntil - currentMs) / 1000)),
        dimension: "username",
      };
    }

    return { allowed: true };
  }

  private bumpKey(key: string, currentMs: number): void {
    const existing = this.getActiveBucket(key, currentMs);
    if (!existing) {
      const failures = 1;
      const lockedUntil = failures >= this.maxFailures ? currentMs + this.baseLockoutMs : 0;
      this.buckets.set(key, { failures, windowStartedAt: currentMs, lockedUntil });
      return;
    }

    const failures = existing.failures + 1;
    let lockedUntil = existing.lockedUntil;
    if (failures >= this.maxFailures) {
      const exponent = Math.min(failures - this.maxFailures, 8);
      const lockoutDuration = Math.min(this.windowMs, this.baseLockoutMs * 2 ** exponent);
      lockedUntil = Math.max(lockedUntil, currentMs + lockoutDuration);
    }

    this.buckets.set(key, {
      failures,
      windowStartedAt: existing.windowStartedAt,
      lockedUntil,
    });
  }

  recordFailure(ip: string, username: string): void {
    const currentMs = this.now();
    this.evictIfNeeded(currentMs);
    this.bumpKey(`ip:${ip}`, currentMs);
    this.bumpKey(`user:${username.trim().toLowerCase()}`, currentMs);
  }

  recordSuccess(ip: string, username: string): void {
    this.buckets.delete(`user:${username.trim().toLowerCase()}`);
    this.buckets.delete(`ip:${ip}`);
  }
}
