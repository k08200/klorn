/**
 * The day and week time grid — the pure half: where each timed event sits in
 * its day's column and how overlapping ones share it (the web's
 * components/calendar/time-grid/layout.ts), plus where the grid opens.
 * grid-model.test.ts pins it.
 */
import type { CalendarEventWire } from "../../api/wire";
import { type DayKey, dayKeyOf, eventsOnDay, wallTime } from "./model";

/** What fills the calendar under its week strip. */
export type CalendarMode = "list" | "day" | "week";

export const CALENDAR_MODES: readonly CalendarMode[] = ["list", "day", "week"];

export function isCalendarMode(value: unknown): value is CalendarMode {
  return CALENDAR_MODES.some((mode) => mode === value);
}

export const MINUTES_PER_DAY = 1440;
/** The shortest block drawn: half an hour stays tall enough to tap. */
export const MIN_BLOCK_MINUTES = 30;

export interface GridBlock {
  event: CalendarEventWire;
  /** Minutes from midnight on the wall clock, and how many are drawn. */
  top: number;
  height: number;
  /** 0-based lane inside its overlapping group, and how many the group needs. */
  column: number;
  columns: number;
  /** The first event it really overlaps (not only as drawn). */
  overlaps: CalendarEventWire | null;
}

interface Segment {
  event: CalendarEventWire;
  start: number;
  end: number;
  from: number;
  to: number;
}

function wallMinutes(at: number, timeZone: string): number {
  const [hour = 0, minute = 0] = wallTime(new Date(at), timeZone).split(":").map(Number);
  return hour * 60 + minute;
}

/** The part of a timed event on `day`; null when none of it is. */
function segmentOn(event: CalendarEventWire, day: DayKey, timeZone: string): Segment | null {
  if (event.allDay) return null;
  const from = Date.parse(event.startTime);
  const to = Math.max(from, Date.parse(event.endTime));
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  const firstDay = dayKeyOf(new Date(from), timeZone);
  // An event that ends at midnight is not on the day after.
  const lastDay = dayKeyOf(new Date(Math.max(from, to - 1)), timeZone);
  if (day < firstDay || day > lastDay) return null;
  const start = day === firstDay ? wallMinutes(from, timeZone) : 0;
  let end = MINUTES_PER_DAY;
  if (day === lastDay && dayKeyOf(new Date(to), timeZone) === day) end = wallMinutes(to, timeZone);
  // Clocks went back during the event: draw how long it lasts.
  if (end < start) end = Math.min(MINUTES_PER_DAY, start + (to - from) / 60_000);
  return { event, start, end, from, to };
}

/** One day's timed events, laid out. */
export function layoutDay(
  events: readonly CalendarEventWire[],
  day: DayKey,
  timeZone: string,
): GridBlock[] {
  const segments = events
    .map((event) => segmentOn(event, day, timeZone))
    .filter((s): s is Segment => s !== null)
    .map((s) => {
      // A late, short event is pulled up so its block still fits the day.
      const top = Math.min(s.start, MINUTES_PER_DAY - MIN_BLOCK_MINUTES);
      return { ...s, top, bottom: Math.max(s.end, top + MIN_BLOCK_MINUTES) };
    })
    .sort((a, b) => a.top - b.top || b.bottom - a.bottom || (a.event.id < b.event.id ? -1 : 1));

  const out: GridBlock[] = [];
  let group: Array<{ segment: (typeof segments)[number]; column: number }> = [];
  let laneEnds: number[] = [];
  const flush = () => {
    for (const { segment, column } of group) {
      const other = group.find(
        ({ segment: o }) => o !== segment && o.from < segment.to && segment.from < o.to,
      );
      out.push({
        event: segment.event,
        top: segment.top,
        height: segment.bottom - segment.top,
        column,
        columns: laneEnds.length,
        overlaps: other?.segment.event ?? null,
      });
    }
    group = [];
    laneEnds = [];
  };
  for (const segment of segments) {
    if (group.length > 0 && segment.top >= Math.max(...laneEnds)) flush();
    const free = laneEnds.findIndex((end) => end <= segment.top);
    const column = free === -1 ? laneEnds.length : free;
    laneEnds[column] = segment.bottom;
    group.push({ segment, column });
  }
  flush();
  return out;
}

export function allDayOn(
  events: readonly CalendarEventWire[],
  day: DayKey,
  timeZone: string,
): CalendarEventWire[] {
  return eventsOnDay(events, day, timeZone).filter((e) => e.allDay);
}

/** Minutes from midnight to now; null when now is on another day. */
export function nowMinutesOn(now: Date, day: DayKey, timeZone: string): number | null {
  return dayKeyOf(now, timeZone) === day ? wallMinutes(now.getTime(), timeZone) : null;
}

/** The hour the grid opens at: an hour before now, else before the first event, else 08:00. */
export function openingHour(
  blocks: ReadonlyArray<readonly GridBlock[]>,
  nowMinutes: number | null,
): number {
  const tops = blocks.flat().map((b) => b.top);
  const at = nowMinutes ?? (tops.length > 0 ? Math.min(...tops) : 9 * 60);
  return Math.max(0, Math.floor(at / 60) - 1);
}
