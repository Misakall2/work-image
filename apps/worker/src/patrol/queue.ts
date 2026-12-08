import type { AppDatabase } from "@work-image/db";
import {
  PATROL_ACCOUNT_QUEUE_NAME,
  type PatrolAccountJobPayload,
  PatrolAccountJobPayloadSchema,
} from "@work-image/shared";
import type PgBoss from "pg-boss";
import type { PatrolSourceAdapter } from "./adapter.js";
import { type ProcessPatrolAccountOutcome, processPatrolAccountJob } from "./processor.js";

export async function ensurePatrolAccountQueue(boss: PgBoss): Promise<void> {
  await boss.createQueue(PATROL_ACCOUNT_QUEUE_NAME, {
    name: PATROL_ACCOUNT_QUEUE_NAME,
    retryLimit: 0,
  });
}

export async function enqueuePatrolAccountJob(
  boss: PgBoss,
  payload: PatrolAccountJobPayload,
): Promise<string | null> {
  const validated = PatrolAccountJobPayloadSchema.parse(payload);
  return boss.send(PATROL_ACCOUNT_QUEUE_NAME, validated, {
    retryLimit: 0,
    singletonKey: `${validated.patrolRunId}:${validated.accountId}:${validated.attemptNo}`,
  });
}

export async function registerPatrolAccountWorker(
  boss: PgBoss,
  db: AppDatabase,
  adapter: PatrolSourceAdapter,
  options: {
    batchSize?: number;
    pollingIntervalSeconds?: number;
    nowFn?: () => Date;
    onProcessed?: (outcome: ProcessPatrolAccountOutcome) => void;
  } = {},
): Promise<string> {
  await ensurePatrolAccountQueue(boss);
  return boss.work<PatrolAccountJobPayload>(
    PATROL_ACCOUNT_QUEUE_NAME,
    {
      batchSize: options.batchSize ?? 3,
      pollingIntervalSeconds: options.pollingIntervalSeconds ?? 0.5,
    },
    async (jobs) => {
      for (const job of jobs) {
        const parsed = PatrolAccountJobPayloadSchema.parse(job.data);
        const outcome = await processPatrolAccountJob(db, adapter, parsed, options.nowFn);
        options.onProcessed?.(outcome);
      }
    },
  );
}
