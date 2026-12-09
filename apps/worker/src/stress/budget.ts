/**
 * 2C4G Resource Budget & Peak Memory Redline Evaluator (Tech Spec §1.3 & §5.3 #13).
 *
 * Redlines:
 * - Host total memory: 4096 MB (2C4G tier); sustained peak MUST stay < 80% (3276.8 MB), zero OOM kills.
 * - Worker container limit: 768 MB (`NODE_OPTIONS=--max-old-space-size=512`, `sharp.cache(false)`);
 *   worker peak RSS MUST stay < 80% (614.4 MB).
 * - If redline is exceeded or any OOM kill occurs, verdict MUST recommend upgrading to 4C8G.
 */
export const PROFILE_2C4G_BUDGET_MB = {
  hostTotalMb: 4096,
  hostRedlineRatio: 0.8,
  hostRedlineMb: 4096 * 0.8, // 3276.8 MB
  caddyLimitMb: 128,
  postgresLimitMb: 896,
  apiLimitMb: 512,
  workerLimitMb: 768,
  workerRedlineMb: 768 * 0.8, // 614.4 MB
  webLimitMb: 512,
  /** Fixed container ceiling excluding worker: caddy(128) + postgres(896) + api(512) + web(512) */
  otherContainersCeilingMb: 128 + 896 + 512 + 512, // 2048 MB
  /** Conservative OS kernel + Docker daemon + page cache baseline reservation */
  osBaselineMb: 384,
} as const;

export interface MemorySample {
  elapsedMs: number;
  rssMb: number;
  heapUsedMb: number;
  heapTotalMb: number;
  externalMb: number;
  arrayBuffersMb: number;
}

export interface MemorySamplingSummary {
  sampleCount: number;
  peakRssMb: number;
  avgRssMb: number;
  peakHeapUsedMb: number;
  peakExternalMb: number;
  finalRssMb: number;
}

export interface StressBudgetInput {
  workerPeakRssMb: number;
  postgresMeasuredMb?: number | null;
  sharpCacheMemoryMax: number;
  oomKillCount: number;
}

export interface StressBudgetEvaluation {
  verdict: "PASS_2C4G" | "UPGRADE_TO_4C8G_REQUIRED";
  workerPeakRssMb: number;
  workerLimitMb: number;
  workerUtilizationPct: number;
  estimatedHostPeakMb: number;
  hostTotalMb: number;
  hostUtilizationPct: number;
  sharpCacheDisabled: boolean;
  oomKillCount: number;
  reasons: string[];
}

function bytesToMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 100) / 100;
}

export function createMemorySampler(intervalMs = 50): {
  stop: () => MemorySamplingSummary;
} {
  const startedAt = Date.now();
  const samples: MemorySample[] = [];

  const capture = () => {
    const usage = process.memoryUsage();
    samples.push({
      elapsedMs: Date.now() - startedAt,
      rssMb: bytesToMb(usage.rss),
      heapUsedMb: bytesToMb(usage.heapUsed),
      heapTotalMb: bytesToMb(usage.heapTotal),
      externalMb: bytesToMb(usage.external),
      arrayBuffersMb: bytesToMb(usage.arrayBuffers),
    });
  };

  capture();
  const timer = setInterval(capture, intervalMs);
  timer.unref();

  return {
    stop(): MemorySamplingSummary {
      clearInterval(timer);
      capture();

      let peakRssMb = 0;
      let sumRssMb = 0;
      let peakHeapUsedMb = 0;
      let peakExternalMb = 0;
      for (const s of samples) {
        if (s.rssMb > peakRssMb) peakRssMb = s.rssMb;
        if (s.heapUsedMb > peakHeapUsedMb) peakHeapUsedMb = s.heapUsedMb;
        if (s.externalMb > peakExternalMb) peakExternalMb = s.externalMb;
        sumRssMb += s.rssMb;
      }

      return {
        sampleCount: samples.length,
        peakRssMb,
        avgRssMb: Math.round((sumRssMb / Math.max(samples.length, 1)) * 100) / 100,
        peakHeapUsedMb,
        peakExternalMb,
        finalRssMb: samples[samples.length - 1]?.rssMb ?? 0,
      };
    },
  };
}

export function evaluate2c4gStressBudget(input: StressBudgetInput): StressBudgetEvaluation {
  const reasons: string[] = [];

  const sharpCacheDisabled = input.sharpCacheMemoryMax === 0;
  if (!sharpCacheDisabled) {
    reasons.push(
      `sharp.cache(false) is NOT active (sharp.cache().memory.max=${input.sharpCacheMemoryMax})`,
    );
  }

  if (input.oomKillCount > 0) {
    reasons.push(`Detected ${input.oomKillCount} OOM kill(s) under 2C4G constraints`);
  }

  const workerUtilizationPct =
    Math.round((input.workerPeakRssMb / PROFILE_2C4G_BUDGET_MB.workerLimitMb) * 10000) / 100;
  if (input.workerPeakRssMb >= PROFILE_2C4G_BUDGET_MB.workerRedlineMb) {
    reasons.push(
      `Worker peak RSS ${input.workerPeakRssMb} MB reached/exceeded 80% of 768 MB limit (${PROFILE_2C4G_BUDGET_MB.workerRedlineMb} MB)`,
    );
  }

  // Conservative worst-case full-stack host projection on 2C4G:
  // measured worker peak + measured (or capped) postgres + caddy/api/web ceilings + OS baseline
  const postgresTermMb =
    typeof input.postgresMeasuredMb === "number" && input.postgresMeasuredMb > 0
      ? Math.min(input.postgresMeasuredMb, PROFILE_2C4G_BUDGET_MB.postgresLimitMb)
      : PROFILE_2C4G_BUDGET_MB.postgresLimitMb;

  const nonWorkerContainersMb =
    PROFILE_2C4G_BUDGET_MB.caddyLimitMb +
    postgresTermMb +
    PROFILE_2C4G_BUDGET_MB.apiLimitMb +
    PROFILE_2C4G_BUDGET_MB.webLimitMb;

  const estimatedHostPeakMb =
    Math.round((input.workerPeakRssMb + nonWorkerContainersMb + PROFILE_2C4G_BUDGET_MB.osBaselineMb) * 100) /
    100;
  const hostUtilizationPct =
    Math.round((estimatedHostPeakMb / PROFILE_2C4G_BUDGET_MB.hostTotalMb) * 10000) / 100;

  if (estimatedHostPeakMb >= PROFILE_2C4G_BUDGET_MB.hostRedlineMb) {
    reasons.push(
      `Estimated 2C4G host peak ${estimatedHostPeakMb} MB (${hostUtilizationPct}%) reached/exceeded 80% redline (${PROFILE_2C4G_BUDGET_MB.hostRedlineMb} MB)`,
    );
  }

  return {
    verdict: reasons.length === 0 ? "PASS_2C4G" : "UPGRADE_TO_4C8G_REQUIRED",
    workerPeakRssMb: input.workerPeakRssMb,
    workerLimitMb: PROFILE_2C4G_BUDGET_MB.workerLimitMb,
    workerUtilizationPct,
    estimatedHostPeakMb,
    hostTotalMb: PROFILE_2C4G_BUDGET_MB.hostTotalMb,
    hostUtilizationPct,
    sharpCacheDisabled,
    oomKillCount: input.oomKillCount,
    reasons,
  };
}
