import {
  addDaysToDateKey,
  localDateKey,
  localDateTimeToUtc,
  localDayOfWeek,
} from "../time-zone.js";

/** How long an answer may take before the matter is the owner's again (HANDOVER-STATES.md 8). */
export const ANSWER_DAYS = 3;

/** The next working morning after a day somebody named for something to come. */
export const morningAfter = (day: Date, timeZone: string): Date =>
  afterWorkingDays(day, timeZone, 1);

/**
 * When the user asks again: the next working day when it was urgent, the working day before
 * the last day a mail named (the next one when that is too near), else after ANSWER_DAYS.
 */
export function answerDue(
  sentAt: Date,
  timeZone: string,
  matter: { dueAt: Date | null; ring: boolean },
): Date {
  const next = afterWorkingDays(sentAt, timeZone, 1);
  if (matter.ring) return next;
  if (matter.dueAt && matter.dueAt > sentAt) {
    const before = workingDayBefore(matter.dueAt, timeZone);
    return before > next ? before : next;
  }
  return afterWorkingDays(sentAt, timeZone);
}

function workingDayBefore(due: Date, timeZone: string): Date {
  let key = localDateKey(due, timeZone);
  for (let day = 0; day === 0 || day === 6; ) {
    key = addDaysToDateKey(key, -1);
    day = localDayOfWeek(localDateTimeToUtc(key, "12:00", timeZone), timeZone);
  }
  return localDateTimeToUtc(key, "09:00", timeZone);
}

/** The morning after `days` whole working days, Saturdays and Sundays left out. */
export function afterWorkingDays(from: Date, timeZone: string, days = ANSWER_DAYS): Date {
  let key = localDateKey(from, timeZone);
  for (let left = days; left > 0; ) {
    key = addDaysToDateKey(key, 1);
    const day = localDayOfWeek(localDateTimeToUtc(key, "12:00", timeZone), timeZone);
    if (day !== 0 && day !== 6) left -= 1;
  }
  return localDateTimeToUtc(key, "09:00", timeZone);
}
