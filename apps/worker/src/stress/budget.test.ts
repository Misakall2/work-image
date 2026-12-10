import { describe, expect, it } from "vitest";
import {
  PROFILE_2C4G_BUDGET_MB,
  createMemorySampler,
  evaluate2c4gStressBudget,
} from "./budget.js";

describe("2C4G stress budget evaluator (Tech Spec §1.3 & §5.3 #13)", () => {
  it("passes 2C4G redline when worker RSS < 80%, host projection < 80%, sharp cache disabled, and 0 OOM", () => {
    const evalOk = evaluate2c4gStressBudget({
      workerPeakRssMb: 280,
      postgresMeasuredMb: 180,
      sharpCacheMemoryMax: 0,
      oomKillCount: 0,
    });
    expect(evalOk.verdict).toBe("PASS_2C4G");
    expect(evalOk.workerUtilizationPct).toBeLessThan(80);
    expect(evalOk.hostUtilizationPct).toBeLessThan(80);
    expect(evalOk.reasons).toEqual([]);
  });

  it("recommends upgrading to 4C8G when worker RSS >= 80%, OOM occurs, or sharp.cache(false) is missing", () => {
    const highRss = evaluate2c4gStressBudget({
      workerPeakRssMb: PROFILE_2C4G_BUDGET_MB.workerRedlineMb + 10,
      sharpCacheMemoryMax: 0,
      oomKillCount: 0,
    });
    expect(highRss.verdict).toBe("UPGRADE_TO_4C8G_REQUIRED");
    expect(highRss.reasons.some((r) => r.includes("Worker peak RSS"))).toBe(true);

    const oom = evaluate2c4gStressBudget({
      workerPeakRssMb: 200,
      sharpCacheMemoryMax: 0,
      oomKillCount: 1,
    });
    expect(oom.verdict).toBe("UPGRADE_TO_4C8G_REQUIRED");
    expect(oom.reasons.some((r) => r.includes("OOM"))).toBe(true);

    const sharpCacheOn = evaluate2c4gStressBudget({
      workerPeakRssMb: 200,
      sharpCacheMemoryMax: 50,
      oomKillCount: 0,
    });
    expect(sharpCacheOn.verdict).toBe("UPGRADE_TO_4C8G_REQUIRED");
    expect(sharpCacheOn.sharpCacheDisabled).toBe(false);
  });

  it("captures live process memory samples cleanly", async () => {
    const sampler = createMemorySampler(10);
    await new Promise((r) => setTimeout(r, 35));
    const summary = sampler.stop();
    expect(summary.sampleCount).toBeGreaterThanOrEqual(2);
    expect(summary.peakRssMb).toBeGreaterThan(0);
    expect(summary.peakHeapUsedMb).toBeGreaterThan(0);
  });
});
