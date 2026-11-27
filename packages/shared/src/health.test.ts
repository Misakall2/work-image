import { describe, expect, it } from "vitest";
import { HealthResponseSchema } from "./health.js";
import { sanitizeErrorMessage } from "./logger.js";
import { BEIJING_TIMEZONE } from "./time.js";

describe("health schema and error sanitization", () => {
  it("validates a well-formed health payload", () => {
    const parsed = HealthResponseSchema.parse({
      status: "ok",
      service: "api",
      requestId: "req-123",
      timestamp: "2026-11-27T10:00:00.000Z",
      timezone: BEIJING_TIMEZONE,
      todayBeijingDate: "2026-11-27",
      dependencies: {
        database: { status: "ok", latencyMs: 5 },
        storage: { status: "ok", latencyMs: 9 },
        queue: { status: "ok", latencyMs: 6 },
      },
    });
    expect(parsed.status).toBe("ok");
  });

  it("redacts database passwords and bearer tokens in error messages", () => {
    const err = new Error(
      "connect failed for postgresql://postgres:supersecret@localhost:5432/work_image with Bearer abc.def.ghi",
    );
    const sanitized = sanitizeErrorMessage(err);
    expect(sanitized).not.toContain("supersecret");
    expect(sanitized).not.toContain("abc.def.ghi");
    expect(sanitized).toContain("[REDACTED]");
  });
});
