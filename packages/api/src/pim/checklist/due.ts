/**
 * When an item is due and when it rings, worked out from what the person set on
 * their own clock (Task.dueLocal, Task.remindLocal). Pure.
 *
 * "Nine in the morning on the 5th" stays nine in the morning wherever the person
 * is: when their zone changes, the instants are worked out again (reanchored).
 * localDateTimeToUtc takes the offset in force at that instant, so daylight
 * saving moves nothing; a time the clocks skip rings right after the gap.
 */

import type { ChecklistDue } from "@klorn/contract";
import {
  addDaysToDateKey,
  localDateKey,
  localDateTimeToUtc,
  localMinuteOfDay,
} from "../../time-zone.js";

/** A whole-day item is due when its day ends: not overdue at midnight, and it never rings. */
const END_OF_DAY = "23:59";
export const MORNING = "09:00";

export interface DueColumns {
  dueLocal: string | null;
  dueDate: Date | null;
  dueZone: string | null;
  remindAt: Date | null;
  remindLocal: string | null;
}

const NO_DUE: DueColumns = {
  dueLocal: null,
  dueDate: null,
  dueZone: null,
  remindAt: null,
  remindLocal: null,
};

/** A day that exists ("2027-02-30" does not) and a time that does. */
export function isRealDue(due: ChecklistDue): boolean {
  return (
    /^20\d{2}-\d{2}-\d{2}$/.test(due.date) &&
    addDaysToDateKey(due.date, 0) === due.date &&
    (due.time === null || /^([01]\d|2[0-3]):[0-5]\d$/.test(due.time))
  );
}

export function localToInstant(local: string, zone: string): Date {
  const [date, time] = local.split("T");
  return localDateTimeToUtc(date, time ?? END_OF_DAY, zone);
}

/** The columns for a due time the person set. A time that has passed never rings. */
export function dueColumns(due: ChecklistDue | null, zone: string, now: Date): DueColumns {
  if (!due) return NO_DUE;
  const dueLocal = due.time ? `${due.date}T${due.time}` : due.date;
  const dueDate = localToInstant(dueLocal, zone);
  const rings = due.time !== null && dueDate.getTime() > now.getTime();
  return {
    dueLocal,
    dueDate,
    dueZone: zone,
    remindAt: rings ? dueDate : null,
    remindLocal: rings ? dueLocal : null,
  };
}

/** The columns for a promise: a fixed instant, or a whole day when its words give no hour. */
export function promiseDueColumns(
  dueAt: Date | null,
  hourKnown: boolean,
  zone: string,
  now: Date,
): DueColumns {
  if (!dueAt) return NO_DUE;
  if (!hourKnown) return dueColumns({ date: localDateKey(dueAt, zone), time: null }, zone, now);
  return {
    ...NO_DUE,
    dueDate: dueAt,
    dueZone: zone,
    remindAt: dueAt.getTime() > now.getTime() ? dueAt : null,
  };
}

type Anchored = Pick<DueColumns, "dueLocal" | "dueDate" | "remindAt" | "remindLocal">;

/** The instants of the same wall-clock times in another zone. What rang stays rung. */
export function reanchored(row: Anchored, zone: string) {
  return {
    dueZone: zone,
    dueDate: row.dueLocal ? localToInstant(row.dueLocal, zone) : row.dueDate,
    remindAt:
      row.remindAt && row.remindLocal ? localToInstant(row.remindLocal, zone) : row.remindAt,
  };
}

export function clockTime(at: Date, zone: string): string {
  const minute = localMinuteOfDay(at, zone);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(Math.floor(minute / 60))}:${two(minute % 60)}`;
}

/** The due day and time as the person reads them. */
export function dueOf(
  row: Pick<DueColumns, "dueLocal" | "dueDate">,
  zone: string,
): ChecklistDue | null {
  if (row.dueLocal) {
    const [date, time] = row.dueLocal.split("T");
    return { date, time: time ?? null };
  }
  if (!row.dueDate) return null;
  return { date: localDateKey(row.dueDate, zone), time: clockTime(row.dueDate, zone) };
}

/**
 * "Later" on a reminder: in one hour, or tomorrow at the item's own time of day
 * (nine when it has none). Only the reminder moves; the item stays due when it was.
 */
export function laterColumns(
  when: "hour" | "tomorrow",
  row: Pick<DueColumns, "dueLocal" | "dueDate">,
  zone: string,
  now: Date,
): Pick<DueColumns, "remindAt" | "remindLocal" | "dueZone"> {
  if (when === "hour") {
    return { remindAt: new Date(now.getTime() + 3_600_000), remindLocal: null, dueZone: zone };
  }
  const day = addDaysToDateKey(localDateKey(now, zone), 1);
  const remindLocal = `${day}T${dueOf(row, zone)?.time ?? MORNING}`;
  return { remindAt: localToInstant(remindLocal, zone), remindLocal, dueZone: zone };
}
