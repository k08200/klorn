/**
 * The week an AI limit runs for: Monday 00:00 UTC to the next Monday 00:00 UTC.
 *
 * A fixed week, not the last seven days: "it starts afresh on Monday" is one
 * sentence, while in a rolling week the share creeps back by an amount nobody
 * can foresee. UTC because the cost ledger's days are UTC days (LlmCostLedger).
 */

export const DAYS_IN_WEEK = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export function weekStart(now: Date): Date {
  const midnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const daysSinceMonday = (now.getUTCDay() + 6) % DAYS_IN_WEEK;
  return new Date(midnight - daysSinceMonday * DAY_MS);
}

export function nextWeekStart(now: Date): Date {
  return new Date(weekStart(now).getTime() + DAYS_IN_WEEK * DAY_MS);
}

/** The ledger's day key ("YYYY-MM-DD", UTC); keys order as their days do. */
export function utcDayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}
