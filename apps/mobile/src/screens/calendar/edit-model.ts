/**
 * Editing an event the calendar already holds (PATCH /api/calendar/:id): the
 * event as a form, and the form as the fields that changed. Unlike a new event
 * it has an end date, so an event that runs over midnight or for several days
 * keeps its length. Guests are not part of it: the app cannot see them.
 */
import type { CalendarEventWire } from "../../api/wire";
import {
  addDays,
  allDayRange,
  type DayKey,
  dayKeyOf,
  eventDayKey,
  isDayKey,
  wallTime,
  zonedInstant,
} from "./model";

export interface EventEditForm {
  title: string;
  day: DayKey;
  start: string;
  /** The last day the event covers (inclusive, also for an all-day one). */
  endDay: DayKey;
  end: string;
  allDay: boolean;
  location: string;
}

/** Only what changed; an absent field is left as the calendar has it. */
export interface EventPatch {
  title?: string;
  location?: string | null;
  startTime?: string;
  endTime?: string;
  allDay?: boolean;
}

export type EditProblem = "title" | "time";

const HHMM = /^\d{2}:\d{2}$/;
const DAY_MS = 86_400_000;

/** The last day an event covers; one ending at midnight does not reach into that day. */
export function eventEndDay(event: CalendarEventWire, timeZone: string): DayKey {
  const first = eventDayKey(event, timeZone);
  if (event.allDay) {
    const range = allDayRange(event, timeZone);
    return range ? addDays(range.endExclusive, -1) : first;
  }
  const last = dayKeyOf(new Date(Date.parse(event.endTime) - 1), timeZone);
  return last > first ? last : first;
}

export function editFormOf(event: CalendarEventWire, timeZone: string): EventEditForm {
  const base = { title: event.title, allDay: event.allDay, location: event.location ?? "" };
  const day = eventDayKey(event, timeZone);
  if (event.allDay) {
    // Times to start from if it is switched to a timed event.
    return { ...base, day, endDay: eventEndDay(event, timeZone), start: "10:00", end: "11:00" };
  }
  const end = new Date(event.endTime);
  return {
    ...base,
    day,
    start: wallTime(new Date(event.startTime), timeZone),
    // The real date of the end, so 22:00–00:00 reads as ending the next day.
    endDay: dayKeyOf(end, timeZone),
    end: wallTime(end, timeZone),
  };
}

/** A new start day takes the end along, so the event keeps its length in days. */
export function moveStartDay(form: EventEditForm, day: DayKey): EventEditForm {
  if (!isDayKey(day) || !isDayKey(form.day) || !isDayKey(form.endDay)) return { ...form, day };
  const days = Math.round((Date.parse(day) - Date.parse(form.day)) / DAY_MS);
  return { ...form, day, endDay: addDays(form.endDay, days) };
}

/**
 * The change to send. Times go together and only when one of them was edited,
 * so a new title never rewrites the event's times. All-day dates are on the
 * wire as dates with an exclusive end, as for a new event.
 */
export function patchOf(
  before: EventEditForm,
  form: EventEditForm,
  timeZone: string,
): { patch: EventPatch; problem: null } | { patch: null; problem: EditProblem } {
  const title = form.title.trim();
  const titleChanged = form.title !== before.title;
  if (titleChanged && (!title || title.length > 300)) return { patch: null, problem: "title" };
  const patch: EventPatch = {};
  if (titleChanged) patch.title = title;
  const location = form.location.trim();
  if (location !== before.location.trim()) patch.location = location || null;

  const timesChanged =
    form.allDay !== before.allDay ||
    form.day !== before.day ||
    form.endDay !== before.endDay ||
    (!form.allDay && (form.start !== before.start || form.end !== before.end));
  if (!timesChanged) return { patch, problem: null };

  const wrong = { patch: null, problem: "time" } as const;
  if (!isDayKey(form.day) || !isDayKey(form.endDay)) return wrong;
  if (form.allDay) {
    if (form.endDay < form.day) return wrong;
    patch.startTime = form.day;
    patch.endTime = addDays(form.endDay, 1);
  } else {
    if (!HHMM.test(form.start) || !HHMM.test(form.end)) return wrong;
    const start = zonedInstant(form.day, form.start, timeZone);
    const end = zonedInstant(form.endDay, form.end, timeZone);
    if (end.getTime() <= start.getTime()) return wrong;
    patch.startTime = start.toISOString();
    patch.endTime = end.toISOString();
  }
  if (form.allDay !== before.allDay) patch.allDay = form.allDay;
  return { patch, problem: null };
}
