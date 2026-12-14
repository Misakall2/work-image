import { createDb, createDbPool } from "@work-image/db";
import { sanitizeErrorMessage } from "@work-image/shared";
import { buildApp, createDatabaseHealthChecker, createQueueHealthChecker } from "./app.js";
import { parseAllowedOrigins, resolveCsrfHmacKey } from "./auth/csrf.js";
import { LoginRateLimiter } from "./auth/rate-limit.js";
import { loadApiEnv } from "./env.js";
import { S3ApiMediaStore } from "./images/media-store.js";
import { createS3HealthChecker } from "./s3.js";

async function start(): Promise<void> {
  const env = loadApiEnv();
  const pool = env.DATABASE_URL ? createDbPool(env.DATABASE_URL, env.PG_POOL_MAX) : null;
  const db = pool ? createDb(pool) : null;
  const mediaStore =
    env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY_ID && env.S3_SECRET_ACCESS_KEY
      ? new S3ApiMediaStore({
          endpoint: env.S3_ENDPOINT,
          region: env.S3_REGION,
          bucket: env.S3_BUCKET,
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
          forcePathStyle: env.S3_FORCE_PATH_STYLE,
        })
      : undefined;

  const app = buildApp({
    logLevel: env.LOG_LEVEL,
    db,
    mediaStore,
    authConfig: {
      cookieName: env.SESSION_COOKIE_NAME,
      cookieSecure: env.SESSION_COOKIE_SECURE,
      absoluteTtlDays: env.SESSION_ABSOLUTE_TTL_DAYS,
      idleTtlDays: env.SESSION_IDLE_TTL_DAYS,
      csrfHmacKey: resolveCsrfHmacKey(env.SERVER_CSRF_HMAC_KEY),
      allowedOrigins: parseAllowedOrigins(env.APP_ORIGIN),
    },
    loginRateLimiter: new LoginRateLimiter({
      maxFailures: env.RATE_LIMIT_LOGIN_MAX,
      windowMs: env.RATE_LIMIT_LOGIN_WINDOW_MINUTES * 60 * 1000,
    }),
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
