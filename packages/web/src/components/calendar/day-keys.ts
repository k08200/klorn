/**
 * Which calendar days an event covers (calendar plan 2026-12-18, D1 / R10).
 * Import-free apart from zoned-time, so the api package's vitest pins it
 * (packages/api/src/__tests__/web-calendar-all-day-keys.test.ts).
 *
 * D1 — an all-day event is stored as UTC midnight of its calendar date, with
 * the end at UTC midnight of the EXCLUSIVE end date (Google's convention, what
 * sync stores). Its days are therefore read from the UTC date, never from the
 * display zone: "Jun 1" stored as 2027-06-01T00:00Z is Jun 1 in Los Angeles
 * too (read in the zone it would be May 31).
 *
 * A legacy all-day row whose start is NOT at UTC midnight was written as a
 * raw client instant (local midnight of the day the user picked); for those
 * the display zone is the best reading and is used instead.
 *
 * A timed event covers every display-zone day from its start to its end (the
 * end is exclusive, so a 22:00–00:00 event stays on one day).
 */

import { addDays, dayKeyIn } from "./zoned-time";

export interface DayKeyEvent {
  startTime: string;
  endTime: string;
  allDay: boolean;
}

/** No event is spread over more days than this (a malformed end cannot hang the page). */
export const MAX_SPAN_DAYS = 400;

const DAY_MS = 86_400_000;

function instant(value: string): number {
  return new Date(value).getTime();
}

/** True when the instant sits exactly on a UTC midnight (a D1 all-day boundary). */
function isUtcMidnight(ms: number): boolean {
  return ms % DAY_MS === 0;
}

/**
 * First day and EXCLUSIVE end day of an all-day event, as `YYYY-MM-DD`.
 * Null for an unreadable start.
 */
export function allDayRange(
  event: Pick<DayKeyEvent, "startTime" | "endTime">,
  timeZone: string,
): { first: string; endExclusive: string } | null {
  const start = instant(event.startTime);
  if (!Number.isFinite(start)) return null;
  let end = instant(event.endTime);
  const d1 = isUtcMidnight(start);
  const keyOf = (ms: number) =>
    d1 ? new Date(ms).toISOString().slice(0, 10) : dayKeyIn(new Date(ms), timeZone);
  const first = keyOf(start);
  if (!Number.isFinite(end) || end <= start) end = start + DAY_MS;
  let endExclusive = keyOf(end);
  // A D1 end that is not on a midnight (or a zone end mid-day) still covers its day.
  if (d1 ? !isUtcMidnight(end) : dayKeyIn(new Date(end - 1), timeZone) === endExclusive) {
    endExclusive = addDays(endExclusive, 1);
  }
  if (endExclusive <= first) endExclusive = addDays(first, 1);
  return { first, endExclusive };
}

/** Every day key an event covers, in order (capped at MAX_SPAN_DAYS). */
export function eventDayKeys(event: DayKeyEvent, timeZone: string): string[] {
  if (event.allDay) {
    const range = allDayRange(event, timeZone);
    if (!range) return [];
    return spanKeys(range.first, range.endExclusive);
  }
  const start = instant(event.startTime);
  if (!Number.isFinite(start)) return [];
  let end = instant(event.endTime);
  if (!Number.isFinite(end) || end < start) end = start;
  const first = dayKeyIn(new Date(start), timeZone);
  // End exclusive: an event ending at midnight does not touch the next day.
  const last = end > start ? dayKeyIn(new Date(end - 1), timeZone) : first;
  return spanKeys(first, addDays(last, 1));
}

/** True when an all-day event covers `dayKey` (D1 reading). */
export function allDayCovers(
  event: Pick<DayKeyEvent, "startTime" | "endTime">,
  dayKey: string,
  timeZone: string,
): boolean {
  const range = allDayRange(event, timeZone);
  return range !== null && range.first <= dayKey && dayKey < range.endExclusive;
}

/** The last day (inclusive) an all-day event covers; null when unreadable. */
export function allDayLastKey(
  event: Pick<DayKeyEvent, "startTime" | "endTime">,
  timeZone: string,
): string | null {
  const range = allDayRange(event, timeZone);
  return range ? addDays(range.endExclusive, -1) : null;
}

function spanKeys(first: string, endExclusive: string): string[] {
  const keys: string[] = [];
  let key = first;
  while (key < endExclusive && keys.length < MAX_SPAN_DAYS) {
    keys.push(key);
    key = addDays(key, 1);
  }
  return keys;
}

/**
 * Events grouped by every day they cover (legacy month, compact month, phone
 * agenda). Within a day: all-day first, then by start, then by id.
 */
export function groupEventsByDay<E extends DayKeyEvent & { id: string }>(
  events: readonly E[],
  timeZone: string,
): Map<string, E[]> {
  const map = new Map<string, E[]>();
  for (const event of events) {
    for (const key of eventDayKeys(event, timeZone)) {
      const list = map.get(key);
      if (list) list.push(event);
      else map.set(key, [event]);
    }
  }
  for (const list of map.values()) {
    list.sort(
      (a, b) =>
        Number(b.allDay) - Number(a.allDay) ||
        instant(a.startTime) - instant(b.startTime) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  }
  return map;
}

/** How many events touch each day (the Year view's busy dots). */
export function busyDayCounts(
  events: readonly DayKeyEvent[],
  timeZone: string,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const event of events) {
    for (const key of eventDayKeys(event, timeZone)) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
