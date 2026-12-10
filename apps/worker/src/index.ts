import { sanitizeErrorMessage } from "@work-image/shared";
import { loadWorkerEnv } from "./env.js";
import { createWorkerRuntime } from "./worker.js";

async function main(): Promise<void> {
  const isOneShotCheck = process.argv.includes("--check");
  const env = loadWorkerEnv();
  const runtime = createWorkerRuntime(env);

  const shutdown = async (signal: string) => {
    runtime.logger.info({ signal }, "Shutting down worker");
    try {
      await runtime.stop();
      process.exit(0);
    } catch (error) {
      runtime.logger.error({ err: sanitizeErrorMessage(error) }, "Error during worker shutdown");
      process.exit(1);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  try {
    await runtime.start();
    if (isOneShotCheck) {
      await runtime.stop();
      process.exit(0);
    }
  } catch (error) {
    runtime.logger.error({ err: sanitizeErrorMessage(error) }, "Failed to start worker");
    process.exit(1);
  }
}

void main();
