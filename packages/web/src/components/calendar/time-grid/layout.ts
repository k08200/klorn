/**
 * Time-grid layout (calendar.md §6 TimeGrid): where each timed event sits in a
 * day column, and how overlapping events share the column. Pure and
 * deterministic (no LLM, no DOM), pinned by the api package's vitest.
 *
 * Overlap layout: events are cut to the day, sorted by start (longer first on
 * a tie), and grouped into clusters of transitively overlapping events. In a
 * cluster each event takes the first column whose last event has ended; the
 * cluster's width is split into as many columns as it needed. An event that
 * overlaps another is flagged so the block can show ⚠ (colour is never the
 * only signal, WCAG 1.4.1).
 */

import { addDays, dayKeyIn, minutesIn, zonedInstant } from "../zoned-time";

export const MINUTES_PER_DAY = 1440;

export interface GridEventInput {
  id: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
}

export interface PositionedEvent<E extends GridEventInput = GridEventInput> {
  event: E;
  dayKey: string;
  /** Minutes from local midnight where the block starts in this column. */
  top: number;
  /** Minutes the block covers in this column (at least MIN_BLOCK_MINUTES). */
  height: number;
  /** 0-based column inside its overlap cluster. */
  column: number;
  /** How many columns the cluster needed. */
  columns: number;
  /** Started on an earlier day / runs on into a later day. */
  continuesBefore: boolean;
  continuesAfter: boolean;
  /** Overlaps at least one other timed event of the day. */
  overlaps: boolean;
  /** The ids of the events it overlaps (for the block's accessible name). */
  overlapsWith: string[];
}

/** A block is never drawn shorter than 15 minutes (a zero-length event still shows). */
export const MIN_BLOCK_MINUTES = 15;

interface Segment<E extends GridEventInput> {
  event: E;
  start: number;
  end: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

function instant(value: string): number {
  return new Date(value).getTime();
}

/** The part of a timed event inside local day `dayKey`, in minutes; null when none. */
export function segmentForDay<E extends GridEventInput>(
  event: E,
  dayKey: string,
  timeZone: string,
): Segment<E> | null {
  if (event.allDay) return null;
  const start = instant(event.startTime);
  let end = instant(event.endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (end < start) end = start;
  const dayStart = zonedInstant(dayKey, 0, timeZone).getTime();
  const dayEnd = zonedInstant(addDays(dayKey, 1), 0, timeZone).getTime();
  // A zero-length event belongs to the day it starts on.
  const inside =
    end === start ? start >= dayStart && start < dayEnd : start < dayEnd && end > dayStart;
  if (!inside) return null;
  const from = Math.max(start, dayStart);
  const to = Math.min(end, dayEnd);
  const dayLength = (dayEnd - dayStart) / 60_000;
  return {
    event,
    start: from === dayStart ? 0 : minutesIn(new Date(from), timeZone),
    end: to === dayEnd ? dayLength : minutesIn(new Date(from), timeZone) + (to - from) / 60_000,
    continuesBefore: start < dayStart,
    continuesAfter: end > dayEnd,
  };
}

/** Lay out one day's timed events. All-day events are left out (see allDayEventsFor). */
export function layoutDay<E extends GridEventInput>(
  events: readonly E[],
  dayKey: string,
  timeZone: string,
): PositionedEvent<E>[] {
  const segments = events
    .map((event) => segmentForDay(event, dayKey, timeZone))
    .filter((s): s is Segment<E> => s !== null)
    .sort((a, b) => a.start - b.start || b.end - b.start - (a.end - a.start) || cmp(a, b));

  const out: PositionedEvent<E>[] = [];
  let cluster: Array<{ seg: Segment<E>; column: number }> = [];
  let clusterEnd = -1;
  let columnEnds: number[] = [];

  const flush = () => {
    const columns = Math.max(1, columnEnds.length);
    for (const { seg, column } of cluster) {
      const others = cluster.filter(
        (o) => o.seg !== seg && overlapsMinutes(o.seg.start, o.seg.end, seg.start, seg.end),
      );
      out.push({
        event: seg.event,
        dayKey,
        top: seg.start,
        height: Math.max(MIN_BLOCK_MINUTES, seg.end - seg.start),
        column,
        columns,
        continuesBefore: seg.continuesBefore,
        continuesAfter: seg.continuesAfter,
        overlaps: others.length > 0,
        overlapsWith: others.map((o) => o.seg.event.id),
      });
    }
    cluster = [];
    columnEnds = [];
    clusterEnd = -1;
  };

  for (const seg of segments) {
    // Visual end: a short event still occupies its drawn height.
    const drawnEnd = Math.max(seg.end, seg.start + MIN_BLOCK_MINUTES);
    if (cluster.length > 0 && seg.start >= clusterEnd) flush();
    let column = columnEnds.findIndex((end) => end <= seg.start);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(drawnEnd);
    } else {
      columnEnds[column] = drawnEnd;
    }
    cluster.push({ seg, column });
    clusterEnd = Math.max(clusterEnd, drawnEnd);
  }
  if (cluster.length > 0) flush();
  return out;
}

/** Real (not drawn) overlap: back-to-back meetings do not overlap. */
function overlapsMinutes(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  if (aStart === aEnd) return aStart >= bStart && aStart < bEnd;
  if (bStart === bEnd) return bStart >= aStart && bStart < aEnd;
  return aStart < bEnd && bStart < aEnd;
}

function cmp<E extends GridEventInput>(a: Segment<E>, b: Segment<E>): number {
  return a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0;
}

/** Lay out every shown day. */
export function layoutDays<E extends GridEventInput>(
  events: readonly E[],
  days: readonly string[],
  timeZone: string,
): Map<string, PositionedEvent<E>[]> {
  const map = new Map<string, PositionedEvent<E>[]>();
  for (const day of days) map.set(day, layoutDay(events, day, timeZone));
  return map;
}

/**
 * All-day events that cover `dayKey`. An all-day event is stored from local
 * midnight to the next local midnight (end exclusive), so its days are read
 * in the display zone like everything else.
 */
export function allDayEventsFor<E extends GridEventInput>(
  events: readonly E[],
  dayKey: string,
  timeZone: string,
): E[] {
  return events.filter((event) => {
    if (!event.allDay) return false;
    const startKey = dayKeyIn(new Date(event.startTime), timeZone);
    const endInstant = new Date(Math.max(instant(event.startTime), instant(event.endTime) - 1));
    const endKey = dayKeyIn(endInstant, timeZone);
    return startKey <= dayKey && dayKey <= endKey;
  });
}

/** Events (timed or all-day) that touch `dayKey`, in start order: the agenda and the month cells. */
export function eventsOnDay<E extends GridEventInput>(
  events: readonly E[],
  dayKey: string,
  timeZone: string,
): E[] {
  const allDay = allDayEventsFor(events, dayKey, timeZone);
  const timed = events.filter((e) => segmentForDay(e, dayKey, timeZone) !== null);
  return [
    ...allDay,
    ...timed.sort((a, b) => instant(a.startTime) - instant(b.startTime) || (a.id < b.id ? -1 : 1)),
  ];
}

/** Minutes from local midnight of `dayKey` to `now`; null when `now` is not on that day. */
export function nowMinutes(now: Date, dayKey: string, timeZone: string): number | null {
  return dayKeyIn(now, timeZone) === dayKey ? minutesIn(now, timeZone) : null;
}

/** How many timed events of the shown days overlap another (the header's "2 overlaps"). */
export function overlapCount(layout: ReadonlyMap<string, readonly PositionedEvent[]>): number {
  const ids = new Set<string>();
  for (const day of layout.values()) {
    for (const p of day) if (p.overlaps) ids.add(p.event.id);
  }
  return ids.size;
}

/**
 * The slot a pointer or keyboard picks in a column: `minutes` rounded down to
 * `step`, clamped so a `length`-minute event fits before midnight.
 */
export function snapSlot(minutes: number, step = 30, length = 30): number {
  const snapped = Math.floor(Math.max(0, minutes) / step) * step;
  return Math.min(snapped, MINUTES_PER_DAY - length);
}
