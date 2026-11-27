import { randomUUID } from "node:crypto";
import { checkDatabaseHealth, type QueryablePool } from "@work-image/db";
import {
  BEIJING_TIMEZONE,
  type DependencyCheck,
  HealthResponseSchema,
  REDACT_PATHS,
  sanitizeErrorMessage,
  todayBeijingDate,
} from "@work-image/shared";
import Fastify, { type FastifyInstance } from "fastify";

const SAFE_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface HealthDependencies {
  checkDatabase: () => Promise<DependencyCheck>;
  checkStorage: () => Promise<DependencyCheck>;
  checkQueue: () => Promise<DependencyCheck>;
}

export interface BuildAppOptions {
  logLevel?: string;
  healthDeps: HealthDependencies;
}

export function createQueueHealthChecker(pool: QueryablePool | null): () => Promise<DependencyCheck> {
  if (!pool) {
    return async () => ({
      status: "unconfigured",
      latencyMs: 0,
      detail: "DATABASE_URL is not configured for pg-boss queue",
    });
  }

  return async () => {
    const startedAt = Date.now();
    try {
      const result = await pool.query(
        "SELECT EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss') AS ready",
      );
      const firstRow = result.rows[0] as { ready?: boolean } | undefined;
      if (firstRow?.ready) {
        return {
          status: "ok",
          latencyMs: Date.now() - startedAt,
          detail: "pg-boss schema initialized",
        };
      }
      return {
        status: "degraded",
        latencyMs: Date.now() - startedAt,
        detail: "pg-boss schema not initialized yet (start apps/worker)",
      };
    } catch (error) {
      return {
        status: "down",
        latencyMs: Date.now() - startedAt,
        detail: sanitizeErrorMessage(error),
      };
    }
  };
}

export function createDatabaseHealthChecker(
  pool: QueryablePool | null,
): () => Promise<DependencyCheck> {
  if (!pool) {
    return async () => ({
      status: "unconfigured",
      latencyMs: 0,
      detail: "DATABASE_URL is not configured",
    });
  }
  return () => checkDatabaseHealth(pool);
}

export function buildApp(options: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger:
      options.logLevel === "silent"
        ? false
        : {
            level: options.logLevel ?? "info",
            redact: {
              paths: [...REDACT_PATHS],
              censor: "[REDACTED]",
            },
          },
    genReqId(req) {
      const incoming = req.headers["x-request-id"];
      if (typeof incoming === "string" && SAFE_REQUEST_ID_RE.test(incoming)) {
        return incoming;
      }
      return randomUUID();
    },
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-request-id", request.id);
    return payload;
  });

  app.get("/health/live", async (request) => {
    return {
      status: "ok" as const,
      service: "api" as const,
      requestId: request.id,
      timezone: BEIJING_TIMEZONE,
      todayBeijingDate: todayBeijingDate(),
    };
  });

  app.get("/health", async (request, reply) => {
    const [database, storage, queue] = await Promise.all([
      options.healthDeps.checkDatabase(),
      options.healthDeps.checkStorage(),
      options.healthDeps.checkQueue(),
    ]);

    const allHealthy = database.status === "ok" && storage.status === "ok" && queue.status === "ok";

    const body = HealthResponseSchema.parse({
      status: allHealthy ? "ok" : "degraded",
      service: "api",
      requestId: request.id,
      timestamp: new Date().toISOString(),
      timezone: BEIJING_TIMEZONE,
      todayBeijingDate: todayBeijingDate(),
      dependencies: {
        database,
        storage,
        queue,
      },
    });

    return reply.code(allHealthy ? 200 : 503).send(body);
  });

  return app;
}
