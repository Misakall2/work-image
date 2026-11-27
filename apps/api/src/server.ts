import { createDbPool } from "@work-image/db";
import { sanitizeErrorMessage } from "@work-image/shared";
import { buildApp, createDatabaseHealthChecker, createQueueHealthChecker } from "./app.js";
import { loadApiEnv } from "./env.js";
import { createS3HealthChecker } from "./s3.js";

async function start(): Promise<void> {
  const env = loadApiEnv();
  const pool = env.DATABASE_URL ? createDbPool(env.DATABASE_URL, env.PG_POOL_MAX) : null;

  const app = buildApp({
    logLevel: env.LOG_LEVEL,
    healthDeps: {
      checkDatabase: createDatabaseHealthChecker(pool),
      checkStorage: createS3HealthChecker(env),
      checkQueue: createQueueHealthChecker(pool),
    },
  });

  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "Shutting down API server");
    try {
      await app.close();
      if (pool) {
        await pool.end();
      }
      process.exit(0);
    } catch (error) {
      app.log.error({ err: sanitizeErrorMessage(error) }, "Error during API shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await app.listen({ host: env.API_HOST, port: env.API_PORT });
  } catch (error) {
    app.log.error({ err: sanitizeErrorMessage(error) }, "Failed to start API server");
    if (pool) {
      await pool.end();
    }
    process.exit(1);
  }
}

void start();
