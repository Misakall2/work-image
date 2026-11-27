import { BEIJING_TIMEZONE } from "@work-image/shared";
import { describe, expect, it } from "vitest";
import { fetchApiHealth } from "./health.js";

describe("apps/web API health probe helper", () => {
  it("parses valid API health payloads", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: "ok",
          service: "api",
          requestId: "req-web-1",
          timestamp: "2026-11-27T10:00:00.000Z",
          timezone: BEIJING_TIMEZONE,
          todayBeijingDate: "2026-11-27",
          dependencies: {
            database: { status: "ok", latencyMs: 4 },
            storage: { status: "ok", latencyMs: 6 },
            queue: { status: "ok", latencyMs: 5 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const result = await fetchApiHealth("http://localhost:4000/", mockFetch);
    expect(result.reachable).toBe(true);
    if (result.reachable) {
      expect(result.httpStatus).toBe(200);
      expect(result.data.status).toBe("ok");
    }
  });

  it("handles unreachable API gracefully without throwing", async () => {
    const mockFetch: typeof fetch = async () => {
      throw new Error("fetch failed: ECONNREFUSED");
    };

    const result = await fetchApiHealth("http://localhost:4000", mockFetch);
    expect(result.reachable).toBe(false);
    if (!result.reachable) {
      expect(result.detail).toContain("ECONNREFUSED");
    }
  });
});
