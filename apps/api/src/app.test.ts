import {
  GenericApiErrorSchema,
  HealthResponseSchema,
  PriceConfirmRequiredErrorSchema,
  ReleaseClaimErrorSchema,
} from "@work-image/shared";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildApp } from "./app.js";
import { createPriceConfirmRequiredError, createReleaseClaimError } from "./errors.js";
import { FROZEN_OPENAPI_SCHEMA_NAMES } from "./openapi.js";

const SAMPLE_UUID_1 = "11111111-1111-4111-8111-111111111111";
const SAMPLE_UUID_2 = "22222222-2222-4222-8222-222222222222";

function createTestApp() {
  return buildApp({
    logLevel: "silent",
    healthDeps: {
      checkDatabase: async () => ({ status: "ok", latencyMs: 3 }),
      checkStorage: async () => ({ status: "ok", latencyMs: 7 }),
      checkQueue: async () => ({ status: "ok", latencyMs: 4 }),
    },
  });
}

describe("apps/api health routes", () => {
  it("returns 200 and propagates safe x-request-id when all dependencies are healthy", async () => {
    const app = createTestApp();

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

describe("apps/api OpenAPI 3.1 and unified contract error handling", () => {
  it("generates OpenAPI 3.1 document with all frozen high-risk contract schemas", async () => {
    const app = createTestApp();

    const response = await app.inject({ method: "GET", url: "/openapi.json" });
    expect(response.statusCode).toBe(200);

    const spec = response.json() as {
      openapi: string;
      paths: Record<string, unknown>;
      components: { schemas: Record<string, { type: string; properties?: Record<string, unknown> }> };
    };

    expect(spec.openapi).toBe("3.1.0");
    expect(spec.paths["/health"]).toBeDefined();
    expect(spec.paths["/health/live"]).toBeDefined();
    expect(spec.paths["/openapi.json"]).toBeUndefined();

    for (const schemaName of FROZEN_OPENAPI_SCHEMA_NAMES) {
      const schema = spec.components.schemas[schemaName];
      expect(schema, `Missing OpenAPI schema ${schemaName}`).toBeDefined();
      expect(schema?.type).toBe("object");
      expect(schema?.properties).toBeDefined();
    }

    await app.close();
  });

  it("returns structured 409/428 domain errors, 400 validation errors, 404 not found, and sanitized 500 errors", async () => {
    const app = createTestApp();
    const typed = app.withTypeProvider<ZodTypeProvider>();

    typed.post(
      "/__test/validate",
      {
        schema: {
          hide: true,
          body: z.object({ count: z.number().int().positive() }),
        },
      },
      async () => ({ ok: true }),
    );

    app.get("/__test/release-suspended", { schema: { hide: true } }, async () => {
      throw createReleaseClaimError({
        code: "RELEASE_SUSPENDED",
        message: "Release suspended during revision",
        taskId: SAMPLE_UUID_1,
        requestedReleaseId: SAMPLE_UUID_2,
        activeReleaseId: null,
        taskWorkStatus: "editing",
        canArchiveOldRelease: true,
      });
    });

    app.get("/__test/price-confirm", { schema: { hide: true } }, async () => {
      throw createPriceConfirmRequiredError({
        code: "PRICE_CONFIRM_REQUIRED",
        message: "Price confirmation required on new day",
        releaseId: SAMPLE_UUID_1,
        approvedDateBj: "2026-11-26",
        todayDateBj: "2026-11-27",
        quoteVersion: 2,
        quoteSnapshot: {
          quoteVersion: 2,
          currency: "CNY",
          items: [{ itemName: "美缝", amountText: "18", unit: "元/米" }],
        },
      });
    });

    app.get("/__test/boom", { schema: { hide: true } }, async () => {
      throw new Error("boom: postgresql://postgres:verysecret@localhost:5432/work_image");
    });

    const badReq = await app.inject({
      method: "POST",
      url: "/__test/validate",
      headers: { "x-request-id": "req-val-1" },
      payload: { count: -1 },
    });
    expect(badReq.statusCode).toBe(400);
    const badReqBody = GenericApiErrorSchema.parse(badReq.json());
    expect(badReqBody.code).toBe("VALIDATION_ERROR");
    expect(badReqBody.requestId).toBe("req-val-1");
    expect(badReqBody.details?.length).toBeGreaterThan(0);

    const suspendedRes = await app.inject({
      method: "GET",
      url: "/__test/release-suspended",
      headers: { "x-request-id": "req-409-1" },
    });
    expect(suspendedRes.statusCode).toBe(409);
    const suspendedBody = ReleaseClaimErrorSchema.parse(suspendedRes.json());
    expect(suspendedBody.requestId).toBe("req-409-1");

    const priceRes = await app.inject({
      method: "GET",
      url: "/__test/price-confirm",
      headers: { "x-request-id": "req-428-1" },
    });
    expect(priceRes.statusCode).toBe(428);
    const priceBody = PriceConfirmRequiredErrorSchema.parse(priceRes.json());
    expect(priceBody.requestId).toBe("req-428-1");

    const notFoundRes = await app.inject({
      method: "GET",
      url: "/__test/missing",
      headers: { "x-request-id": "req-404-1" },
    });
    expect(notFoundRes.statusCode).toBe(404);
    expect(GenericApiErrorSchema.parse(notFoundRes.json()).code).toBe("NOT_FOUND");

    const boomRes = await app.inject({
      method: "GET",
      url: "/__test/boom",
      headers: { "x-request-id": "req-500-1" },
    });
    expect(boomRes.statusCode).toBe(500);
    const boomBody = GenericApiErrorSchema.parse(boomRes.json());
    expect(boomBody.code).toBe("INTERNAL_ERROR");
    expect(boomBody.message).not.toContain("verysecret");
    expect(boomBody.message).toContain("[REDACTED]");

    await app.close();
  });
});
