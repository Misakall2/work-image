import {
  BEIJING_TIMEZONE,
  REDACT_PATHS,
  sanitizeErrorMessage,
  todayBeijingDate,
} from "@work-image/shared";
import PgBoss from "pg-boss";
import pino, { type Logger } from "pino";
import { configureSharpMemoryGuards } from "./compose/quote-card-renderer.js";
import type { WorkerEnv } from "./env.js";

export interface BossLike {
  on: (event: "error", listener: (error: Error) => void) => unknown;
  start: () => Promise<unknown>;
  stop: (options?: { graceful?: boolean; timeout?: number }) => Promise<void>;
}

export interface WorkerRuntime {
  logger: Logger;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  isStarted: () => boolean;
}

export function createWorkerLogger(level: string): Logger {
  return pino({
    level,
    base: { service: "worker" },
    redact: {
      paths: [...REDACT_PATHS],
      censor: "[REDACTED]",
    },
  });
}

export function createWorkerRuntime(
  env: WorkerEnv,
  bossFactory?: (databaseUrl: string) => BossLike,
): WorkerRuntime {
  const logger = createWorkerLogger(env.LOG_LEVEL);
  const boss: BossLike = bossFactory
    ? bossFactory(env.DATABASE_URL)
    : new PgBoss({
        connectionString: env.DATABASE_URL,
        max: 10,
      });

  let started = false;

  boss.on("error", (error: Error) => {
    logger.error({ err: sanitizeErrorMessage(error) }, "pg-boss runtime error");
  });

  return {
    logger,
    async start() {
      if (started) {
        return;
      }
      const sharpGuard = configureSharpMemoryGuards();
      await boss.start();
      started = true;
      logger.info(
        {
          timezone: BEIJING_TIMEZONE,
          todayBeijingDate: todayBeijingDate(),
          sharpMemoryGuard: sharpGuard,
          concurrency: {
            patrol: env.WORKER_PATROL_CONCURRENCY,
            imageGen: env.WORKER_IMAGE_GEN_CONCURRENCY,
            imageCompose: env.WORKER_IMAGE_COMPOSE_CONCURRENCY,
          },
        },
        "Worker pg-boss runtime started",
      );
    },
    async stop() {
      if (!started) {
        return;
      }
      await boss.stop({ graceful: true, timeout: 10_000 });
      started = false;
      logger.info("Worker pg-boss runtime stopped");
    },
    isStarted() {
      return started;
    },
  };
}
