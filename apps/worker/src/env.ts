import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRootEnvPath = path.resolve(currentDir, "../../../.env");

dotenv.config({ path: repoRootEnvPath });

const WorkerEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  TZ: z.string().min(1).default("UTC"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required for pg-boss worker"),
  WORKER_PATROL_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(2),
  WORKER_IMAGE_GEN_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(3),
  WORKER_IMAGE_COMPOSE_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
});

export type WorkerEnv = z.infer<typeof WorkerEnvSchema>;

export function loadWorkerEnv(source: NodeJS.ProcessEnv = process.env): WorkerEnv {
  return WorkerEnvSchema.parse(source);
}
