/**
 * Calendar v2 (CALENDAR_V2) view model: which days a view shows, the instants
 * to fetch, how ‹ › move, and the default view per width (calendar.md §5.1).
 * Import-free apart from zoned-time, so the api package's vitest pins it.
 */

import { addDays, isDayKey, noonOfKey, weekdayOfKey, zonedInstant } from "./zoned-time";

export type CalendarViewKind = "day" | "3day" | "week" | "month" | "year" | "agenda";

/** The views in segment order: Day · (3 days) · Week · Month · Year · Schedule (R12). */
export const CALENDAR_VIEWS: readonly CalendarViewKind[] = [
  "day",
  "3day",
  "week",
  "month",
  "year",
  "agenda",
];

/**
 * The segments the header offers at `width`: 3 days only on a narrow calendar
 * (or while it is the current view, so the control always shows the value).
 */
export function segmentViews(width: number, current: CalendarViewKind): CalendarViewKind[] {
  return CALENDAR_VIEWS.filter((v) => v !== "3day" || width < MEDIUM_MAX || current === "3day");
}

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

/**
 * Where the view the user picked is kept, per device (#2115). A phone-width
 * calendar has its own slot: Month picked on a wide window must not decide
 * what a narrow one opens on.
 */
export function viewStorageKey(width: number): string {
  return width < PHONE_MAX ? "klorn.calendar.view.phone" : "klorn.calendar.view";
}

/** The view a visit opens on: the stored pick while `width` offers it, else the default. */
export function openingView(stored: string | null, width: number): CalendarViewKind {
  const fallback = defaultViewForWidth(width);
  return segmentViews(width, fallback).find((view) => view === stored) ?? fallback;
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

/** First day of the year holding `dayKey`. */
export function yearStartKey(dayKey: string): string {
  return `${dayKey.slice(0, 4)}-01-01`;
}

/** Every day of the year holding `dayKey`, Jan 1 … Dec 31. */
export function yearDays(dayKey: string): string[] {
  const start = yearStartKey(dayKey);
  const nextYear = `${String(Number(dayKey.slice(0, 4)) + 1).padStart(4, "0")}-01-01`;
  const days: string[] = [];
  for (let d = start; d < nextYear; d = addDays(d, 1)) days.push(d);
  return days;
}

/** A mini month of the Year view: its 1st and its Monday-first weeks (null = padding). */
export interface MiniMonthGrid {
  monthKey: string;
  weeks: Array<Array<string | null>>;
}

/** The 12 mini months of the year holding `dayKey` (Monday-first, as the Month view). */
export function yearMonths(dayKey: string): MiniMonthGrid[] {
  const year = dayKey.slice(0, 4);
  return Array.from({ length: 12 }, (_, i) => {
    const monthKey = `${year}-${String(i + 1).padStart(2, "0")}-01`;
    const lead = (weekdayOfKey(monthKey) + 6) % 7;
    const cells: Array<string | null> = Array.from({ length: lead }, () => null);
    for (let d = monthKey; d.slice(0, 7) === monthKey.slice(0, 7); d = addDays(d, 1)) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    const weeks: Array<Array<string | null>> = [];
    for (let w = 0; w < cells.length; w += 7) weeks.push(cells.slice(w, w + 7));
    return { monthKey, weeks };
  });
}

/**
 * The days a view shows, in order. `rolling`: the week begins on the anchor
 * (PEOPLE_HOME opens it on today), not on its Monday.
 */
export function visibleDays(
  view: CalendarViewKind,
  anchor: string,
  workWeek = false,
  rolling = false,
): string[] {
  if (!isDayKey(anchor)) return [];
  switch (view) {
    case "day":
      return [anchor];
    case "3day":
      return [0, 1, 2].map((i) => addDays(anchor, i));
    case "agenda":
      return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(anchor, i));
    case "week": {
      const start = rolling ? anchor : weekStartKey(anchor);
      return Array.from({ length: workWeek ? 5 : 7 }, (_, i) => addDays(start, i));
    }
    case "month": {
      // Six Monday-first weeks from the week holding the 1st: every month fits.
      const start = weekStartKey(monthStartKey(anchor));
      return Array.from({ length: 42 }, (_, i) => addDays(start, i));
    }
    case "year":
      return yearDays(anchor);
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
    case "year": {
      // Same month and day a year on; Feb 29 falls back to Feb 28.
      const year = Number(anchor.slice(0, 4)) + direction;
      const month = Number(anchor.slice(5, 7)) - 1;
      const day = Number(anchor.slice(8, 10));
      const lastDay = new Date(Date.UTC(year, month + 1, 0, 12)).getUTCDate();
      const d = new Date(Date.UTC(year, month, Math.min(day, lastDay), 12));
      d.setUTCFullYear(year);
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
  if (view === "year") {
    return new Intl.DateTimeFormat(locale, { year: "numeric", timeZone: "UTC" }).format(
      noonOfKey(days[0]),
    );
  }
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

/** The keyboard shortcut → view map (calendar.md §7: d w m y a, x = 3-day; 1 2 3 5 6 Google's). */
export const VIEW_KEYS: Readonly<Record<string, CalendarViewKind>> = {
  d: "day",
  "1": "day",
  w: "week",
  "2": "week",
  m: "month",
  "3": "month",
  y: "year",
  "6": "year",
  a: "agenda",
  "5": "agenda",
  x: "3day",
};
