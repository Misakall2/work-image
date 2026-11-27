export const BEIJING_TIMEZONE = "Asia/Shanghai" as const;

const beijingDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: BEIJING_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Format an instant as a Beijing natural date string (`YYYY-MM-DD`).
 * Per technical spec §1.4, all business natural-day boundaries must use `Asia/Shanghai`.
 */
export function formatBeijingDate(date: Date): string {
  if (Number.isNaN(date.getTime())) {
    throw new RangeError("Invalid Date provided to formatBeijingDate");
  }
  return beijingDateFormatter.format(date);
}

/**
 * Return today's Beijing natural date (`YYYY-MM-DD`).
 */
export function todayBeijingDate(now: Date = new Date()): string {
  return formatBeijingDate(now);
}

function parseIsoDateUtcMs(dateStr: string): number {
  const match = ISO_DATE_RE.exec(dateStr);
  if (!match) {
    throw new RangeError(`Expected YYYY-MM-DD date string, received: ${dateStr}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid calendar date: ${dateStr}`);
  }
  return utcDate.getTime();
}

/**
 * Calculate 1-based Beijing natural day age: `observed_date_bj - published_date_bj + 1`.
 */
export function calculateBeijingDayAge(publishedDateBj: string, observedDateBj: string): number {
  const publishedMs = parseIsoDateUtcMs(publishedDateBj);
  const observedMs = parseIsoDateUtcMs(observedDateBj);
  const dayMs = 24 * 60 * 60 * 1000;
  return Math.floor((observedMs - publishedMs) / dayMs) + 1;
}
