interface IpWindowBucket {
  timestamps: number[];
}

export interface BindCodeRateLimiterOptions {
  maxAttempts: number;
  windowMs: number;
  now?: () => number;
}

export type BindRateLimitDecision =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number };

/**
 * Per-IP sliding-window rate limiter for /api/devices/bind (Spec §2.2: max 5 attempts per 10 minutes).
 */
export class BindCodeRateLimiter {
  private readonly buckets = new Map<string, IpWindowBucket>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: BindCodeRateLimiterOptions) {
    this.maxAttempts = options.maxAttempts;
    this.windowMs = options.windowMs;
    this.now = options.now ?? (() => Date.now());
  }

  consume(ip: string): BindRateLimitDecision {
    const currentMs = this.now();
    const cutoff = currentMs - this.windowMs;

    if (this.buckets.size > 5_000) {
      for (const [key, bucket] of this.buckets) {
        const fresh = bucket.timestamps.filter((ts) => ts > cutoff);
        if (fresh.length === 0) {
          this.buckets.delete(key);
        } else {
          bucket.timestamps = fresh;
        }
      }
    }

    const existing = this.buckets.get(ip);
    const freshTimestamps = existing ? existing.timestamps.filter((ts) => ts > cutoff) : [];

    if (freshTimestamps.length >= this.maxAttempts) {
      const oldestTs = freshTimestamps[0]!;
      const retryAfterMs = Math.max(1_000, oldestTs + this.windowMs - currentMs);
      this.buckets.set(ip, { timestamps: freshTimestamps });
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      };
    }

    freshTimestamps.push(currentMs);
    this.buckets.set(ip, { timestamps: freshTimestamps });
    return {
      allowed: true,
      remaining: Math.max(0, this.maxAttempts - freshTimestamps.length),
    };
  }
}
