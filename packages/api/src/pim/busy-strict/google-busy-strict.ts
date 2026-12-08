/**
 * Strict busy read for one Google account: every calendar on every
 * calendarList page (read-only and hidden ones included), or "could not read".
 *
 * - freebusy answers most calendars. A calendar it answers with an error, or
 *   leaves out, is read from its full event list instead (birthday and holiday
 *   calendars may do this). If that fails too, the whole account is unreadable.
 * - A calendar holding an excluded event is read from its event list, so that
 *   event can be dropped by ID; an event at the same time stays busy.
 * - Every request has a time limit and no automatic retry. A 401/403 is a
 *   reason, never a cue to read fewer calendars, and nothing here touches the
 *   user's connection.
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
const REQUEST_OPTIONS = { timeout: REQUEST_TIMEOUT_MS, retry: false } as const;
const CALENDAR_PAGE_SIZE = 250;
const MAX_CALENDAR_PAGES = 10;
const EVENT_PAGE_SIZE = 2500;
const MAX_EVENT_PAGES = 20;
/** Google's freebusy limit on calendars per query. */
const FREEBUSY_BATCH = 50;

type RequestOptions = typeof REQUEST_OPTIONS;

interface GoogleEventTime {
  date?: string | null;
  dateTime?: string | null;
  timeZone?: string | null;
}

interface GoogleEventItem {
  id?: string | null;
  recurringEventId?: string | null;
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
        items?: Array<{ id?: string | null; deleted?: boolean | null }> | null;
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

export async function readGoogleBusyStrict(
  api: GoogleBusyApi,
  source: BusySource,
  window: BusyWindow,
  exclude: readonly ExcludedEvent[],
): Promise<StrictBusyResult> {
  try {
    const calendarIds = await listAllCalendarIds(api);
    if (calendarIds.length === 0) return unreadable(source, "no-calendars");

    const excludedBy = excludedIdsByCalendar(source, exclude);
    const viaFreebusy = calendarIds.filter((id) => !excludedBy.has(id));

    const answered = await freebusyAnswers(api, window, viaFreebusy);
    const busy: StrictBusyInterval[] = [];
    const read: ReadCalendar[] = [];
    for (const calendarId of calendarIds) {
      const intervals = answered.get(calendarId);
      if (intervals && !excludedBy.has(calendarId)) {
        busy.push(...intervals.map((interval) => ({ ...interval, source })));
        read.push({ source, calendarId, via: "freebusy" });
        continue;
      }
      // Excluded events, a freebusy error, or a calendar freebusy left out.
      const fromEvents = await eventListBusy(api, window, calendarId, excludedBy.get(calendarId));
      busy.push(...fromEvents.map((interval) => ({ ...interval, source })));
      read.push({ source, calendarId, via: "events" });
    }
    return { ok: true, busy, read };
  } catch (err) {
    return unreadable(source, failureReason(err));
  }
}

async function listAllCalendarIds(api: GoogleBusyApi): Promise<string[]> {
  const ids: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_CALENDAR_PAGES; page++) {
    const { data } = await api.calendarList.list(
      { maxResults: CALENDAR_PAGE_SIZE, showHidden: true, ...(pageToken ? { pageToken } : {}) },
      REQUEST_OPTIONS,
    );
    for (const item of data.items ?? []) {
      if (item.id && item.deleted !== true) ids.push(item.id);
    }
    if (!data.nextPageToken) return ids;
    pageToken = data.nextPageToken;
  }
  throw new StrictReadError("too-large");
}

function excludedIdsByCalendar(
  source: BusySource,
  exclude: readonly ExcludedEvent[],
): Map<string, Set<string>> {
  const byCalendar = new Map<string, Set<string>>();
  for (const entry of exclude) {
    if (entry.source !== source) continue;
    const ids = byCalendar.get(entry.calendarId) ?? new Set<string>();
    byCalendar.set(entry.calendarId, new Set([...ids, entry.eventId]));
  }
  return byCalendar;
}

type Interval = { start: Date; end: Date };

/** Busy intervals per calendar freebusy answered cleanly; errored or missing calendars are absent. */
async function freebusyAnswers(
  api: GoogleBusyApi,
  window: BusyWindow,
  calendarIds: readonly string[],
): Promise<Map<string, Interval[]>> {
  const answered = new Map<string, Interval[]>();
  for (let i = 0; i < calendarIds.length; i += FREEBUSY_BATCH) {
    const batch = calendarIds.slice(i, i + FREEBUSY_BATCH);
    const { data } = await api.freebusy.query(
      {
        requestBody: {
          timeMin: window.timeMin.toISOString(),
          timeMax: window.timeMax.toISOString(),
          items: batch.map((id) => ({ id })),
        },
      },
      REQUEST_OPTIONS,
    );
    for (const id of batch) {
      const entry = data.calendars?.[id];
      if (!entry || (entry.errors?.length ?? 0) > 0) continue;
      answered.set(
        id,
        (entry.busy ?? []).map((slot) => instantInterval(slot.start, slot.end)),
      );
    }
  }
  return answered;
}

function instantInterval(
  start: string | null | undefined,
  end: string | null | undefined,
): Interval {
  const interval = { start: new Date(start ?? ""), end: new Date(end ?? "") };
  if (!validInterval(interval)) throw new StrictReadError("incomplete");
  return interval;
}

function validInterval({ start, end }: Interval): boolean {
  return !Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && start < end;
}

async function eventListBusy(
  api: GoogleBusyApi,
  window: BusyWindow,
  calendarId: string,
  excludedIds: ReadonlySet<string> | undefined,
): Promise<Interval[]> {
  const busy: Interval[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const { data } = await api.events.list(
      {
        calendarId,
        timeMin: window.timeMin.toISOString(),
        timeMax: window.timeMax.toISOString(),
        singleEvents: true,
        showDeleted: false,
        maxResults: EVENT_PAGE_SIZE,
        ...(pageToken ? { pageToken } : {}),
      },
      REQUEST_OPTIONS,
    );
    for (const item of data.items ?? []) {
      if (!countsAsBusy(item, excludedIds)) continue;
      busy.push(eventInterval(item, data.timeZone ?? null));
    }
    if (!data.nextPageToken) return busy;
    pageToken = data.nextPageToken;
  }
  throw new StrictReadError("too-large");
}

/** The same rules freebusy uses: cancelled, free (transparent) and declined events are not busy. */
function countsAsBusy(
  item: GoogleEventItem,
  excludedIds: ReadonlySet<string> | undefined,
): boolean {
  if (item.status === "cancelled") return false;
  if (item.transparency === "transparent") return false;
  if (
    excludedIds &&
    ((item.id && excludedIds.has(item.id)) ||
      (item.recurringEventId && excludedIds.has(item.recurringEventId)))
  ) {
    return false;
  }
  const self = item.attendees?.find((attendee) => attendee.self === true);
  return self?.responseStatus !== "declined";
}

function eventInterval(item: GoogleEventItem, calendarZone: string | null): Interval {
  const interval = {
    start: eventInstant(item.start, calendarZone),
    end: eventInstant(item.end, calendarZone),
  };
  if (!validInterval(interval)) throw new StrictReadError("incomplete");
  return interval;
}

/** An all-day date starts at midnight in the calendar's zone; without the zone it can't be placed. */
function eventInstant(time: GoogleEventTime | null | undefined, calendarZone: string | null): Date {
  if (time?.dateTime) {
    if (hasExplicitOffset(time.dateTime)) return new Date(time.dateTime);
    const zone = time.timeZone || calendarZone;
    if (!zone) throw new StrictReadError("incomplete");
    return naiveLocalToUtc(time.dateTime, zone) ?? new Date(Number.NaN);
  }
  if (time?.date) {
    const zone = time.timeZone || calendarZone;
    if (!zone) throw new StrictReadError("incomplete");
    return naiveLocalToUtc(`${time.date}T00:00`, zone) ?? new Date(Number.NaN);
  }
  return new Date(Number.NaN);
}
