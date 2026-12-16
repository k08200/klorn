/**
 * Calendar v2 (CALENDAR_V2) view model: which days a view shows, the instants
 * to fetch, how ‹ › move, and the default view per width (calendar.md §5.1).
 * Import-free apart from zoned-time, so the api package's vitest pins it.
 */

import { addDays, isDayKey, noonOfKey, weekdayOfKey, zonedInstant } from "./zoned-time";

export type CalendarViewKind = "day" | "3day" | "week" | "month" | "agenda";

export const CALENDAR_VIEWS: readonly CalendarViewKind[] = [
  "day",
  "3day",
  "week",
  "month",
  "agenda",
];

/** Below this width the rail is hidden and the default is the agenda (phone). */
export const PHONE_MAX = 600;
/** Below this width (and from PHONE_MAX) the default is 3-day. */
export const MEDIUM_MAX = 840;
/** Below this width Week shows Monday–Friday (founder default, README §2.1). */
export const WORK_WEEK_MAX = 1000;
/** From this width the rail is shown beside the grid. */
export const RAIL_MIN = 1200;

/** The view a fresh visit opens on, by the calendar area's width. */
export function defaultViewForWidth(width: number): CalendarViewKind {
  if (width < PHONE_MAX) return "agenda";
  if (width < MEDIUM_MAX) return "3day";
  return "week";
}

/** Week shows Monday–Friday below WORK_WEEK_MAX (a 7-column grid would be too tight). */
export function workWeekForWidth(width: number): boolean {
  return width < WORK_WEEK_MAX;
}

/** Monday of the week holding `dayKey` (ISO weeks, as the redesign's wireframes). */
export function weekStartKey(dayKey: string): string {
  const weekday = weekdayOfKey(dayKey); // 0 = Sunday
  return addDays(dayKey, -((weekday + 6) % 7));
}

/** First day of the month holding `dayKey`. */
export function monthStartKey(dayKey: string): string {
  return `${dayKey.slice(0, 7)}-01`;
}

/** The days a view shows, in order. */
export function visibleDays(view: CalendarViewKind, anchor: string, workWeek = false): string[] {
  if (!isDayKey(anchor)) return [];
  switch (view) {
    case "day":
      return [anchor];
    case "3day":
      return [0, 1, 2].map((i) => addDays(anchor, i));
    case "agenda":
      return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(anchor, i));
    case "week": {
      const start = weekStartKey(anchor);
      return Array.from({ length: workWeek ? 5 : 7 }, (_, i) => addDays(start, i));
    }
    case "month": {
      // Six Monday-first weeks from the week holding the 1st: every month fits.
      const start = weekStartKey(monthStartKey(anchor));
      return Array.from({ length: 42 }, (_, i) => addDays(start, i));
    }
  }
}

/** The instants to fetch for `days`: local midnight of the first to local midnight after the last. */
export function rangeForDays(
  days: readonly string[],
  timeZone: string,
): { start: Date; end: Date } {
  const first = days[0];
  const last = days[days.length - 1];
  return {
    start: zonedInstant(first, 0, timeZone),
    end: zonedInstant(addDays(last, 1), 0, timeZone),
  };
}

/** Where ‹ (−1) and › (+1) move the anchor. */
export function shiftAnchor(view: CalendarViewKind, anchor: string, direction: 1 | -1): string {
  switch (view) {
    case "day":
      return addDays(anchor, direction);
    case "3day":
      return addDays(anchor, 3 * direction);
    case "week":
    case "agenda":
      return addDays(anchor, 7 * direction);
    case "month": {
      const year = Number(anchor.slice(0, 4));
      const month = Number(anchor.slice(5, 7)) - 1 + direction;
      const d = new Date(Date.UTC(year, month, 1, 12));
      return d.toISOString().slice(0, 10);
    }
  }
}

/**
 * The header's range label in `locale`: "December 2026" for a month,
 * "Tue, Dec 15, 2026" for a day, "Dec 14 – 20, 2026" for a span.
 */
export function rangeTitle(
  view: CalendarViewKind,
  days: readonly string[],
  locale: string,
): string {
  if (days.length === 0) return "";
  if (view === "month") {
    // The 15th of the anchor month sits in the middle of the 6-week grid.
    const mid = days[15] ?? days[0];
    return new Intl.DateTimeFormat(locale, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(noonOfKey(mid));
  }
  if (days.length === 1) {
    return new Intl.DateTimeFormat(locale, {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    }).format(noonOfKey(days[0]));
  }
  const format = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  const first = noonOfKey(days[0]);
  const last = noonOfKey(days[days.length - 1]);
  const ranged = format as Intl.DateTimeFormat & {
    formatRange?: (a: Date, b: Date) => string;
  };
  return typeof ranged.formatRange === "function"
    ? ranged.formatRange(first, last)
    : `${format.format(first)} – ${format.format(last)}`;
}

/** True when `dayKey` is one of the days shown (Today button state, "today" column). */
export function viewHoldsDay(days: readonly string[], dayKey: string): boolean {
  return days.includes(dayKey);
}

/** The keyboard shortcut → view map (calendar.md §7: d w m a, x = 3-day; 1 2 3 5 Google's). */
export const VIEW_KEYS: Readonly<Record<string, CalendarViewKind>> = {
  d: "day",
  "1": "day",
  w: "week",
  "2": "week",
  m: "month",
  "3": "month",
  a: "agenda",
  "5": "agenda",
  x: "3day",
};
