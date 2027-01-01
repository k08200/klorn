import {
  addDaysToDateKey,
  localDateKey,
  localDateTimeToUtc,
  localDayOfWeek,
} from "../time-zone.js";

/** How long an answer may take before the matter is the owner's again (HANDOVER-STATES.md 8). */
export const ANSWER_DAYS = 3;

/**
 * When a matter is the user's again: before anybody looks at their mail. It is a place in the
 * list and rings nothing, so it may be early; at nine the first look of the day came too soon.
 */
const MORNING = "06:00";

/** The morning after a day somebody named for something to come, a Saturday as well. */
export const morningAfter = (day: Date, timeZone: string): Date =>
  localDateTimeToUtc(addDaysToDateKey(localDateKey(day, timeZone), 1), MORNING, timeZone);

/**
 * When the user asks again: the next working day when it was urgent, after ANSWER_DAYS
 * else, and already the working day before the last day a mail named when that is sooner.
 */
export function answerDue(
  sentAt: Date,
  timeZone: string,
  matter: { dueAt: Date | null; ring: boolean },
): Date {
  const next = afterWorkingDays(sentAt, timeZone, 1);
  if (matter.ring) return next;
  const late = afterWorkingDays(sentAt, timeZone);
  if (!matter.dueAt || matter.dueAt <= sentAt) return late;
  const before = workingDayBefore(matter.dueAt, timeZone);
  // A day far off is often only what the mail is about, and no reason to wait longer.
  return before > late ? late : before > next ? before : next;
}

function workingDayBefore(due: Date, timeZone: string): Date {
  let key = localDateKey(due, timeZone);
  for (let day = 0; day === 0 || day === 6; ) {
    key = addDaysToDateKey(key, -1);
    day = localDayOfWeek(localDateTimeToUtc(key, "12:00", timeZone), timeZone);
  }
  return localDateTimeToUtc(key, MORNING, timeZone);
}

/** The morning after `days` whole working days, Saturdays and Sundays left out. */
export function afterWorkingDays(from: Date, timeZone: string, days = ANSWER_DAYS): Date {
  let key = localDateKey(from, timeZone);
  for (let left = days; left > 0; ) {
    key = addDaysToDateKey(key, 1);
    const day = localDayOfWeek(localDateTimeToUtc(key, "12:00", timeZone), timeZone);
    if (day !== 0 && day !== 6) left -= 1;
  }
  return localDateTimeToUtc(key, MORNING, timeZone);
}
