import type { BackupAlertReason, BackupRunItem } from "./contracts/ops.js";
import { BEIJING_TIMEZONE, formatBeijingDate } from "./time.js";

/**
 * Retention & GC policy constants aligned with Tech Spec §4.2 & §4.3.
 */
export const BACKUP_RETENTION_POLICY = {
  /** Keep last 7 days daily full backups */
  dailyDays: 7,
  /** Keep last 4 weeks Sunday full backups */
  weeklySundaysWeeks: 4,
  /** Keep last 3 months 1st-of-month full backups */
  monthlyFirstDayMonths: 3,
} as const;

export const STORAGE_GC_POLICY = {
  /** Soft-deleted tasks retained for 30 days before non-release assets are GC'd */
  softDeletedTaskRetentionDays: 30,
  /** Unselected & unreferenced candidate images retained for 14 days */
  unselectedCandidateRetentionDays: 14,
  /** Orphan storage objects wait 24 hours before GC to avoid deleting in-flight uploads */
  orphanObjectGraceHours: 24,
} as const;

export interface BackupArchiveEntry {
  storageKey: string;
  /** Beijing calendar date (`YYYY-MM-DD`) parsed from backup prefix or DB record */
  backupDateBj: string;
}

export interface BackupRetentionDecision {
  retained: BackupArchiveEntry[];
  pruned: BackupArchiveEntry[];
}

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const BACKUP_KEY_DATE_RE = /(?:^|\/)(\d{4}-\d{2}-\d{2})(?:\/|$)/;

function parseDateParts(dateBj: string): { year: number; month: number; day: number; utcMs: number; dayOfWeek: number } {
  const m = ISO_DATE_RE.exec(dateBj);
  if (!m) {
    throw new RangeError(`Expected YYYY-MM-DD Beijing date, got: ${dateBj}`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return {
    year,
    month,
    day,
    utcMs: dt.getTime(),
    dayOfWeek: dt.getUTCDay(), // 0 = Sunday
  };
}

/**
 * Extract `YYYY-MM-DD` backup date from a `backups/pg/<YYYY-MM-DD>/<file>` storage key.
 */
export function extractBackupDateFromKey(storageKey: string): string | null {
  const match = BACKUP_KEY_DATE_RE.exec(storageKey);
  return match?.[1] ?? null;
}

/**
 * Evaluate Tech Spec §4.2 retention policy:
 * - Last 7 days daily full (age 0..6 days inclusive)
 * - Last 4 weeks every Sunday full (Sunday and age 0..27 days)
 * - Last 3 months every 1st-of-month full (day === 1 and within last 3 calendar months)
 *
 * Future-dated entries (age < 0) are conservatively retained.
 */
export function evaluateBackupRetention(
  entries: BackupArchiveEntry[],
  todayDateBj: string,
): BackupRetentionDecision {
  const today = parseDateParts(todayDateBj);
  const dayMs = 24 * 60 * 60 * 1000;

  const retained: BackupArchiveEntry[] = [];
  const pruned: BackupArchiveEntry[] = [];

  for (const entry of entries) {
    const parsed = parseDateParts(entry.backupDateBj);
    const ageDays = Math.floor((today.utcMs - parsed.utcMs) / dayMs);
    if (ageDays < 0) {
      retained.push(entry);
      continue;
    }

    const inDailyWindow = ageDays < BACKUP_RETENTION_POLICY.dailyDays;
    const inWeeklySundayWindow =
      parsed.dayOfWeek === 0 && ageDays < BACKUP_RETENTION_POLICY.weeklySundaysWeeks * 7;

    const monthsDiff = (today.year - parsed.year) * 12 + (today.month - parsed.month);
    const inMonthlyFirstDayWindow =
      parsed.day === 1 &&
      monthsDiff >= 0 &&
      monthsDiff < BACKUP_RETENTION_POLICY.monthlyFirstDayMonths;

    if (inDailyWindow || inWeeklySundayWindow || inMonthlyFirstDayWindow) {
      retained.push(entry);
    } else {
      pruned.push(entry);
    }
  }

  return { retained, pruned };
}

const beijingHourFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: BEIJING_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

export function getBeijingHourMinute(now: Date = new Date()): { hour: number; minute: number } {
  const parts = beijingHourFormatter.format(now).split(":");
  return {
    hour: Number(parts[0] ?? 0) % 24,
    minute: Number(parts[1] ?? 0),
  };
}

export interface BackupHealthEvaluation {
  todayDateBj: string;
  hasVerifiedTodayBackup: boolean;
  needsAlertBanner: boolean;
  alertReason: BackupAlertReason | null;
  alertMessage: string | null;
  latestRun: BackupRunItem | null;
}

/**
 * Evaluate whether the homepage top red "数据备份异常" banner must be shown (Tech Spec §4.2):
 * - If today already has a `postgres` backup with `status === 'succeeded' && verifiedOk === true`,
 *   banner is automatically cleared (`needsAlertBanner = false`).
 * - If the latest `postgres` run failed (`status === 'failed'`), immediately alert (`BACKUP_FAILED`).
 * - If current Beijing time is >= 04:00 (or `forceMissedCheck = true` for the 04:00 monitor) and
 *   no verified succeeded backup exists for `todayDateBj`, alert (`BACKUP_MISSED_TODAY`).
 */
export function evaluateBackupHealth(params: {
  runs: BackupRunItem[];
  now?: Date;
  todayDateBjOverride?: string;
  forceMissedCheck?: boolean;
}): BackupHealthEvaluation {
  const now = params.now ?? new Date();
  const todayDateBj = params.todayDateBjOverride ?? formatBeijingDate(now);

  const pgRuns = params.runs
    .filter((r) => r.target === "postgres")
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime());

  const latestRun = pgRuns[0] ?? null;
  const hasVerifiedTodayBackup = pgRuns.some(
    (r) => r.backupDateBj === todayDateBj && r.status === "succeeded" && r.verifiedOk,
  );

  if (hasVerifiedTodayBackup) {
    return {
      todayDateBj,
      hasVerifiedTodayBackup: true,
      needsAlertBanner: false,
      alertReason: null,
      alertMessage: null,
      latestRun,
    };
  }

  if (latestRun && latestRun.status === "failed") {
    return {
      todayDateBj,
      hasVerifiedTodayBackup: false,
      needsAlertBanner: true,
      alertReason: "BACKUP_FAILED",
      alertMessage: `最近一次 PostgreSQL 备份失败（${latestRun.backupDateBj}）：${latestRun.errorSummary ?? "归档或校验未通过"}`,
      latestRun,
    };
  }

  const bjClock = getBeijingHourMinute(now);
  const pastMonitorCutoff = params.forceMissedCheck === true || bjClock.hour >= 4;

  if (pastMonitorCutoff) {
    return {
      todayDateBj,
      hasVerifiedTodayBackup: false,
      needsAlertBanner: true,
      alertReason: "BACKUP_MISSED_TODAY",
      alertMessage: `今日（${todayDateBj}）尚未检测到校验通过的 PostgreSQL 自动备份记录，请立即检查 Worker 或手动补跑备份。`,
      latestRun,
    };
  }

  return {
    todayDateBj,
    hasVerifiedTodayBackup: false,
    needsAlertBanner: false,
    alertReason: null,
    alertMessage: null,
    latestRun,
  };
}
