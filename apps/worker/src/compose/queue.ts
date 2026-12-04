import type { AppDatabase } from "@work-image/db";
import {
  IMAGE_COMPOSE_QUEUE_NAME,
  type ImageComposeJobPayload,
  ImageComposeJobPayloadSchema,
} from "@work-image/shared";
import type PgBoss from "pg-boss";
import type { MediaObjectStore } from "../media/object-storage.js";
import { type ComposeJobOutcome, processImageComposeJob } from "./compose-processor.js";

export async function ensureImageComposeQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(IMAGE_COMPOSE_QUEUE_NAME, {
    name: IMAGE_COMPOSE_QUEUE_NAME,
    retryLimit: 0,
  });
}

export async function enqueueImageComposeJob(
  boss: PgBoss,
  payload: ImageComposeJobPayload,
): Promise<string | null> {
  const parsed = ImageComposeJobPayloadSchema.parse(payload);
  await ensureImageComposeQueue(boss);
  return boss.send(IMAGE_COMPOSE_QUEUE_NAME, parsed, {
    retryLimit: 0,
  });
}

export async function registerImageComposeWorker(
  boss: PgBoss,
  db: AppDatabase,
  store: MediaObjectStore,
  options?: {
    batchSize?: number;
    pollingIntervalSeconds?: number;
    onOutcome?: (outcome: ComposeJobOutcome) => void;
  },
): Promise<string> {
  await ensureImageComposeQueue(boss);
  return boss.work<ImageComposeJobPayload>(
    IMAGE_COMPOSE_QUEUE_NAME,
    {
      batchSize: options?.batchSize ?? 1,
      pollingIntervalSeconds: options?.pollingIntervalSeconds ?? 0.5,
    },
    async (jobs) => {
      for (const job of jobs) {
        const payload = ImageComposeJobPayloadSchema.parse(job.data);
        const outcome = await processImageComposeJob(db, store, payload);
        options?.onOutcome?.(outcome);
      }
    },
  );
}
