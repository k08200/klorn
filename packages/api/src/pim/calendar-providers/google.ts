/**
 * GOOGLE implementation of CalendarProviderActions: every googleapis calendar
 * call the app makes lives in this file. The bodies are the ones that used to
 * sit in `pim/calendar.ts` and the three sync sites, moved without a behaviour
 * change for the primary calendar.
 *
 * Linked Google accounts reuse the same session over their own OAuth client.
 * They hold the `calendar.readonly` scope only, so a write through one is
 * refused by Google itself; nothing here adds a scope.
 */

import { type calendar_v3, google } from "googleapis";
import {
  type CalendarConflictItem,
  calendarLabelMap,
  hasExplicitOffset,
  mapGoogleEventTimes,
  selectFreeBusyCalendarIds,
  summarizeConflicts,
  summarizeFreeBusy,
} from "../../google-calendar-time.js";
import { buildLinkedCalendarClient, getAuthedClient } from "../../mail/gmail.js";
import { captureError } from "../../sentry.js";
import { safeMeetingLink } from "../meeting-link.js";
import { listMeetingAttendeesVia } from "./google-meetings.js";
import type {
  CalendarAccountRef,
  CalendarCreateInput,
  CalendarEventPatch,
  CalendarEventWritten,
  CalendarListQuery,
  CalendarProviderActions,
  CalendarSession,
  CalendarWindow,
  CancelledEventsQuery,
  CancelledEventsResult,
  InvitationAnswer,
  PersonFreeBusy,
  ProviderCalendar,
  ProviderCalendarEvent,
  SelfInvitation,
} from "./types.js";

type GoogleAuth = InstanceType<typeof google.auth.OAuth2>;

const PRIMARY_CALENDAR_ID = "primary";
/** One `calendarList.list` page is enough: a user writes to far fewer than 250 calendars. */
const CALENDAR_LIST_PAGE_SIZE = 250;
/** Cancellation scan: events per page (Google's own default) ... */
export const CANCELLED_SCAN_PAGE_SIZE = 250;
/** ... and pages per scan, so at most 1000 events are read per account per sync. */
export const CANCELLED_SCAN_MAX_PAGES = 4;
/** One scan page waits at most this long (gaxios timeout), so a hung call cannot hold a sync tick. */
export const CANCELLED_SCAN_TIMEOUT_MS = 10_000;
/** Window listing: events per page (Google's default page) ... */
export const LIST_PAGE_SIZE = 250;
/** ... and a page bound independent of the cap, so a looping token cannot spin forever. */
export const LIST_MAX_PAGES = 20;

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Exactly UTC midnight: the stored all-day convention (plan D1). */
const UTC_MIDNIGHT_RE = /^(\d{4}-\d{2}-\d{2})T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The calendar date (YYYY-MM-DD) an instant falls on in `timeZone`. */
function localDateIn(instant: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

/**
 * The calendar date an all-day bound means (calendar-chat-accuracy plan, D2):
 *   - a date-only string ("2027-06-01") is that date, as is;
 *   - exactly UTC midnight ("2027-06-01T00:00:00.000Z") is the stored all-day
 *     convention (D1) - a row read back and written again - so it is its UTC date;
 *   - a naive ISO (no offset) is a wall clock, so its date is the string's date;
 *   - any other ISO with an offset is an instant, and its date is the LOCAL date
 *     in the user's zone - never a UTC slice, which put an LA or KST midnight on
 *     the wrong day.
 * Exported for its tests.
 */
export function allDayDateOf(value: string, timeZone: string): string {
  if (DATE_ONLY_RE.test(value)) return value;
  const midnight = UTC_MIDNIGHT_RE.exec(value);
  if (midnight) return midnight[1];
  if (!hasExplicitOffset(value)) return value.slice(0, 10);
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return value.slice(0, 10);
  try {
    return localDateIn(instant, timeZone);
  } catch {
    // An unknown zone: UTC is the least surprising fallback.
    return localDateIn(instant, "UTC");
  }
}

/** The date after `date` (YYYY-MM-DD). */
function nextDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
}

/**
 * The start/end Google wants for an event. Timed events carry the user's
 * IANA zone so a naive dateTime is read in THEIR wall clock (#676). All-day
 * events are DATES (end exclusive, Google's contract), each read by
 * {@link allDayDateOf}. An end that does not fall after the start (an inclusive
 * end such as 23:59 of the same day) becomes the next day, so Google never
 * refuses a zero-length all-day event. Pure, exported for its tests.
 */
export function googleEventTimes(input: {
  startTime: string;
  endTime: string;
  allDay: boolean;
  timeZone: string;
}): { start: calendar_v3.Schema$EventDateTime; end: calendar_v3.Schema$EventDateTime } {
  if (input.allDay) {
    const start = allDayDateOf(input.startTime, input.timeZone);
    const end = allDayDateOf(input.endTime, input.timeZone);
    return {
      start: { date: start },
      end: { date: end > start ? end : nextDate(start) },
    };
  }
  return {
    start: { dateTime: input.startTime, timeZone: input.timeZone },
    end: { dateTime: input.endTime, timeZone: input.timeZone },
  };
}

/**
 * An event's join link: the conferenceData video entry point, else hangoutLink,
 * each through the https-only gate, so an unsafe first choice falls back to a
 * safe second one and an event with neither has none. Exported for the live
 * read in `pim/meeting.ts`, which lists the same Google events.
 */
export function googleMeetingLinkOf(item: calendar_v3.Schema$Event): string | null {
  const video = item.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video");
  return safeMeetingLink(video?.uri) ?? safeMeetingLink(item.hangoutLink);
}

/**
 * CalendarEvent.attendeeCount of a Google event: the listed attendees minus
 * resources and those who declined. Null when the event lists none, or when
 * Google marks the list as cut (attendeesOmitted). Where guests cannot see each
 * other Google may list only the user (a count of 1). Never an address.
 */
export function googleAttendeeCount(item: calendar_v3.Schema$Event): number | null {
  if (item.attendeesOmitted === true) return null;
  const listed = item.attendees ?? [];
  if (listed.length === 0) return null;
  return listed.filter((a) => a.resource !== true && a.responseStatus !== "declined").length;
}

function toProviderEvent(
  item: calendar_v3.Schema$Event,
  timeZone: string | undefined,
): ProviderCalendarEvent {
  const times = timeZone ? mapGoogleEventTimes(item, timeZone) : null;
  return {
    externalId: item.id || "",
    summary: item.summary || null,
    description: item.description || null,
    location: item.location || null,
    meetingLink: googleMeetingLinkOf(item),
    attendeeCount: googleAttendeeCount(item),
    start: item.start?.dateTime || item.start?.date || "",
    end: item.end?.dateTime || item.end?.date || "",
    allDay: !item.start?.dateTime,
    startTime: times?.startTime ?? null,
    endTime: times?.endTime ?? null,
    declinedBySelf:
      item.attendees?.some((a) => a.self === true && a.responseStatus === "declined") === true,
  };
}

function canonicalTimes(data: calendar_v3.Schema$Event) {
  return {
    canonicalStart: data.start?.dateTime ?? data.start?.date ?? null,
    canonicalEnd: data.end?.dateTime ?? data.end?.date ?? null,
  };
}

/** Free/busy across every calendar the account writes to - one query covers the
 *  work / shared / secondary calendars a primary-only check structurally misses. */
async function freeBusyAcrossCalendars(calendar: calendar_v3.Calendar, window: CalendarWindow) {
  const list = await calendar.calendarList.list({
    maxResults: CALENDAR_LIST_PAGE_SIZE,
    minAccessRole: "writer",
  });
  const ids = selectFreeBusyCalendarIds(list.data.items);
  if (ids.length === 0) return [];
  const fb = await calendar.freebusy.query({
    requestBody: {
      timeMin: window.timeMin,
      timeMax: window.timeMax,
      items: ids.map((id) => ({ id })),
    },
  });
  const calendars = fb.data.calendars ?? {};

  // freebusy reports per-calendar failures inline (not as an HTTP error): a
  // calendar the token can't read returns { errors:[...] } with empty busy. If
  // we ignored it, that calendar would look free - a silent false "no conflict".
  // Surface it so the gap is visible instead of becoming a missed double-book.
  // Counted by Google's reason code, never by calendar id: an id is an address
  // (the user's own, or a colleague's shared calendar).
  const failed = Object.values(calendars).filter((c) => (c?.errors?.length ?? 0) > 0);
  if (failed.length > 0) {
    const reasons = countFreeBusyReasons(failed);
    const summary = Object.entries(reasons)
      .map(([reason, count]) => `${reason}=${count}`)
      .join(", ");
    console.warn(`[CALENDAR] freebusy partial — ${failed.length} calendar(s) failed: ${summary}`);
    captureError(new Error("freebusy partial result"), {
      tags: { scope: "calendar.freebusy_partial" },
      extra: { failedCount: failed.length, reasons },
    });
  }

  return summarizeFreeBusy(calendars, calendarLabelMap(list.data.items));
}

/** Google's reason codes are tokens (notFound, internalError); anything else is counted as "other". */
const FREEBUSY_REASON = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

function countFreeBusyReasons(
  failed: ReadonlyArray<calendar_v3.Schema$FreeBusyCalendar | undefined>,
): Record<string, number> {
  const reasons = failed.map((c) => {
    const raw = c?.errors?.[0]?.reason;
    return typeof raw === "string" && FREEBUSY_REASON.test(raw) ? raw : "other";
  });
  return Object.fromEntries(
    [...new Set(reasons)].map((reason) => [reason, reasons.filter((r) => r === reason).length]),
  );
}

function toPersonFreeBusy(
  email: string,
  cal: calendar_v3.Schema$FreeBusyCalendar | undefined,
): PersonFreeBusy {
  // Not visible (absent, or an inline error): unknown, never free.
  if (!cal || (cal.errors?.length ?? 0) > 0) return { email, blocks: null, anyBusy: false };
  const blocks: Array<{ start: string; end: string }> = [];
  for (const b of cal.busy ?? []) {
    if (b.start && b.end) blocks.push({ start: b.start, end: b.end });
  }
  return { email, blocks, anyBusy: (cal.busy?.length ?? 0) > 0 };
}

/**
 * The window's events, at most `query.maxResults`, following Google's
 * `nextPageToken` until the cap is reached or no page is left. A page asks for
 * at most LIST_PAGE_SIZE events, so a small listing (the agent's "next N
 * events") is still the one request it always was. A listing cut at the cap is
 * logged; it is never mistaken for complete by anything that removes rows (the
 * Google sync removes rows only on an explicit cancellation, see C2b).
 */
async function listEventsVia(
  api: calendar_v3.Calendar,
  query: CalendarListQuery,
): Promise<ProviderCalendarEvent[]> {
  const cap = Math.max(0, Math.floor(query.maxResults));
  const items: calendar_v3.Schema$Event[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < LIST_MAX_PAGES && items.length < cap; page += 1) {
    const res = await api.events.list({
      calendarId: PRIMARY_CALENDAR_ID,
      timeMin: query.timeMin,
      ...(query.timeMax ? { timeMax: query.timeMax } : {}),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: Math.min(cap - items.length, LIST_PAGE_SIZE),
      ...(query.timeZone ? { timeZone: query.timeZone } : {}),
      ...(pageToken ? { pageToken } : {}),
    });
    items.push(...(res.data.items || []));
    pageToken = res.data.nextPageToken ?? undefined;
    if (!pageToken) break;
  }
  if (pageToken && items.length >= cap) {
    console.warn(`[CALENDAR] Google listing stopped at the cap of ${cap} events`);
  }
  return items.slice(0, cap).map((item) => toProviderEvent(item, query.timeZone));
}

interface LatestItem {
  readonly cancelled: boolean;
  /** An event or a whole series (no recurringEventId), not an instance of one. */
  readonly standalone: boolean;
  readonly updatedMs: number | null;
}

/** Keep the item with the latest `updated` per id; arrival order breaks a tie or a missing time. */
function noteLatest(
  latest: Map<string, LatestItem>,
  id: string,
  item: calendar_v3.Schema$Event,
): void {
  const parsed = item.updated ? Date.parse(item.updated) : Number.NaN;
  const updatedMs = Number.isFinite(parsed) ? parsed : null;
  const previous = latest.get(id);
  if (previous?.updatedMs != null && updatedMs !== null && updatedMs < previous.updatedMs) return;
  latest.set(id, {
    cancelled: item.status === "cancelled",
    standalone: !item.recurringEventId,
    updatedMs,
  });
}

function cancelledResult(
  latest: ReadonlyMap<string, LatestItem>,
  truncated: boolean,
  resumeUpdatedMin: string | null,
): CancelledEventsResult {
  const cancelled = [...latest].filter(([, item]) => item.cancelled);
  return {
    externalIds: cancelled.map(([id]) => id),
    seriesIds: cancelled.filter(([, item]) => item.standalone).map(([id]) => id),
    truncated,
    resumeUpdatedMin,
  };
}

/**
 * The events deleted or cancelled since `query.updatedMin` (C2b). This is its own
 * events.list, never the sync listing with showDeleted added: cancelled events
 * count toward that call's maxResults and would push live events out of the
 * window. Google semantics
 * (developers.google.com/workspace/calendar/api/v3/reference/events/list):
 *   - `showDeleted: true` includes deleted events (status "cancelled"), and
 *     `updatedMin` bounds the listing to events modified since then: "entries
 *     deleted since this time will always be included regardless of showDeleted".
 *   - `singleEvents: false` returns single events, recurring masters and
 *     exceptions, not every expanded instance (the recurring-events guide), so a
 *     recurring series cannot fill the page cap. A cancelled single event, a
 *     cancelled series and a cancelled instance of a live series each come back
 *     as one item; an instance carries `recurringEventId`, the other two do not.
 *   - `orderBy: "updated"` (ascending) is valid without singleEvents (only
 *     "startTime" needs it), so a truncated scan can resume at the last `updated`.
 *   - No timeMin/timeMax: a cancelled event is only guaranteed to carry its id
 *     (the events resource, "status"), and a time filter could drop one with no
 *     start. Hence `fields` asks for nothing more than id, status, updated and
 *     recurringEventId.
 * An id can appear on more than one page (cancelled when an early page was read,
 * restored since, so listed again under a newer `updated`): across the pages the
 * item with the latest `updated` decides, and only an id whose final status is
 * cancelled is reported, so a restored event (or series) is never removed.
 * Paged up to CANCELLED_SCAN_MAX_PAGES; more than that is reported as truncated
 * with where to resume, not followed. Each page waits at most
 * CANCELLED_SCAN_TIMEOUT_MS and is never retried (the next sync is the retry), so
 * a hung call cannot hold the scheduler tick.
 */
async function listCancelledVia(
  api: calendar_v3.Calendar,
  query: CancelledEventsQuery,
): Promise<CancelledEventsResult> {
  const latest = new Map<string, LatestItem>();
  let lastUpdated: string | null = null;
  let pageToken: string | undefined;
  for (let page = 0; page < CANCELLED_SCAN_MAX_PAGES; page += 1) {
    const res = await api.events.list(
      {
        calendarId: PRIMARY_CALENDAR_ID,
        updatedMin: query.updatedMin,
        singleEvents: false,
        showDeleted: true,
        orderBy: "updated",
        maxResults: CANCELLED_SCAN_PAGE_SIZE,
        fields: "nextPageToken,items(id,status,updated,recurringEventId)",
        ...(pageToken ? { pageToken } : {}),
      },
      { timeout: CANCELLED_SCAN_TIMEOUT_MS, retry: false },
    );
    for (const item of res.data.items ?? []) {
      if (item.updated) lastUpdated = item.updated;
      if (item.id) noteLatest(latest, item.id, item);
    }
    pageToken = res.data.nextPageToken ?? undefined;
    if (!pageToken) return cancelledResult(latest, false, null);
  }
  return cancelledResult(latest, true, lastUpdated);
}

async function createEventVia(
  api: calendar_v3.Calendar,
  input: CalendarCreateInput,
): Promise<CalendarEventWritten> {
  const attendees = input.attendees ?? [];
  const sendUpdates = input.sendUpdates ?? (attendees.length > 0 ? "all" : undefined);
  const res = await api.events.insert({
    calendarId: input.calendarId ?? PRIMARY_CALENDAR_ID,
    requestBody: {
      summary: input.summary,
      description: input.description || "",
      location: input.location || "",
      ...googleEventTimes({
        startTime: input.startTime,
        endTime: input.endTime,
        allDay: input.allDay,
        timeZone: input.timeZone,
      }),
      ...(attendees.length > 0 ? { attendees: attendees.map((email) => ({ email })) } : {}),
      ...(input.reminderMinutes !== undefined
        ? {
            reminders: {
              useDefault: false,
              overrides: [{ method: "popup", minutes: input.reminderMinutes }],
            },
          }
        : {}),
    },
    // Invitations go out only when the human-approved draft carries
    // attendees (team mode P2) - the assistant's tool path never passes them.
    // A CALENDAR_V2 write says so itself: "none" adds the guests silently.
    ...(sendUpdates ? { sendUpdates } : {}),
  });
  // Canonical timestamps come back from Google's response - these are the
  // values Google actually stored, after applying its own offset/timeZone
  // resolution rules (the 2026-06-04 +13h shift bug).
  return { eventId: res.data.id, htmlLink: res.data.htmlLink, ...canonicalTimes(res.data) };
}

/**
 * The times of an edit. A patch merges into the stored start and end, so the
 * field the event no longer uses is cleared: left there, an event changed from
 * all-day to timed (or back) would carry both and Google refuses it.
 */
function patchedEventTimes(input: Parameters<typeof googleEventTimes>[0]) {
  const { start, end } = googleEventTimes(input);
  const cleared = input.allDay ? { dateTime: null, timeZone: null } : { date: null };
  return { start: { ...cleared, ...start }, end: { ...cleared, ...end } };
}

async function updateEventVia(
  api: calendar_v3.Calendar,
  eventId: string,
  patch: CalendarEventPatch,
): Promise<CalendarEventWritten> {
  const requestBody: calendar_v3.Schema$Event = {
    ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
    ...(patch.description !== undefined ? { description: patch.description ?? "" } : {}),
    ...(patch.location !== undefined ? { location: patch.location ?? "" } : {}),
    ...(patch.startTime && patch.endTime
      ? patchedEventTimes({
          startTime: patch.startTime,
          endTime: patch.endTime,
          allDay: patch.allDay ?? false,
          timeZone: patch.timeZone,
        })
      : {}),
    ...(patch.attendees !== undefined
      ? { attendees: patch.attendees.map((email) => ({ email })) }
      : {}),
  };
  const res = await api.events.patch({
    calendarId: patch.calendarId ?? PRIMARY_CALENDAR_ID,
    eventId,
    requestBody,
    // Said outright: guests are emailed only when the caller asked for it.
    sendUpdates: patch.sendUpdates ?? "none",
  });
  return canonicalTimes(res.data);
}

/** Roles that let the account write events (calendarList `accessRole`). */
const WRITER_ROLES = new Set(["owner", "writer"]);
/** A colour as Google gives it: `#rrggbb`; anything else is dropped. */
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function hexColor(value: string | null | undefined): string | null {
  return typeof value === "string" && HEX_COLOR.test(value) ? value.toLowerCase() : null;
}

/**
 * The account's calendars with their colours. `writable` needs both a writer
 * role on the calendar and a grant that may write: a linked account holds
 * calendar.readonly only, so nothing of it is writable from Klorn.
 */
export function toProviderCalendars(
  items: calendar_v3.Schema$CalendarListEntry[] | undefined,
  grantMayWrite: boolean,
): ProviderCalendar[] {
  const out: ProviderCalendar[] = [];
  for (const item of items ?? []) {
    if (!item.id || item.deleted === true) continue;
    out.push({
      id: item.id,
      name: (item.summaryOverride || item.summary || item.id).slice(0, 200),
      color: hexColor(item.backgroundColor),
      foregroundColor: hexColor(item.foregroundColor),
      primary: item.primary === true,
      timeZone: item.timeZone || null,
      writable: grantMayWrite && WRITER_ROLES.has(item.accessRole ?? ""),
    });
  }
  return out;
}

async function listCalendarsVia(
  api: calendar_v3.Calendar,
  grantMayWrite: boolean,
): Promise<ProviderCalendar[]> {
  const res = await api.calendarList.list({ maxResults: CALENDAR_LIST_PAGE_SIZE });
  return toProviderCalendars(res.data.items, grantMayWrite);
}

/** The status of a googleapis (gaxios) error, when it carries one. */
function googleStatusOf(err: unknown): number | null {
  if (!err || typeof err !== "object") return null;
  const direct = (err as { status?: unknown }).status;
  if (typeof direct === "number") return direct;
  const code = (err as { code?: unknown }).code;
  if (typeof code === "number") return code;
  const nested = (err as { response?: { status?: unknown } }).response?.status;
  return typeof nested === "number" ? nested : null;
}

async function hasEventVia(
  api: calendar_v3.Calendar,
  calendarId: string,
  eventId: string,
): Promise<boolean> {
  try {
    const res = await api.events.get({ calendarId, eventId, fields: "id,status" });
    return res.data.status !== "cancelled";
  } catch (err) {
    const status = googleStatusOf(err);
    if (status === 404 || status === 410) return false;
    throw err;
  }
}

const INVITATION_ANSWERS = new Set(["accepted", "tentative", "declined", "needsAction"]);

/**
 * The fields an invitation read needs. The whole guest list comes back because a
 * patch of `attendees` replaces the list: an answer is written by resending every
 * entry with only the owner's changed.
 */
const INVITATION_FIELDS =
  "status,attendeesOmitted,organizer(self),attendees(email,displayName,self,organizer,resource,optional,responseStatus,comment,additionalGuests)";

async function getInvitationEvent(
  api: calendar_v3.Calendar,
  calendarId: string,
  eventId: string,
): Promise<calendar_v3.Schema$Event | null> {
  try {
    const res = await api.events.get({ calendarId, eventId, fields: INVITATION_FIELDS });
    return res.data.status === "cancelled" ? null : res.data;
  } catch (err) {
    const status = googleStatusOf(err);
    if (status === 404 || status === 410) return null;
    throw err;
  }
}

/** The owner's place on a Google event's guest list. Exported for tests. */
export function selfInvitationOf(item: calendar_v3.Schema$Event): SelfInvitation {
  const self = item.attendees?.find((a) => a.self === true);
  const raw = self?.responseStatus ?? "needsAction";
  return {
    organizer: item.organizer?.self === true,
    invited: self !== undefined,
    response: self
      ? INVITATION_ANSWERS.has(raw)
        ? (raw as SelfInvitation["response"])
        : "needsAction"
      : null,
  };
}

async function readInvitationVia(
  api: calendar_v3.Calendar,
  calendarId: string,
  eventId: string,
): Promise<SelfInvitation | null> {
  const item = await getInvitationEvent(api, calendarId, eventId);
  return item ? selfInvitationOf(item) : null;
}

/**
 * The guest list to write back for an answer: every entry as read, the owner's
 * with the new response. When Google omitted the others (attendeesOmitted), the
 * owner's entry alone with attendeesOmitted set, which Google documents as
 * "update only the participant's response". null when the owner is not listed.
 * Exported for tests.
 */
export function answeredAttendees(
  item: calendar_v3.Schema$Event,
  answer: InvitationAnswer,
): Pick<calendar_v3.Schema$Event, "attendees" | "attendeesOmitted"> | null {
  const listed = item.attendees ?? [];
  if (!listed.some((a) => a.self === true)) return null;
  const attendees = listed.map((a) => (a.self === true ? { ...a, responseStatus: answer } : a));
  if (item.attendeesOmitted === true) {
    return { attendeesOmitted: true, attendees: attendees.filter((a) => a.self === true) };
  }
  return { attendees };
}

async function answerInvitationVia(
  api: calendar_v3.Calendar,
  calendarId: string,
  eventId: string,
  answer: InvitationAnswer,
): Promise<boolean> {
  const item = await getInvitationEvent(api, calendarId, eventId);
  if (!item) return false;
  const body = answeredAttendees(item, answer);
  if (!body) return false;
  await api.events.patch({
    calendarId,
    eventId,
    // The owner's own answer, not mail: Klorn asks Google to email no one.
    sendUpdates: "none",
    requestBody: body,
  });
  return true;
}

/** Primary-only busy blocks (events.list) for tokens that lack calendar.readonly.
 *  Still timezone-correct and all-day-safe - just blind to other calendars. */
async function primaryBusyVia(api: calendar_v3.Calendar, window: CalendarWindow) {
  const res = await api.events.list({
    calendarId: PRIMARY_CALENDAR_ID,
    timeMin: window.timeMin,
    timeMax: window.timeMax,
    singleEvents: true,
    orderBy: "startTime",
  });
  return summarizeConflicts((res.data.items as CalendarConflictItem[]) || []);
}

async function peopleFreeBusyVia(
  api: calendar_v3.Calendar,
  emails: readonly string[],
  window: CalendarWindow,
): Promise<PersonFreeBusy[]> {
  const fb = await api.freebusy.query({
    requestBody: {
      timeMin: window.timeMin,
      timeMax: window.timeMax,
      items: emails.map((id) => ({ id })),
    },
  });
  const calendars = fb.data.calendars ?? {};
  return emails.map((email) => toPersonFreeBusy(email, calendars[email]));
}

/**
 * A session over one already-resolved OAuth client. `grantMayWrite` false (a
 * linked account: calendar.readonly) lists every calendar as not writable.
 */
export function googleSessionFromClient(
  auth: GoogleAuth,
  options: { grantMayWrite?: boolean } = {},
): CalendarSession {
  const grantMayWrite = options.grantMayWrite ?? true;
  // Built per call, not once: constructing the API object is cheap, and it keeps
  // the moment of construction where it always was (after the caller's own
  // validation), which characterisation tests can observe.
  const api = () => google.calendar({ version: "v3", auth });

  return {
    provider: "GOOGLE",
    listEvents: (query) => listEventsVia(api(), query),
    listCancelledEvents: (query) => listCancelledVia(api(), query),
    listMeetingAttendees: (window) => listMeetingAttendeesVia(api(), window),
    createEvent: (input) => createEventVia(api(), input),
    updateEvent: (eventId, patch) => updateEventVia(api(), eventId, patch),
    deleteEvent: async (eventId, calendarId) => {
      await api().events.delete({
        calendarId: calendarId ?? PRIMARY_CALENDAR_ID,
        eventId,
        // No caller may email the guests about a deletion (that needs a receipt).
        sendUpdates: "none",
      });
    },
    listCalendars: () => listCalendarsVia(api(), grantMayWrite),
    hasEvent: (calendarId, eventId) => hasEventVia(api(), calendarId, eventId),
    readInvitation: (calendarId, eventId) => readInvitationVia(api(), calendarId, eventId),
    answerInvitation: (calendarId, eventId, answer) =>
      answerInvitationVia(api(), calendarId, eventId, answer),
    moveEvent: async (eventId, fromCalendarId, toCalendarId) => {
      await api().events.move({ calendarId: fromCalendarId, eventId, destination: toCalendarId });
    },
    busyBlocks: (window) => freeBusyAcrossCalendars(api(), window),
    primaryBusyBlocks: (window) => primaryBusyVia(api(), window),
    peopleFreeBusy: (emails, window) => peopleFreeBusyVia(api(), emails, window),
  };
}

async function resolveClient(account: CalendarAccountRef): Promise<GoogleAuth | null> {
  if (account.linkedAccountId === null) return getAuthedClient(account.userId);
  return buildLinkedCalendarClient(account.userId, account.linked)?.client ?? null;
}

export const googleCalendarActions: CalendarProviderActions = {
  provider: "GOOGLE",
  async connect(account) {
    const auth = await resolveClient(account);
    return auth
      ? googleSessionFromClient(auth, { grantMayWrite: account.linkedAccountId === null })
      : null;
  },
};
