/**
 * Calendar — the pure half: day keys in the user's zone, the week strip, the
 * agenda of one day across every connected calendar, the source legend,
 * conflicts, the current-time line, and the new-event draft. No React, no DOM
 * (model.test.ts pins it).
 */
import type { InboxPurpose } from "@klorn/contract";
import { isEntitlementRefusal } from "../../api/client";
import type { CalendarEventWire, EventDraftWire } from "../../api/wire";
import type { MessageKey, Params } from "../../i18n";

/** "2026-10-16" — a calendar day in the user's zone. */
export type DayKey = string;

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDayKey(value: unknown): value is DayKey {
  if (typeof value !== "string") return false;
  const m = DAY_KEY.exec(value);
  if (!m) return false;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.toISOString().slice(0, 10) === value;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Making a formatter costs far more than using one, and the grids need hundreds of dates. */
export function formatter(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let made = formatters.get(key);
  if (!made) {
    made = new Intl.DateTimeFormat(locale, options);
    formatters.set(key, made);
  }
  return made;
}

function parts(date: Date, timeZone: string) {
  const fmt = formatter("en-CA", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(date);
  const v = (type: string) => Number(fmt.find((p) => p.type === type)?.value);
  return {
    year: v("year"),
    month: v("month"),
    day: v("day"),
    hour: v("hour"),
    minute: v("minute"),
    second: v("second"),
  };
}

export function dayKeyOf(date: Date, timeZone: string): DayKey {
  const p = parts(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

function keyToUtc(key: DayKey): number {
  const m = DAY_KEY.exec(key);
  if (!m) return Number.NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function addDays(key: DayKey, days: number): DayKey {
  return new Date(keyToUtc(key) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(key: DayKey): number {
  return new Date(keyToUtc(key)).getUTCDay();
}

function offsetMs(date: Date, timeZone: string): number {
  const p = parts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant a wall-clock time on `key` happens in the zone ("09:30" → Date). */
export function zonedInstant(key: DayKey, hhmm: string, timeZone: string): Date {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  const wall = keyToUtc(key) + (h * 60 + m) * 60_000;
  const first = wall - offsetMs(new Date(wall), timeZone);
  return new Date(wall - offsetMs(new Date(first), timeZone));
}

/** Local midnight of the day (DST-safe). */
export function dayStart(key: DayKey, timeZone: string): Date {
  return zonedInstant(key, "00:00", timeZone);
}

/** "HH:MM" of an instant in the zone. */
export function wallTime(date: Date, timeZone: string): string {
  const p = parts(date, timeZone);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
}

/** Monday-first everywhere but English (Sunday-first), as the artboard's 월…일. */
export function weekStartsOn(intlTag: string): 0 | 1 {
  return intlTag.startsWith("en") ? 0 : 1;
}

/** The seven days of the week that holds `key`. */
export function weekOf(key: DayKey, firstDay: 0 | 1): DayKey[] {
  const back = (weekdayOf(key) - firstDay + 7) % 7;
  const start = addDays(key, -back);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** The first day of the month that holds `key`. */
export function monthStart(key: DayKey): DayKey {
  return `${key.slice(0, 8)}01`;
}

/** The same day `months` months away, clamped to that month's last day (Jan 31 + 1 → Feb 28/29). */
export function addMonths(key: DayKey, months: number): DayKey {
  const m = DAY_KEY.exec(key);
  if (!m) return key;
  const total = Number(m[1]) * 12 + (Number(m[2]) - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const day = Math.min(Number(m[3]), last);
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Whether two days are in the same calendar month. */
export function sameMonth(a: DayKey, b: DayKey): boolean {
  return a.slice(0, 7) === b.slice(0, 7);
}

/** The first days of the twelve months of the year that holds `key`. */
export function yearMonths(key: DayKey): DayKey[] {
  return Array.from(
    { length: 12 },
    (_, i) => `${key.slice(0, 4)}-${String(i + 1).padStart(2, "0")}-01`,
  );
}

/** The month grid: six whole weeks (42 days) from the week that holds the 1st. */
export function monthGridOf(key: DayKey, firstDay: 0 | 1): DayKey[] {
  const start = weekOf(monthStart(key), firstDay)[0] ?? monthStart(key);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** The instants the week's events are read for: [first day's midnight, the day after the last). */
export function weekRange(days: readonly DayKey[], timeZone: string): { start: Date; end: Date } {
  const first = days[0] ?? dayKeyOf(new Date(), timeZone);
  const last = days[days.length - 1] ?? first;
  return { start: dayStart(first, timeZone), end: dayStart(addDays(last, 1), timeZone) };
}

function startOf(e: CalendarEventWire): number {
  return Date.parse(e.startTime);
}

function endOf(e: CalendarEventWire): number {
  return Date.parse(e.endTime);
}

function valid(e: CalendarEventWire): boolean {
  return Number.isFinite(startOf(e)) && Number.isFinite(endOf(e));
}

const DAY_MS = 86_400_000;

/**
 * First day and EXCLUSIVE end day of an all-day event (calendar plan
 * 2026-12-18, D1; the web's components/calendar/day-keys.ts allDayRange).
 * The API stores an all-day event at UTC midnight of its date, end at UTC
 * midnight of the day after, so its days are the UTC dates: "Jun 1" is Jun 1
 * in Seoul and in Los Angeles alike. A legacy row whose start is not on a UTC
 * midnight was written as a local-midnight instant; the zone reads that one.
 * A date-only value ("2027-06-01") parses as UTC midnight, so it reads the same.
 */
export function allDayRange(
  event: { startTime: string; endTime: string },
  timeZone: string,
): { first: DayKey; endExclusive: DayKey } | null {
  const start = Date.parse(event.startTime);
  if (!Number.isFinite(start)) return null;
  let end = Date.parse(event.endTime);
  const d1 = start % DAY_MS === 0;
  const keyOf = (ms: number) =>
    d1 ? new Date(ms).toISOString().slice(0, 10) : dayKeyOf(new Date(ms), timeZone);
  const first = keyOf(start);
  if (!Number.isFinite(end) || end <= start) end = start + DAY_MS;
  let endExclusive = keyOf(end);
  // An end that is not on a day boundary still covers its day.
  if (d1 ? end % DAY_MS !== 0 : dayKeyOf(new Date(end - 1), timeZone) === endExclusive) {
    endExclusive = addDays(endExclusive, 1);
  }
  if (endExclusive <= first) endExclusive = addDays(first, 1);
  return { first, endExclusive };
}

/** The day an event is shown under: an all-day one's first date (D1), else its start in the zone. */
export function eventDayKey(
  event: { startTime: string; endTime: string; allDay?: boolean },
  timeZone: string,
): DayKey {
  if (event.allDay) {
    const range = allDayRange(event, timeZone);
    if (range) return range.first;
  }
  return dayKeyOf(new Date(event.startTime), timeZone);
}

/** The first and last day an event is on; one that ends at midnight is not on the day after. */
export function daysOfEvent(
  event: { startTime: string; endTime: string; allDay?: boolean },
  timeZone: string,
): { first: DayKey; last: DayKey } | null {
  if (event.allDay) {
    const range = allDayRange(event, timeZone);
    return range && { first: range.first, last: addDays(range.endExclusive, -1) };
  }
  const start = Date.parse(event.startTime);
  const end = Date.parse(event.endTime);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return {
    first: dayKeyOf(new Date(start), timeZone),
    last: dayKeyOf(new Date(Math.max(start, end - 1)), timeZone),
  };
}

/**
 * The day's agenda: all-day events first, then timed ones by start. An event
 * is on every day it covers, so one that runs past midnight is on both.
 */
export function eventsOnDay(
  events: readonly CalendarEventWire[],
  key: DayKey,
  timeZone: string,
): CalendarEventWire[] {
  return events
    .filter(valid)
    .filter((e) => {
      const days = daysOfEvent(e, timeZone);
      return days !== null && days.first <= key && key <= days.last;
    })
    .sort(
      (a, b) =>
        Number(b.allDay) - Number(a.allDay) || startOf(a) - startOf(b) || endOf(a) - endOf(b),
    );
}

/** Which days of the week have anything on them (the strip's dots). */
export function busyDays(
  events: readonly CalendarEventWire[],
  days: readonly DayKey[],
  timeZone: string,
): Set<DayKey> {
  return new Set(days.filter((d) => eventsOnDay(events, d, timeZone).length > 0));
}

/** The same for a whole year: one pass over the events, not one per day. */
export function busyDaysOfYear(
  events: readonly CalendarEventWire[],
  year: string,
  timeZone: string,
): Set<DayKey> {
  const busy = new Set<DayKey>();
  for (const e of events) {
    if (!valid(e)) continue;
    const days = daysOfEvent(e, timeZone);
    if (!days) continue;
    // Clipped to the year: an event can span many.
    const first = days.first < `${year}-01-01` ? `${year}-01-01` : days.first;
    for (let d = first; d <= days.last && d.startsWith(year); d = addDays(d, 1)) busy.add(d);
  }
  return busy;
}

export function isPast(e: CalendarEventWire, now: Date): boolean {
  return endOf(e) <= now.getTime();
}

/**
 * Where the current-time line goes on today's agenda: before the first timed
 * event that has not started yet (after everything when the day is done).
 * -1 when the line does not belong on this day.
 */
export function nowLineIndex(
  dayEvents: readonly CalendarEventWire[],
  key: DayKey,
  now: Date,
  timeZone: string,
): number {
  if (dayKeyOf(now, timeZone) !== key) return -1;
  const at = now.getTime();
  const index = dayEvents.findIndex((e) => !e.allDay && startOf(e) > at);
  return index === -1 ? dayEvents.length : index;
}

export interface Conflict {
  /** The event the other one overlaps. */
  with: CalendarEventWire;
}

/**
 * Overlapping timed events. The earlier one of each pair carries the conflict
 * (the artboard's chip on the 14:00 meeting, naming the 14:30 1:1); all-day
 * events never conflict.
 */
export function conflictsOf(dayEvents: readonly CalendarEventWire[]): Map<string, Conflict> {
  const timed = dayEvents.filter((e) => !e.allDay && valid(e));
  const out = new Map<string, Conflict>();
  for (let i = 0; i < timed.length; i++) {
    const a = timed[i];
    if (!a) continue;
    for (let j = i + 1; j < timed.length; j++) {
      const b = timed[j];
      if (!b) continue;
      if (startOf(b) >= endOf(a)) continue;
      if (startOf(a) < endOf(b) && !out.has(a.id)) out.set(a.id, { with: b });
    }
  }
  return out;
}

/** The first timed event that overlaps `id`, either way round (the detail's note). */
export function overlapOf(
  events: readonly CalendarEventWire[],
  id: string,
): CalendarEventWire | null {
  const self = events.find((e) => e.id === id);
  if (!self || self.allDay || !valid(self)) return null;
  return (
    events.find(
      (e) =>
        e.id !== id &&
        !e.allDay &&
        valid(e) &&
        startOf(e) < endOf(self) &&
        startOf(self) < endOf(e),
    ) ?? null
  );
}

// ── Sources ─────────────────────────────────────────────────────────────────

export interface CalendarSource {
  key: string;
  provider: string;
  /** null = the primary calendar (labelled from its account's purpose). */
  label: string | null;
  purpose: InboxPurpose | null;
}

/** The connected calendar an event came from: a linked account, else the primary one. */
export function sourceOf(
  e: CalendarEventWire,
  primaryPurpose: InboxPurpose | null,
): CalendarSource {
  const provider = e.provider ?? "GOOGLE";
  if (e.sourceAccountId) {
    return { key: e.sourceAccountId, provider, label: e.sourceLabel ?? null, purpose: null };
  }
  if (provider === "LOCAL" || provider === "GOOGLE") {
    return { key: "primary", provider: "GOOGLE", label: null, purpose: primaryPurpose };
  }
  return { key: `primary:${provider}`, provider, label: e.sourceLabel ?? null, purpose: null };
}

/** The legend: each source once, in the order its first event appears. */
export function legendOf(
  events: readonly CalendarEventWire[],
  primaryPurpose: InboxPurpose | null,
): CalendarSource[] {
  const seen = new Map<string, CalendarSource>();
  for (const e of [...events].sort((a, b) => startOf(a) - startOf(b))) {
    const source = sourceOf(e, primaryPurpose);
    if (!seen.has(source.key)) seen.set(source.key, source);
  }
  return [...seen.values()];
}

// ── Formatting ──────────────────────────────────────────────────────────────

/** "9:30" / "14:00" (24 h outside English), "9:30 AM" in English — the agenda's time column. */
export function agendaTime(date: Date, intlTag: string, timeZone: string): string {
  if (intlTag.startsWith("en")) {
    return formatter(intlTag, {
      hour: "numeric",
      minute: "2-digit",
      hourCycle: "h12",
      timeZone,
    }).format(date);
  }
  // Intl pads the hour in most 24-hour locales; the artboard reads "9:30".
  return wallTime(date, timeZone).replace(/^0(?=\d:)/, "");
}

/**
 * What the agenda's time column says of a timed event on `day`: its start and
 * end, on a later day only until when, or nothing when it fills that day.
 */
export function timesOn(
  event: CalendarEventWire,
  day: DayKey,
  timeZone: string,
): { from: Date | null; until: Date | null } {
  const days = daysOfEvent(event, timeZone);
  const from = new Date(event.startTime);
  const until = new Date(event.endTime);
  if (!days || days.first === day) return { from, until };
  return {
    from: null,
    until: days.last === day && dayKeyOf(until, timeZone) === day ? until : null,
  };
}

/** "10월" / "October" and "2026" for the large title. */
export function monthTitle(key: DayKey, intlTag: string): { month: string; year: string } {
  const date = new Date(keyToUtc(key));
  return {
    month: formatter(intlTag, { month: "long", timeZone: "UTC" }).format(date),
    year: formatter(intlTag, { year: "numeric", timeZone: "UTC" })
      .format(date)
      .replace(/[^\d]/g, ""),
  };
}

/** "목" / "Thu" — the strip's weekday initial. */
export function weekdayShort(key: DayKey, intlTag: string): string {
  return formatter(intlTag, { weekday: "short", timeZone: "UTC" })
    .format(new Date(keyToUtc(key)))
    .replace(/요일$/, "");
}

export function weekdayLong(key: DayKey, intlTag: string): string {
  return formatter(intlTag, { weekday: "long", timeZone: "UTC" }).format(new Date(keyToUtc(key)));
}

/** "10월 16일 목요일" — a day in words. */
export function dayLong(key: DayKey, intlTag: string): string {
  return formatter(intlTag, {
    month: "long",
    day: "numeric",
    weekday: "long",
    timeZone: "UTC",
  }).format(new Date(keyToUtc(key)));
}

export function dayOfMonth(key: DayKey): number {
  return Number(key.slice(8, 10));
}

/** "10월 21일 (수)" — the day part of a slot. */
export function slotDay(iso: string, intlTag: string, timeZone: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return formatter(intlTag, {
    weekday: "short",
    month: "long",
    day: "numeric",
    timeZone,
  }).format(date);
}

/**
 * An all-day draft's dates, "Sat, June 1" or "Sat, June 1 – Mon, June 3":
 * the D1/D2 dates, never shifted by the zone (allDayRange).
 */
export function allDayLabel(
  draft: { startTime: string; endTime: string },
  intlTag: string,
  timeZone: string,
): string {
  const range = allDayRange(draft, timeZone);
  if (!range) return draft.startTime;
  const fmt = (key: DayKey) => slotDay(`${key}T00:00:00Z`, intlTag, "UTC");
  const last = addDays(range.endExclusive, -1);
  return last === range.first ? fmt(range.first) : `${fmt(range.first)} – ${fmt(last)}`;
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * When a draft's reminder fires (the web's formatDraftReminder): a timed
 * event counts back from its start ("30 min before"); an all-day one from
 * 00:00 of its day, as Google does ("the day before at 09:00" for 900).
 */
export function reminderLabel(
  minutes: number,
  allDay: boolean,
  t: (key: MessageKey, params?: Params) => string,
): string {
  if (allDay) {
    const days = Math.ceil(minutes / 1440);
    const time = hhmm(days * 1440 - minutes);
    if (days === 0) return t("calendar.draft.remind.sameDayAt", { time });
    if (days === 1) return t("calendar.draft.remind.dayBeforeAt", { time });
    return t("calendar.draft.remind.daysBeforeAt", { n: days, time });
  }
  if (minutes === 0) return t("calendar.draft.remind.atStart");
  if (minutes % 1440 === 0) {
    return minutes === 1440
      ? t("calendar.draft.remind.dayBefore")
      : t("calendar.draft.remind.daysBefore", { n: minutes / 1440 });
  }
  if (minutes % 60 === 0) return t("calendar.draft.remind.hoursBefore", { n: minutes / 60 });
  return t("calendar.draft.remind.minutesBefore", { n: minutes });
}

/** "화 10월 21일 · 10:00–11:00" — a proposed slot or a draft's time. */
export function slotLabel(
  startIso: string,
  endIso: string,
  intlTag: string,
  timeZone: string,
): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return startIso;
  const day = slotDay(startIso, intlTag, timeZone);
  return `${day} · ${agendaTime(start, intlTag, timeZone)}–${agendaTime(end, intlTag, timeZone)}`;
}

// ── New event ───────────────────────────────────────────────────────────────

export interface EventForm {
  title: string;
  day: DayKey;
  start: string;
  end: string;
  allDay: boolean;
  location: string;
  /** Comma- or space-separated addresses; saving invites them. */
  attendees: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseAttendees(raw: string): { valid: string[]; invalid: string[] } {
  const items = raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const unique = [...new Set(items)];
  return {
    valid: unique.filter((a) => EMAIL.test(a)).slice(0, 20),
    invalid: unique.filter((a) => !EMAIL.test(a)),
  };
}

export type FormProblem = "title" | "time" | "attendees" | null;

/** The draft the confirm card shows and POST /api/calendar receives, or what is wrong. */
export function draftFromForm(
  form: EventForm,
  timeZone: string,
): { draft: EventDraftWire; problem: null } | { draft: null; problem: Exclude<FormProblem, null> } {
  const title = form.title.trim();
  if (!title || title.length > 300) return { draft: null, problem: "title" };
  const people = parseAttendees(form.attendees);
  if (people.invalid.length > 0) return { draft: null, problem: "attendees" };
  let start: Date;
  let end: Date;
  if (form.allDay) {
    // D2: an all-day event goes on the wire as its dates (end exclusive), so
    // the day the user picked is the day saved, whatever the zone.
    if (!isDayKey(form.day)) return { draft: null, problem: "time" };
    start = new Date(keyToUtc(form.day));
    end = new Date(keyToUtc(addDays(form.day, 1)));
  } else {
    if (!/^\d{2}:\d{2}$/.test(form.start) || !/^\d{2}:\d{2}$/.test(form.end)) {
      return { draft: null, problem: "time" };
    }
    start = zonedInstant(form.day, form.start, timeZone);
    end = zonedInstant(form.day, form.end, timeZone);
    if (end.getTime() <= start.getTime()) return { draft: null, problem: "time" };
  }
  return {
    problem: null,
    draft: {
      title,
      startTime: form.allDay ? form.day : start.toISOString(),
      endTime: form.allDay ? addDays(form.day, 1) : end.toISOString(),
      ...(form.location.trim() ? { location: form.location.trim() } : {}),
      ...(people.valid.length ? { attendees: people.valid } : {}),
      ...(form.allDay ? { allDay: true } : {}),
    },
  };
}

/** A sensible start for a new event on `day`: the next whole hour today, else 10:00. */
export function defaultFormFor(day: DayKey, now: Date, timeZone: string): EventForm {
  let start = "10:00";
  if (dayKeyOf(now, timeZone) === day) {
    const hour = Number(wallTime(now, timeZone).slice(0, 2)) + 1;
    if (hour <= 22) start = `${String(hour).padStart(2, "0")}:00`;
  }
  // The start is at most 22:00, so the hour after it is still the same day.
  const endHour = Number(start.slice(0, 2)) + 1;
  return {
    title: "",
    day,
    start,
    end: `${String(endHour).padStart(2, "0")}:00`,
    allDay: false,
    location: "",
    attendees: "",
  };
}

/** A draft (from the assistant, a free slot or the parser) back into the form. */
export function formFromDraft(
  draft: Partial<EventDraftWire>,
  fallback: EventForm,
  timeZone: string,
): EventForm {
  const start = draft.startTime ? new Date(draft.startTime) : null;
  const end = draft.endTime ? new Date(draft.endTime) : null;
  const okStart = start && Number.isFinite(start.getTime()) ? start : null;
  const okEnd = end && Number.isFinite(end.getTime()) ? end : null;
  const allDayFirst =
    draft.allDay && draft.startTime && draft.endTime
      ? allDayRange({ startTime: draft.startTime, endTime: draft.endTime }, timeZone)?.first
      : undefined;
  return {
    ...fallback,
    title: draft.title ?? fallback.title,
    day: allDayFirst ?? (okStart ? dayKeyOf(okStart, timeZone) : fallback.day),
    start: okStart ? wallTime(okStart, timeZone) : fallback.start,
    end: okEnd ? wallTime(okEnd, timeZone) : fallback.end,
    location: draft.location ?? fallback.location,
    attendees: draft.attendees?.join(", ") ?? fallback.attendees,
    allDay: draft.allDay ?? fallback.allDay,
  };
}

/**
 * What a failed event save shows: the plans prompt for the plan refusal
 * (403 ENTITLEMENT_REQUIRED) only; any other failure is the plain error.
 */
export function saveStateAfterFailure(err: unknown): "paywalled" | "error" {
  return isEntitlementRefusal(err) ? "paywalled" : "error";
}
