import { describe, expect, it } from "vitest";
import type { BackupRunItem } from "./contracts/ops.js";
import {
  evaluateBackupHealth,
  evaluateBackupRetention,
  extractBackupDateFromKey,
} from "./ops.js";

describe("Ops backup retention & health policy (Tech Spec §4.2)", () => {
  it("retains last 7 daily, last 4 Sundays, and last 3 months 1st-of-month backups while pruning older daily ones", () => {
    // 2026-12-09 is a Wednesday
    const today = "2026-12-09";
    const entries = [
      { storageKey: "backups/pg/2026-12-09/a.dump.enc", backupDateBj: "2026-12-09" }, // age 0 -> daily keep
      { storageKey: "backups/pg/2026-12-03/b.dump.enc", backupDateBj: "2026-12-03" }, // age 6 -> daily keep
      { storageKey: "backups/pg/2026-12-02/c.dump.enc", backupDateBj: "2026-12-02" }, // age 7 Wed -> PRUNE
      { storageKey: "backups/pg/2026-11-29/d.dump.enc", backupDateBj: "2026-11-29" }, // Sunday, age 10 -> weekly keep
      { storageKey: "backups/pg/2026-11-15/e.dump.enc", backupDateBj: "2026-11-15" }, // Sunday, age 24 -> weekly keep
      { storageKey: "backups/pg/2026-11-08/f.dump.enc", backupDateBj: "2026-11-08" }, // Sunday, age 31 (>=28) -> PRUNE
      { storageKey: "backups/pg/2026-12-01/g.dump.enc", backupDateBj: "2026-12-01" }, // 1st of month (diff 0) -> monthly keep
      { storageKey: "backups/pg/2026-10-01/h.dump.enc", backupDateBj: "2026-10-01" }, // 1st of month (diff 2) -> monthly keep
      { storageKey: "backups/pg/2026-09-01/i.dump.enc", backupDateBj: "2026-09-01" }, // 1st of month (diff 3) -> PRUNE
    ];

    const decision = evaluateBackupRetention(entries, today);
    expect(decision.retained.map((e) => e.backupDateBj)).toEqual([
      "2026-12-09",
      "2026-12-03",
      "2026-11-29",
      "2026-11-15",
      "2026-12-01",
      "2026-10-01",
    ]);
    expect(decision.pruned.map((e) => e.backupDateBj)).toEqual([
      "2026-12-02",
      "2026-11-08",
      "2026-09-01",
    ]);
    expect(extractBackupDateFromKey("backups/pg/2026-12-09/run-1.dump.enc")).toBe("2026-12-09");
  });

  it("raises banner on failure or missed backup after 04:00 BJ and clears automatically after verified success", () => {
    const failedRun: BackupRunItem = {
      id: "11111111-1111-4111-8111-111111111111",
      backupDateBj: "2026-12-09",
      target: "postgres",
      status: "failed",
      storageKey: null,
      sizeBytes: null,
      verifiedOk: false,
      errorSummary: "pg_restore --list failed",
      startedAt: "2026-12-08T19:00:00.000Z", // 03:00 BJ
      finishedAt: "2026-12-08T19:01:00.000Z",
    };

    const failedEval = evaluateBackupHealth({
      runs: [failedRun],
      now: new Date("2026-12-08T19:15:00.000Z"), // 03:15 BJ
      todayDateBjOverride: "2026-12-09",
    });
    expect(failedEval.needsAlertBanner).toBe(true);
    expect(failedEval.alertReason).toBe("BACKUP_FAILED");

    const missedEval = evaluateBackupHealth({
      runs: [],
      now: new Date("2026-12-08T20:05:00.000Z"), // 04:05 BJ
      todayDateBjOverride: "2026-12-09",
    });
    expect(missedEval.needsAlertBanner).toBe(true);
    expect(missedEval.alertReason).toBe("BACKUP_MISSED_TODAY");

    const beforeCutoffEval = evaluateBackupHealth({
      runs: [],
      now: new Date("2026-12-08T18:30:00.000Z"), // 02:30 BJ
      todayDateBjOverride: "2026-12-09",
    });
    expect(beforeCutoffEval.needsAlertBanner).toBe(false);

    const recoveredRun: BackupRunItem = {
      id: "22222222-2222-4222-8222-222222222222",
      backupDateBj: "2026-12-09",
      target: "postgres",
      status: "succeeded",
      storageKey: "backups/pg/2026-12-09/ok.dump.enc",
      sizeBytes: 4096,
      verifiedOk: true,
      errorSummary: null,
      startedAt: "2026-12-08T20:10:00.000Z",
      finishedAt: "2026-12-08T20:11:00.000Z",
    };

    const recoveredEval = evaluateBackupHealth({
      runs: [failedRun, recoveredRun],
      now: new Date("2026-12-08T20:15:00.000Z"),
      todayDateBjOverride: "2026-12-09",
    });
    expect(recoveredEval.hasVerifiedTodayBackup).toBe(true);
    expect(recoveredEval.needsAlertBanner).toBe(false);
    expect(recoveredEval.alertReason).toBeNull();
  });
});
