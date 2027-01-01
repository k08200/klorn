import {
  addDaysToDateKey,
  localDateKey,
  localDateTimeToUtc,
  localDayOfWeek,
} from "../time-zone.js";

/** How long an answer may take before the matter is the owner's again (HANDOVER-STATES.md 8). */
export const ANSWER_DAYS = 3;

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
