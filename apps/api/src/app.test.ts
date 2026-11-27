import { HealthResponseSchema } from "@work-image/shared";
import { describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

describe("apps/api health routes", () => {
  it("returns 200 and propagates safe x-request-id when all dependencies are healthy", async () => {
    const app = buildApp({
      logLevel: "silent",
      healthDeps: {
        checkDatabase: async () => ({ status: "ok", latencyMs: 3 }),
        checkStorage: async () => ({ status: "ok", latencyMs: 7 }),
        checkQueue: async () => ({ status: "ok", latencyMs: 4 }),
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { "x-request-id": "trace-p1a-02" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["x-request-id"]).toBe("trace-p1a-02");

    const payload = HealthResponseSchema.parse(response.json());
    expect(payload.status).toBe("ok");
    expect(payload.requestId).toBe("trace-p1a-02");
    expect(payload.dependencies.database?.status).toBe("ok");

    await app.close();
  });

  it("returns 503 degraded and replaces unsafe x-request-id when a dependency is down", async () => {
    const app = buildApp({
      logLevel: "silent",
      healthDeps: {
        checkDatabase: async () => ({ status: "ok", latencyMs: 2 }),
        checkStorage: async () => ({ status: "down", latencyMs: 12, detail: "ECONNREFUSED" }),
        checkQueue: async () => ({ status: "degraded", latencyMs: 2, detail: "not initialized" }),
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/health",
      headers: { "x-request-id": "invalid header with spaces\r\n" },
    });

    expect(response.statusCode).toBe(503);
    const headerReqId = response.headers["x-request-id"];
    expect(typeof headerReqId).toBe("string");
    expect(headerReqId).not.toContain("invalid header");

    const payload = HealthResponseSchema.parse(response.json());
    expect(payload.status).toBe("degraded");
    expect(payload.dependencies.storage?.status).toBe("down");

    await app.close();
  });

  it("exposes lightweight /health/live liveness endpoint", async () => {
    const app = buildApp({
      logLevel: "silent",
      healthDeps: {
        checkDatabase: async () => ({ status: "down", latencyMs: 0 }),
        checkStorage: async () => ({ status: "down", latencyMs: 0 }),
        checkQueue: async () => ({ status: "down", latencyMs: 0 }),
      },
    });

    const response = await app.inject({ method: "GET", url: "/health/live" });
    expect(response.statusCode).toBe(200);
    expect(response.json().service).toBe("api");

    await app.close();
  });
});
