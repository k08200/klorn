/**
 * When the background schedulers take their first round.
 *
 * The first round goes through every user: mail, calendar, summaries, sorting.
 * Begun the moment a process starts to answer, it takes the processor and the
 * database connections from the people who have Klorn open and are loading it
 * again just then. So it waits FIRST_ROUND_DELAY_SECONDS after the start, or
 * after the take-over in an update without a stop.
 *
 * What somebody waits for does not wait with it:
 *   - held sends and their undo time (mail/send-queue.ts): at once
 *   - reminders (pim/reminder-scheduler.ts): at once
 *   - the mail of those who have Klorn open, and snoozed mail that is due
 *     (automation-scheduler.ts): from OPEN_USERS_CHECK_MS on
 *   - Naver, iCloud and Outlook: these wait 30 s by themselves after their
 *     start, so they start that much earlier (handover/schedulers.ts)
 */
const DEFAULT_SECONDS = 60;
/** The health check misses a scheduler that is not there after 120 s (scheduler-heartbeat.ts). */
const MAX_SECONDS = 90;

/** By now the apps have found their live connection again. */
export const OPEN_USERS_CHECK_MS = 15_000;

/** FIRST_ROUND_DELAY_SECONDS in ms, 0 to 90 s. Unset or not a number: 60 s. */
export function firstRoundDelayMs(value = process.env.FIRST_ROUND_DELAY_SECONDS): number {
  const seconds = value?.trim() ? Number(value) : DEFAULT_SECONDS;
  if (!Number.isFinite(seconds)) return DEFAULT_SECONDS * 1000;
  return Math.round(Math.min(Math.max(seconds, 0), MAX_SECONDS) * 1000);
}
