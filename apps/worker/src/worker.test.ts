import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { loadWorkerEnv } from "./env.js";
import { type BossLike, createWorkerRuntime } from "./worker.js";

describe("apps/worker runtime", () => {
  it("parses worker concurrency defaults and starts/stops pg-boss cleanly", async () => {
    const env = loadWorkerEnv({
      NODE_ENV: "test",
      LOG_LEVEL: "silent",
      DATABASE_URL: "postgresql://postgres:CHANGE_ME_LOCAL_PASSWORD@localhost:5432/work_image",
    });

    expect(env.WORKER_PATROL_CONCURRENCY).toBe(2);
    expect(env.WORKER_IMAGE_GEN_CONCURRENCY).toBe(3);
    expect(env.WORKER_IMAGE_COMPOSE_CONCURRENCY).toBe(1);

    const startMock = vi.fn(async () => undefined);
    const stopMock = vi.fn(async () => undefined);
    const onMock = vi.fn();

    const mockBoss: BossLike = {
      on: onMock,
      start: startMock,
      stop: stopMock,
    };

    const runtime = createWorkerRuntime(env, () => mockBoss);
    expect(runtime.isStarted()).toBe(false);

    await runtime.start();
    expect(runtime.isStarted()).toBe(true);
    expect(startMock).toHaveBeenCalledTimes(1);
    expect(sharp.cache().memory.max).toBe(0);
    expect(sharp.concurrency()).toBe(1);

    await runtime.stop();
    expect(runtime.isStarted()).toBe(false);
    expect(stopMock).toHaveBeenCalledTimes(1);
  });
});
