import type { AppDatabase } from "@work-image/db";
import {
  IMAGE_GENERATION_QUEUE_NAME,
  type ImageGenerationJobPayload,
  ImageGenerationJobPayloadSchema,
} from "@work-image/shared";
import type PgBoss from "pg-boss";
import type { ImageRelayAdapter } from "../relay/adapter.js";
import {
  type ProcessAttemptOutcome,
  processImageGenerationAttempt,
} from "./image-generation-processor.js";

export async function ensureImageGenerationQueue(boss: PgBoss): Promise<void> {
  // Per technical spec §2.5: retryLimit=0 prevents blind automatic re-billing on uncertain timeouts
  await boss.createQueue(IMAGE_GENERATION_QUEUE_NAME, {
    name: IMAGE_GENERATION_QUEUE_NAME,
    retryLimit: 0,
  });
}

export async function enqueueImageGenerationJob(
  boss: PgBoss,
  payload: ImageGenerationJobPayload,
): Promise<string | null> {
  const validated = ImageGenerationJobPayloadSchema.parse(payload);
  return boss.send(IMAGE_GENERATION_QUEUE_NAME, validated, {
    retryLimit: 0,
    singletonKey: validated.attemptId,
  });
}

export async function registerImageGenerationWorker(
  boss: PgBoss,
  db: AppDatabase,
  adapter: ImageRelayAdapter,
  options: {
    pollingIntervalSeconds?: number;
    onProcessed?: (outcome: ProcessAttemptOutcome) => void;
  } = {},
): Promise<string> {
  await ensureImageGenerationQueue(boss);
  return boss.work<ImageGenerationJobPayload>(
    IMAGE_GENERATION_QUEUE_NAME,
    {
      batchSize: 1,
      pollingIntervalSeconds: options.pollingIntervalSeconds ?? 1,
    },
    async (jobs) => {
      for (const job of jobs) {
        const parsed = ImageGenerationJobPayloadSchema.parse(job.data);
        const outcome = await processImageGenerationAttempt(db, adapter, parsed.attemptId);
        options.onProcessed?.(outcome);
      }
    },
  );
}
