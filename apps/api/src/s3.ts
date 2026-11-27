import { HeadBucketCommand, S3Client } from "@aws-sdk/client-s3";
import { type DependencyCheck, sanitizeErrorMessage } from "@work-image/shared";
import type { ApiEnv } from "./env.js";

export function createS3HealthChecker(env: ApiEnv): () => Promise<DependencyCheck> {
  if (!env.S3_ENDPOINT || !env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) {
    return async () => ({
      status: "unconfigured",
      latencyMs: 0,
      detail: "S3 storage environment variables are not configured",
    });
  }

  const client = new S3Client({
    endpoint: env.S3_ENDPOINT,
    region: env.S3_REGION,
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
    maxAttempts: 1,
  });

  const bucket = env.S3_BUCKET;

  return async () => {
    const startedAt = Date.now();
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }), {
        abortSignal: AbortSignal.timeout(4_000),
      });
      return {
        status: "ok",
        latencyMs: Date.now() - startedAt,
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
