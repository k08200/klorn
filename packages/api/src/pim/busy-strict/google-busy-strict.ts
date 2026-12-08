/**
 * Strict busy read for one Google account: every calendar on every
 * calendarList page (read-only and hidden ones included), or "could not read".
 *
 * - freebusy answers most calendars. A calendar it answers with an error, or
 *   leaves out, is read from its full event list instead (birthday and holiday
 *   calendars may do this). If that fails too, the whole account is unreadable.
 * - A calendar holding an excluded event is read from its event list, so that
 *   event can be dropped by ID; an event at the same time stays busy.
 * - Every request has a time limit within one deadline for the whole read, and
 *   gaxios never retries. (The OAuth client itself may refresh the token and
 *   repeat a request once on a 401/403 when the token's expiry is unknown.) A
 *   401/403 is a reason, never a cue to read fewer calendars, and nothing here
 *   touches the user's connection.
 */

import { hasExplicitOffset, naiveLocalToUtc } from "../../google-calendar-time.js";
import {
  type BusySource,
  type BusyWindow,
  type ExcludedEvent,
  failureReason,
  type ReadCalendar,
  type StrictBusyInterval,
  type StrictBusyResult,
  StrictReadError,
  unreadable,
} from "./types.js";

const REQUEST_TIMEOUT_MS = 10_000;
/** The whole read's budget when the caller gives no deadline. */
export const DEFAULT_READ_BUDGET_MS = 60_000;
/** Busy intervals (or listed events) kept across one read before it gives up. */
const MAX_BUSY_INTERVALS = 50_000;
/** calendarId alias a caller may use for the account's primary calendar. */
const PRIMARY_ALIAS = "primary";
const CALENDAR_PAGE_SIZE = 250;
const MAX_CALENDAR_PAGES = 10;
const EVENT_PAGE_SIZE = 2500;
const MAX_EVENT_PAGES = 20;
/** Google's freebusy limit on calendars per query. */
const FREEBUSY_BATCH = 50;

type RequestOptions = { timeout: number; retry: false };

interface GoogleEventTime {
  date?: string | null;
  dateTime?: string | null;
  timeZone?: string | null;
}

interface GoogleEventItem {
  id?: string | null;
  organizer?: { self?: boolean | null } | null;
  status?: string | null;
  transparency?: string | null;
  start?: GoogleEventTime | null;
  end?: GoogleEventTime | null;
  attendees?: Array<{ self?: boolean | null; responseStatus?: string | null }> | null;
}

/** The slice of the Calendar v3 API this reader uses (structural, for tests). */
export interface GoogleBusyApi {
  calendarList: {
    list(
      params: { maxResults: number; showHidden: boolean; pageToken?: string },
      options: RequestOptions,
    ): Promise<{
      data: {
        items?: Array<{
          id?: string | null;
          primary?: boolean | null;
          deleted?: boolean | null;
        }> | null;
        nextPageToken?: string | null;
      };
    }>;
  };
  freebusy: {
    query(
      params: { requestBody: { timeMin: string; timeMax: string; items: { id: string }[] } },
      options: RequestOptions,
    ): Promise<{
      data: {
        calendars?: Record<
          string,
          {
            busy?: Array<{ start?: string | null; end?: string | null }> | null;
            errors?: unknown[] | null;
          }
        > | null;
      };
    }>;
  };
  events: {
    list(
      params: {
        calendarId: string;
        timeMin: string;
        timeMax: string;
        singleEvents: boolean;
        showDeleted: boolean;
        maxResults: number;
        pageToken?: string;
      },
      options: RequestOptions,
    ): Promise<{
      data: {
        items?: GoogleEventItem[] | null;
        nextPageToken?: string | null;
        timeZone?: string | null;
      };
    }>;
  };
}

/**
 * Read one Google account strictly. `deadline` (epoch ms) bounds the whole
 * read: no request starts after it and none is given more time than is left.
 */
export async function readGoogleBusyStrict(
  api: GoogleBusyApi,
  source: BusySource,
  window: BusyWindow,
  exclude: readonly ExcludedEvent[],
  deadline: number = Date.now() + DEFAULT_READ_BUDGET_MS,
): Promise<StrictBusyResult> {
  const reader: Reader = { api, window, deadline, intervals: 0 };
  try {
    const calendars = await listAllCalendars(reader);
    if (calendars.length === 0) return unreadable(source, "no-calendars");

    const excludedBy = excludedIdsByCalendar(source, exclude, calendars);
    const calendarIds = calendars.map((calendar) => calendar.id);
    const answered = await freebusyAnswers(
      reader,
      calendarIds.filter((id) => !excludedBy.has(id)),
    );
    const busy: StrictBusyInterval[] = [];
    const read: ReadCalendar[] = [];
    for (const calendarId of calendarIds) {
      const intervals = answered.get(calendarId);
      if (intervals) {
        busy.push(...intervals.map((interval) => ({ ...interval, source })));
        read.push({ source, calendarId, via: "freebusy" });
        continue;
      }
      // Excluded events, a freebusy error, or a calendar freebusy left out.
      const fromEvents = await eventListBusy(reader, calendarId, excludedBy.get(calendarId));
      busy.push(...fromEvents.map((interval) => ({ ...interval, source })));
      read.push({ source, calendarId, via: "events" });
    }
    return { ok: true, busy, read };
  } catch (err) {
    return unreadable(source, failureReason(err));
  }
}

interface Reader {
  api: GoogleBusyApi;
  window: BusyWindow;
  deadline: number;
  intervals: number;
}

/** Options for the next request: the per-request limit, cut to what the read has left. */
function requestOptions(reader: Reader): RequestOptions {
  const left = reader.deadline - Date.now();
  if (left <= 0) throw new StrictReadError("timeout");
  return { timeout: Math.min(REQUEST_TIMEOUT_MS, left), retry: false };
}

/** Count intervals as they are kept, so a huge calendar stops the read instead of memory. */
function keep(reader: Reader, count: number): void {
  reader.intervals += count;
  if (reader.intervals > MAX_BUSY_INTERVALS) throw new StrictReadError("too-large");
}

interface ListedCalendar {
  id: string;
  primary: boolean;
}

async function listAllCalendars(reader: Reader): Promise<ListedCalendar[]> {
  const calendars: ListedCalendar[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_CALENDAR_PAGES; page++) {
    const { data } = await reader.api.calendarList.list(
      { maxResults: CALENDAR_PAGE_SIZE, showHidden: true, ...(pageToken ? { pageToken } : {}) },
      requestOptions(reader),
    );
    for (const item of data.items ?? []) {
      if (item.id && item.deleted !== true) {
        calendars.push({ id: item.id, primary: item.primary === true });
      }
    }
    if (!data.nextPageToken) return calendars;
    pageToken = data.nextPageToken;
  }
  throw new StrictReadError("too-large");
}

/**
 * Excluded event IDs per listed calendar of this account. "primary" names the
 * account's primary calendar. An exclusion for a calendar the account doesn't
 * list can't be honoured, so the read is incomplete rather than quietly wrong.
 */
function excludedIdsByCalendar(
  source: BusySource,
  exclude: readonly ExcludedEvent[],
  calendars: readonly ListedCalendar[],
): Map<string, Set<string>> {
  const primaryId = calendars.find((calendar) => calendar.primary)?.id;
  const listed = new Set(calendars.map((calendar) => calendar.id));
  const byCalendar = new Map<string, Set<string>>();
  for (const entry of exclude) {
    if (entry.source !== source) continue;
    const calendarId = entry.calendarId === PRIMARY_ALIAS ? primaryId : entry.calendarId;
    if (!calendarId || !listed.has(calendarId)) throw new StrictReadError("incomplete");
    const ids = byCalendar.get(calendarId) ?? new Set<string>();
    byCalendar.set(calendarId, new Set([...ids, entry.eventId]));
  }
  return byCalendar;
}

type Interval = { start: Date; end: Date };

/** Busy intervals per calendar freebusy answered cleanly; errored or missing calendars are absent. */
async function freebusyAnswers(
  reader: Reader,
  calendarIds: readonly string[],
): Promise<Map<string, Interval[]>> {
  const answered = new Map<string, Interval[]>();
  for (let i = 0; i < calendarIds.length; i += FREEBUSY_BATCH) {
    const batch = calendarIds.slice(i, i + FREEBUSY_BATCH);
    const { data } = await reader.api.freebusy.query(
      {
        requestBody: {
          timeMin: reader.window.timeMin.toISOString(),
          timeMax: reader.window.timeMax.toISOString(),
          items: batch.map((id) => ({ id })),
        },
      },
      requestOptions(reader),
    );
    const calendars = data.calendars ?? {};
    for (const id of batch) {
      // Own keys only: a calendar ID like "constructor" must not read an inherited property.
      if (!Object.hasOwn(calendars, id)) continue;
      const entry = calendars[id];
      if (!entry || (entry.errors?.length ?? 0) > 0) continue;
      const intervals = (entry.busy ?? []).flatMap((slot) => {
        const interval = parsedInterval(new Date(slot.start ?? ""), new Date(slot.end ?? ""));
        return interval ? [interval] : [];
      });
      keep(reader, intervals.length);
      answered.set(id, intervals);
    }
  }
  return answered;
}

/**
 * A busy interval, or null for a zero-length one (no time taken). Unreadable
 * times and an end before the start make the read incomplete.
 */
function parsedInterval(start: Date, end: Date): Interval | null {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    throw new StrictReadError("incomplete");
  }
  return start.getTime() === end.getTime() ? null : { start, end };
}

async function eventListBusy(
  reader: Reader,
  calendarId: string,
  excludedIds: ReadonlySet<string> | undefined,
): Promise<Interval[]> {
  const busy: Interval[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const { data } = await reader.api.events.list(
      {
        calendarId,
        timeMin: reader.window.timeMin.toISOString(),
        timeMax: reader.window.timeMax.toISOString(),
        singleEvents: true,
        showDeleted: false,
        maxResults: EVENT_PAGE_SIZE,
        ...(pageToken ? { pageToken } : {}),
      },
      requestOptions(reader),
    );
    for (const item of data.items ?? []) {
      if (!countsAsBusy(item, excludedIds)) continue;
      const interval = parsedInterval(
        eventInstant(item.start, data.timeZone ?? null),
        eventInstant(item.end, data.timeZone ?? null),
      );
      if (interval) busy.push(interval);
    }
    keep(reader, (data.items ?? []).length);
    if (!data.nextPageToken) return busy;
    pageToken = data.nextPageToken;
  }
  throw new StrictReadError("too-large");
}

/**
 * The same rules freebusy uses: cancelled, free (transparent) and declined
 * events are not busy. An excluded ID is dropped only by its exact ID and only
 * on an event the account's user organizes (Klorn's own hold); an invite that
 * carries the same ID stays busy.
 */
function countsAsBusy(
  item: GoogleEventItem,
  excludedIds: ReadonlySet<string> | undefined,
): boolean {
  if (item.status === "cancelled") return false;
  if (item.transparency === "transparent") return false;
  if (excludedIds && item.id && excludedIds.has(item.id) && item.organizer?.self === true) {
    return false;
  }
  const self = item.attendees?.find((attendee) => attendee.self === true);
  return self?.responseStatus !== "declined";
}

/** An all-day date starts at midnight in the calendar's zone; without a valid zone it can't be placed. */
function eventInstant(time: GoogleEventTime | null | undefined, calendarZone: string | null): Date {
  if (time?.dateTime && hasExplicitOffset(time.dateTime)) return new Date(time.dateTime);
  const naive = time?.dateTime ?? (time?.date ? `${time.date}T00:00` : null);
  if (!naive) return new Date(Number.NaN);
  const zone = time?.timeZone || calendarZone;
  if (!zone) throw new StrictReadError("incomplete");
  try {
    return naiveLocalToUtc(naive, zone) ?? new Date(Number.NaN);
  } catch {
    // An unknown zone name: Intl throws a RangeError.
    throw new StrictReadError("incomplete");
  }
}
