/**
 * Event composer model (calendar.md §6.1, CALENDAR_V2): the one confirm card
 * every create/edit path fills — grid, New event, Find a time, the mail
 * reader's Schedule panel. Pure, pinned by the api package's vitest.
 *
 * Rules carried here, not in the component:
 *  - Times are wall-clock in the event's own zone (`timeZone`), sent to the
 *    API as instants (with the zone, so the provider stores it in that zone).
 *  - "Send invitations" exists only with guests and is OFF by default. On, the
 *    primary button says "Save and send invites": sending invitations is a real
 *    -world action, so the API writes a `send_invites` ActionReceipt before it
 *    calls the provider (the deterministic floor). Off, guests are added
 *    silently (`sendInvites: false`).
 *  - The default calendar is the source mail's inbox account's (multi-inbox:
 *    the server resolves it from `sourceEmailId`), else the account's own.
 *  - Conflicts are computed here, deterministically (calendar.md §8).
 */

import type { CalendarEventWriteV2, CalendarRef } from "@klorn/contract";
import { allDayRange } from "../day-keys";
import {
  addDays,
  dayKeyIn,
  formatHhMm,
  isDayKey,
  isValidTimeZone,
  minutesIn,
  parseHhMm,
  zonedInstant,
} from "../zoned-time";

export interface ComposerDraft {
  /** Set when editing an existing event. */
  eventId: string | null;
  title: string;
  /** `YYYY-MM-DD` in `timeZone`. */
  date: string;
  /** `HH:MM` in `timeZone`. */
  start: string;
  durationMin: number;
  allDay: boolean;
  /** The zone the date and time are read in. */
  timeZone: string;
  /** Where to save; null = the server's default (source inbox's calendar, else primary). */
  calendarRef: CalendarRef | null;
  guests: string[];
  sendInvites: boolean;
  location: string;
  /** The mail it comes from (its inbox account picks the default calendar). */
  sourceEmailId: string | null;
  /** The sentence the time was read from, quoted from the mail (never paraphrased). */
  quote: string | null;
}

export const DURATION_CHOICES: readonly number[] = [15, 30, 45, 60, 90, 120];

export const TITLE_MAX = 200;
/** The API refuses more (routes/calendar-v2-writes.ts MAX_ATTENDEES). */
export const GUESTS_MAX = 20;

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export function isEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** Split typed guests on commas, semicolons and whitespace; dedupe, lower-case. */
export function parseGuests(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const token = raw.trim().replace(/^<|>$/g, "");
    if (!token) continue;
    if (isEmail(token)) {
      const email = token.toLowerCase();
      if (!valid.includes(email)) valid.push(email);
    } else invalid.push(token);
  }
  return { valid, invalid };
}

/** The next half hour after `now`, in `timeZone`: a fresh New event's start. */
export function nextHalfHour(now: Date, timeZone: string): { date: string; start: string } {
  const minutes = minutesIn(now, timeZone);
  const next = Math.floor(minutes / 30) * 30 + 30;
  const date = dayKeyIn(now, timeZone);
  return next >= 1440
    ? { date: addDays(date, 1), start: formatHhMm(next - 1440) }
    : { date, start: formatHhMm(next) };
}

export function emptyDraft(now: Date, timeZone: string): ComposerDraft {
  const { date, start } = nextHalfHour(now, timeZone);
  return {
    eventId: null,
    title: "",
    date,
    start,
    durationMin: 30,
    allDay: false,
    timeZone,
    calendarRef: null,
    guests: [],
    sendInvites: false,
    location: "",
    sourceEmailId: null,
    quote: null,
  };
}

/** A draft for a picked span (a grid slot, a Find a time slot, a mail's proposed time). */
export function draftForSpan(
  start: Date,
  end: Date,
  timeZone: string,
  extra: Partial<ComposerDraft> = {},
): ComposerDraft {
  const minutes = Math.max(5, Math.round((end.getTime() - start.getTime()) / 60_000));
  return {
    ...emptyDraft(start, timeZone),
    date: dayKeyIn(start, timeZone),
    start: formatHhMm(minutesIn(start, timeZone)),
    durationMin: minutes,
    ...extra,
  };
}

/** The fields of an existing event the composer edits. */
export interface EditableEvent {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string | null;
  sourceAccountId?: string | null;
  calendarId?: string | null;
  attendees?: Array<{ email: string }>;
}

export function draftForEvent(event: EditableEvent, timeZone: string): ComposerDraft {
  const start = new Date(event.startTime);
  const end = new Date(event.endTime);
  // D1: an all-day event's date is its UTC date, not the display zone's.
  const allDayFirst = event.allDay ? allDayRange(event, timeZone)?.first : undefined;
  return draftForSpan(start, end, timeZone, {
    eventId: event.id,
    title: event.title,
    allDay: event.allDay,
    ...(allDayFirst ? { date: allDayFirst } : {}),
    location: event.location ?? "",
    // Only the user's own (primary-login) calendars are writable here.
    calendarRef:
      (event.sourceAccountId ?? null) === null
        ? { account: "primary", calendarId: event.calendarId ?? "primary" }
        : null,
    guests: (event.attendees ?? []).map((a) => a.email),
  });
}

/** The instants a draft covers. */
export function draftSpan(draft: ComposerDraft): { start: Date; end: Date } | null {
  if (!isDayKey(draft.date) || !isValidTimeZone(draft.timeZone)) return null;
  if (draft.allDay) {
    return {
      start: zonedInstant(draft.date, 0, draft.timeZone),
      end: zonedInstant(addDays(draft.date, 1), 0, draft.timeZone),
    };
  }
  const minutes = parseHhMm(draft.start);
  if (minutes === null || !(draft.durationMin > 0)) return null;
  return {
    start: zonedInstant(draft.date, minutes, draft.timeZone),
    end: zonedInstant(draft.date, minutes + draft.durationMin, draft.timeZone),
  };
}

export type ComposerError =
  | "title"
  | "titleLong"
  | "date"
  | "time"
  | "duration"
  | "timeZone"
  | "guests"
  | "tooManyGuests";

/** The first thing wrong with a draft (an i18n key suffix), or null. */
export function validateDraft(draft: ComposerDraft): ComposerError | null {
  if (!draft.title.trim()) return "title";
  if (draft.title.length > TITLE_MAX) return "titleLong";
  if (!isDayKey(draft.date)) return "date";
  if (!isValidTimeZone(draft.timeZone)) return "timeZone";
  if (!draft.allDay) {
    if (parseHhMm(draft.start) === null) return "time";
    if (!(draft.durationMin > 0) || draft.durationMin > 24 * 60) return "duration";
  }
  if (draft.guests.some((g) => !isEmail(g))) return "guests";
  if (draft.guests.length > GUESTS_MAX) return "tooManyGuests";
  return null;
}

/** Invitations only go out with guests and the explicit toggle on. */
export function willSendInvites(draft: ComposerDraft): boolean {
  return draft.guests.length > 0 && draft.sendInvites;
}

/** The primary button's i18n key. */
export function saveLabelKey(draft: ComposerDraft): string {
  if (willSendInvites(draft)) return "calendar.v2.composer.saveAndInvite";
  return draft.eventId ? "calendar.v2.composer.saveChanges" : "calendar.v2.composer.save";
}

export type ComposerBody = CalendarEventWriteV2 & {
  title: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string | null;
};

/**
 * The POST / PATCH body. Instants go as ISO UTC with the zone alongside; the
 * calendar is named only when the user picked one (else the server's default:
 * the source mail's inbox account, then primary). On a create `sendInvites` is
 * always explicit so an attendee list never means "invite" by accident.
 *
 * On an edit (`original` = the draft the composer opened with) guests and the
 * calendar are sent only when they changed: the API treats either as a
 * provider-side change (and refuses one on a local-only event), so an edit of
 * the title alone must not carry them.
 */
export function buildWriteBody(
  draft: ComposerDraft,
  original?: ComposerDraft,
): ComposerBody | null {
  const span = draftSpan(draft);
  if (!span || validateDraft(draft) !== null) return null;
  const editing = original !== undefined && draft.eventId !== null;
  const guestsChanged =
    !editing || draft.sendInvites || !sameList(draft.guests, original?.guests ?? []);
  const calendarChanged =
    draft.calendarRef !== null &&
    (!editing || !sameRef(draft.calendarRef, original?.calendarRef ?? null));
  return {
    title: draft.title.trim(),
    startTime: span.start.toISOString(),
    endTime: span.end.toISOString(),
    allDay: draft.allDay,
    location: draft.location.trim() || null,
    timeZone: draft.timeZone,
    ...(calendarChanged && draft.calendarRef ? { calendarRef: draft.calendarRef } : {}),
    ...(guestsChanged
      ? {
          attendees: draft.guests.map((email) => ({ email })),
          sendInvites: willSendInvites(draft),
        }
      : {}),
    ...(draft.sourceEmailId ? { sourceEmailId: draft.sourceEmailId } : {}),
  };
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sorted = [...b].sort();
  return [...a].sort().every((v, i) => v === sorted[i]);
}

function sameRef(a: CalendarRef | null, b: CalendarRef | null): boolean {
  return a?.account === b?.account && a?.calendarId === b?.calendarId;
}

export interface ConflictCandidate {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
}

/** Timed events the draft overlaps (all-day ones never conflict), itself excluded. */
export function draftConflicts<E extends ConflictCandidate>(
  draft: ComposerDraft,
  events: readonly E[],
): E[] {
  const span = draftSpan(draft);
  if (!span || draft.allDay) return [];
  const a = span.start.getTime();
  const b = span.end.getTime();
  return events.filter((e) => {
    if (e.allDay || e.id === draft.eventId) return false;
    const s = new Date(e.startTime).getTime();
    const t = new Date(e.endTime).getTime();
    return s < b && a < t;
  });
}

/**
 * The same start read in another zone (calendar.md §6.1 "= Thu 22:00 PST for
 * Lee"): `{ day, time }` in `otherZone`, or null when the zones read the same.
 */
export function startInZone(
  draft: ComposerDraft,
  otherZone: string,
): { date: string; time: string } | null {
  const span = draftSpan(draft);
  if (!span || draft.allDay || !isValidTimeZone(otherZone) || otherZone === draft.timeZone) {
    return null;
  }
  const date = dayKeyIn(span.start, otherZone);
  const time = formatHhMm(minutesIn(span.start, otherZone));
  if (date === draft.date && time === draft.start) return null;
  return { date, time };
}

/**
 * The i18n key for a failed write. apiFetch throws `API <status>: <body>`;
 * the body's `code` names the refusals the composer explains.
 */
export function writeErrorKey(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  const status = Number(/^API (\d{3})/.exec(message)?.[1] ?? 0);
  if (message.includes("INVITE_PAYLOAD_MISMATCH")) return "calendar.v2.error.inviteMismatch";
  if (/CALENDAR_NOT_CONNECTED|PROVIDER_AUTH_FAILED/.test(message))
    return "calendar.v2.error.notConnected";
  if (message.includes("ENTITLEMENT_REQUIRED")) return "proFeature.guests";
  if (status === 403) return "calendar.v2.error.forbidden";
  if (status === 404) return "calendar.v2.error.notFound";
  if (status === 409) return "calendar.v2.error.conflict";
  if (status === 400) return "calendar.v2.error.invalid";
  if (status === 402) return "calendar.v2.error.plan";
  return "calendar.v2.error.generic";
}
