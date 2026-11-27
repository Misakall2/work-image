import { describe, expect, it } from "vitest";
import { checkDatabaseHealth } from "./client.js";

describe("database health check", () => {
  it("returns ok when SELECT 1 succeeds", async () => {
    const result = await checkDatabaseHealth({
      query: async () => ({ rows: [{ ok: 1 }] }),
    });
    expect(result.status).toBe("ok");
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("returns down with sanitized detail when pool fails", async () => {
    const result = await checkDatabaseHealth({
      query: async () => {
        throw new Error("connection refused: postgresql://postgres:secretpw@localhost:5432/work_image");
      },
    });
    expect(result.status).toBe("down");
    expect(result.detail).not.toContain("secretpw");
    expect(result.detail).toContain("[REDACTED]");
  });
});
