/**
 * GET /api/calendar/busy-days: which days of a range have events and how many,
 * for a year view. A year of whole events (descriptions, guests) is what the
 * list route would send for the same picture, so this reads five small columns
 * and answers dates and counts only.
 *
 * The same events as GET /api/calendar, each invite once. A timed event counts
 * on every local day it is on (one that ends at midnight is not on the day
 * after), an all-day one on each of its dates.
 */
import type { CalendarBusyDaysResponse } from "@klorn/contract";
import { prisma } from "../db.js";
import { addDaysToDateKey, localDateTimeToUtc } from "../time-zone.js";
import { dedupeCalendarEvents } from "./calendar-dedupe.js";
import { calendarSourceScope } from "./calendar-scope.js";

const DAY_MS = 86_400_000;
/** A leap year and the days its first and last weeks borrow. */
export const BUSY_DAYS_MAX = 380;

interface BusyRow {
  startTime: Date;
  endTime: Date;
  allDay: boolean;
}

/** A real date written "YYYY-MM-DD". */
export function isDateKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const at = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === value;
}

/** Days from `from` to `to` (exclusive); negative when they are the wrong way round. */
export function daysBetween(from: string, to: string): number {
  return (Date.parse(to) - Date.parse(from)) / DAY_MS;
}

/** One formatter for the whole range: making one per event is what costs. */
function dateKeyReader(timeZone: string): (at: number) => string {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (at) => format.format(at);
}

/** First and last date an event is on; null for a row without real times. */
function datesOf(row: BusyRow, localKey: (at: number) => string): [string, string] | null {
  const start = row.startTime.getTime();
  const end = row.endTime.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const last = Math.max(start, end - 1);
  // All-day events are stored at UTC midnight of their dates; an older row that
  // is not was written at local midnight, so the zone reads that one.
  const keyOf =
    row.allDay && start % DAY_MS === 0
      ? (at: number) => new Date(at).toISOString().slice(0, 10)
      : localKey;
  return [keyOf(start), keyOf(last)];
}

/** Events per day in [from, to), days without any left out, earliest first. */
export function countByDay(
  rows: readonly BusyRow[],
  from: string,
  to: string,
  timeZone: string,
): CalendarBusyDaysResponse["days"] {
  const localKey = dateKeyReader(timeZone);
  const counts = new Map<string, number>();
  for (const row of rows) {
    const dates = datesOf(row, localKey);
    if (!dates) continue;
    const [first, last] = dates;
    // Clipped first: an event may run for years outside the range.
    for (let day = first < from ? from : first; day <= last && day < to; ) {
      counts.set(day, (counts.get(day) ?? 0) + 1);
      day = addDaysToDateKey(day, 1);
    }
  }
  return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, count]) => ({ date, count }));
}

export async function readBusyDays(
  userId: string,
  from: string,
  to: string,
  timeZone: string,
): Promise<CalendarBusyDaysResponse> {
  // A day wider each side: all-day rows sit on UTC midnights, not local ones.
  // countByDay keeps what is in the range.
  const start = localDateTimeToUtc(addDaysToDateKey(from, -1), "00:00", timeZone);
  const end = localDateTimeToUtc(addDaysToDateKey(to, 1), "00:00", timeZone);
  const rows = await prisma.calendarEvent.findMany({
    where: {
      userId,
      OR: [
        { startTime: { gte: start, lt: end } },
        { startTime: { lt: start }, endTime: { gt: start } },
      ],
      ...calendarSourceScope(),
    },
    select: {
      startTime: true,
      endTime: true,
      allDay: true,
      provider: true,
      externalId: true,
      sourceAccountId: true,
    },
    orderBy: { startTime: "asc" },
  });
  return { days: countByDay(dedupeCalendarEvents(rows), from, to, timeZone) };
}
