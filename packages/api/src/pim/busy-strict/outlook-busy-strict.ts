/**
 * Strict busy read for one linked Outlook account: every calendar it has, read
 * event by event over the window, or "could not read".
 *
 * - The calendars are the union of /me/calendars and the calendars of every
 *   calendar group, so a calendar filed under another group is never missed.
 *   Every page of every list is read; a list that never ends is too large.
 * - Each calendar is read through its calendarView, every page. getSchedule is
 *   not used: it covers only the default calendar, Graph does not offer it for
 *   personal accounts, and it gives no event IDs to exclude by.
 * - An event is busy unless it is cancelled, shown as free or working elsewhere,
 *   or declined by the user. Tentative, out of office and unknown are busy, all
 *   day ones included.
 * - Every request has a time limit within one deadline for the whole read, and
 *   that deadline also bounds the token refresh and the one 401 renewal every
 *   Outlook read gets (see `withToken`). A refresh still running at the deadline
 *   is left to finish (it saves Microsoft's rotated token); the read stops.
 *   Nothing here flags the user's connection.
 * - A page without a `value` list, a calendar without a usable id, or a page
 *   link that changes the window is incomplete, never an empty calendar.
 *
 * Docs: https://learn.microsoft.com/graph/api/user-list-calendars ,
 * https://learn.microsoft.com/graph/api/calendargroup-list-calendars ,
 * https://learn.microsoft.com/graph/api/calendar-list-calendarview
 */

import { hasExplicitOffset, naiveLocalToUtc } from "../../google-calendar-time.js";
import { withToken } from "../calendar-providers/outlook.js";
import { type GraphEvent, instantOf } from "../calendar-providers/outlook-events.js";
import { GRAPH_BASE_URL, graphRequest, nextLinkOf } from "../calendar-providers/outlook-graph.js";
import { ianaZoneOf } from "../calendar-providers/outlook-time-zones.js";
import type { OutlookCalendarTokenSource } from "../calendar-providers/outlook-token.js";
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
/** Busy intervals (or listed events) kept across one read before it gives up, as for Google. */
const MAX_BUSY_INTERVALS = 50_000;
const MAX_LIST_PAGES = 20;
/** Calendars read for one account before it gives up. */
const MAX_CALENDARS = 500;
/** calendarView's `$top` ceiling. */
const EVENT_PAGE_SIZE = 1000;
const MAX_EVENT_PAGES = 50;
const UTC = "UTC";
const HOUR_MS = 3_600_000;
/** The furthest any zone is ahead of / behind UTC: a date in an unknown zone spans these. */
const MAX_AHEAD_MS = 14 * HOUR_MS;
const MAX_BEHIND_MS = 12 * HOUR_MS;
const NOT_BUSY_SHOW_AS: ReadonlySet<string> = new Set(["free", "workingElsewhere"]);
const ISO_DATE = /^(\d{4}-\d{2}-\d{2})T/;
/** The wall-clock time an all-day event starts at, in the zone it was created in. */
const MIDNIGHT = /T00:00(?::00(?:\.0+)?)?$/;
const EVENT_SELECT =
  "id,isAllDay,isCancelled,isOrganizer,showAs,responseStatus,start,end,originalStartTimeZone,originalEndTimeZone";

/**
 * One Graph GET with the account's token, times answered in UTC, finished by
 * `deadline` (epoch ms) or rejected as a timeout. Rejects on a non-2xx.
 */
export interface OutlookBusyApi {
  get(url: string, deadline: number): Promise<unknown>;
}

/** The time limit for one Graph request: 10 seconds, cut to what is left before `deadline`. */
function requestTimeoutFor(deadline: number): number {
  const left = deadline - Date.now();
  if (left <= 0) throw new StrictReadError("timeout");
  return Math.min(REQUEST_TIMEOUT_MS, left);
}

/** `work`, or a timeout rejection at `deadline`, whichever comes first. */
async function byDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expiry = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new StrictReadError("timeout")),
      Math.max(0, deadline - Date.now()),
    );
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The real Graph client for the strict read. Each attempt (the first and the
 * one retry after a 401) gets its own limit from the time left, and the token
 * refresh, which has its own fixed timeout, is cut off at the deadline too.
 */
export function graphBusyApi(tokens: OutlookCalendarTokenSource): OutlookBusyApi {
  return {
    get: (url, deadline) =>
      byDeadline(
        withToken(tokens, (token) =>
          graphRequest<unknown>(token, url, {
            method: "GET",
            timeZone: UTC,
            timeoutMs: requestTimeoutFor(deadline),
          }),
        ),
        deadline,
      ),
  };
}

interface GraphPage<T> {
  readonly value?: readonly T[] | null;
  readonly "@odata.nextLink"?: unknown;
}

interface BusyEvent extends GraphEvent {
  readonly isOrganizer?: boolean | null;
  readonly responseStatus?: { readonly response?: string | null } | null;
}

interface Reader {
  api: OutlookBusyApi;
  window: BusyWindow;
  deadline: number;
  intervals: number;
}

type Interval = { start: Date; end: Date };

/**
 * Read one Outlook account strictly. `deadline` (epoch ms) bounds the whole
 * read: no request starts after it and none is given more time than is left.
 */
export async function readOutlookBusyStrict(
  api: OutlookBusyApi,
  source: BusySource,
  window: BusyWindow,
  exclude: readonly ExcludedEvent[],
  deadline: number,
): Promise<StrictBusyResult> {
  const reader: Reader = { api, window, deadline, intervals: 0 };
  try {
    const calendarIds = await listAllCalendars(reader);
    if (calendarIds.length === 0) return unreadable(source, "no-calendars");
    const excludedBy = excludedIdsByCalendar(source, exclude, calendarIds);
    const busy: StrictBusyInterval[] = [];
    const read: ReadCalendar[] = [];
    for (const calendarId of calendarIds) {
      const intervals = await calendarBusy(reader, calendarId, excludedBy.get(calendarId));
      busy.push(...intervals.map((interval) => ({ ...interval, source })));
      read.push({ source, calendarId, via: "events" });
    }
    return { ok: true, busy, read };
  } catch (err) {
    return unreadable(source, failureReason(err));
  }
}

/** One page, requested only while the read has time left. */
function fetchPage(reader: Reader, url: string): Promise<unknown> {
  if (reader.deadline - Date.now() <= 0) throw new StrictReadError("timeout");
  return reader.api.get(url, reader.deadline);
}

/** A page's items; a page without a `value` list is incomplete, never empty. */
function pageItems<T>(body: unknown): readonly T[] {
  const value = (body as GraphPage<T> | null)?.value;
  if (!Array.isArray(value)) throw new StrictReadError("incomplete");
  return value;
}

/** Count items as they are kept, so a huge calendar stops the read instead of memory. */
function keep(reader: Reader, count: number): void {
  reader.intervals += count;
  if (reader.intervals > MAX_BUSY_INTERVALS) throw new StrictReadError("too-large");
}

/** Every item of a paged Graph list; a list longer than `maxPages` is too large. */
async function readAllPages<T>(reader: Reader, firstUrl: string, maxPages: number): Promise<T[]> {
  const items: T[] = [];
  let url: string | null = firstUrl;
  for (let page = 0; url !== null; page++) {
    if (page >= maxPages) throw new StrictReadError("too-large");
    const body = (await fetchPage(reader, url)) as GraphPage<T>;
    for (const item of pageItems<T>(body)) items.push(item);
    url = nextLinkOf(body);
  }
  return items;
}

/** Path segments that would change the URL they are put in, even encoded. */
const UNSAFE_IDS: ReadonlySet<string> = new Set(["", ".", ".."]);

/** Every item's id; an item without a usable one is incomplete (a calendar is never skipped). */
function idsOf(items: readonly { id?: unknown }[]): string[] {
  return items.map((item) => {
    const id = item?.id;
    if (typeof id !== "string" || UNSAFE_IDS.has(id)) throw new StrictReadError("incomplete");
    return id;
  });
}

/** The union of the top-level calendars and every group's, in the order first listed. */
async function listAllCalendars(reader: Reader): Promise<string[]> {
  const topLevel = await readAllPages<{ id?: string | null }>(
    reader,
    `${GRAPH_BASE_URL}/me/calendars?$select=id`,
    MAX_LIST_PAGES,
  );
  const groups = await readAllPages<{ id?: string | null }>(
    reader,
    `${GRAPH_BASE_URL}/me/calendarGroups?$select=id`,
    MAX_LIST_PAGES,
  );
  const ids = withinCap(new Set(idsOf(topLevel)));
  for (const groupId of idsOf(groups)) {
    const inGroup = await readAllPages<{ id?: string | null }>(
      reader,
      `${GRAPH_BASE_URL}/me/calendarGroups/${encodeURIComponent(groupId)}/calendars?$select=id`,
      MAX_LIST_PAGES,
    );
    for (const id of idsOf(inGroup)) ids.add(id);
    withinCap(ids);
  }
  return [...ids];
}

/** Too many calendars stop the listing as soon as they are seen. */
function withinCap(ids: Set<string>): Set<string> {
  if (ids.size > MAX_CALENDARS) throw new StrictReadError("too-large");
  return ids;
}

/**
 * Excluded event IDs per listed calendar of this account. An exclusion for a
 * calendar the account doesn't list can't be honoured, so the read is
 * incomplete rather than quietly wrong.
 */
function excludedIdsByCalendar(
  source: BusySource,
  exclude: readonly ExcludedEvent[],
  calendarIds: readonly string[],
): Map<string, Set<string>> {
  const listed = new Set(calendarIds);
  const byCalendar = new Map<string, Set<string>>();
  for (const entry of exclude) {
    if (entry.source !== source) continue;
    if (!listed.has(entry.calendarId)) throw new StrictReadError("incomplete");
    const ids = byCalendar.get(entry.calendarId) ?? new Set<string>();
    byCalendar.set(entry.calendarId, new Set([...ids, entry.eventId]));
  }
  return byCalendar;
}

function calendarViewUrl(window: BusyWindow, calendarId: string): string {
  return (
    `${GRAPH_BASE_URL}/me/calendars/${encodeURIComponent(calendarId)}/calendarView` +
    `?startDateTime=${encodeURIComponent(window.timeMin.toISOString())}` +
    `&endDateTime=${encodeURIComponent(window.timeMax.toISOString())}` +
    `&$top=${EVENT_PAGE_SIZE}&$select=${EVENT_SELECT}`
  );
}

async function calendarBusy(
  reader: Reader,
  calendarId: string,
  excludedIds: ReadonlySet<string> | undefined,
): Promise<Interval[]> {
  const busy: Interval[] = [];
  let url: string | null = calendarViewUrl(reader.window, calendarId);
  for (let page = 0; url !== null; page++) {
    if (page >= MAX_EVENT_PAGES) throw new StrictReadError("too-large");
    if (!keepsWindow(url, reader.window)) throw new StrictReadError("incomplete");
    const body = (await fetchPage(reader, url)) as GraphPage<BusyEvent>;
    const events = pageItems<BusyEvent>(body);
    keep(reader, events.length);
    busy.push(...busyIntervals(events, excludedIds));
    url = nextLinkOf(body);
  }
  return busy;
}

function busyIntervals(
  events: readonly BusyEvent[],
  excludedIds: ReadonlySet<string> | undefined,
): Interval[] {
  return events.flatMap((event) => {
    if (!countsAsBusy(event, excludedIds)) return [];
    const interval = event.isAllDay === true ? allDayInterval(event) : timedInterval(event);
    return interval ? [interval] : [];
  });
}

/**
 * False when a page link names a different window than the read's: a narrower
 * one would leave busy time unread. Every window parameter is checked, in any
 * letter case and however often it repeats. A link that names no window keeps
 * the request's own (Graph's links carry it, but that is not relied on).
 */
function keepsWindow(url: string, window: BusyWindow): boolean {
  for (const [name, value] of new URL(url).searchParams) {
    const key = name.toLowerCase();
    const expected =
      key === "startdatetime" ? window.timeMin : key === "enddatetime" ? window.timeMax : null;
    if (expected && windowInstant(value) !== expected.getTime()) return false;
  }
  return true;
}

/**
 * A window time from a link, in ms. A value with no offset is UTC (the read
 * asks in UTC), never the server's own zone, and a `+hh:mm` offset whose plus
 * came back as a space (query decoding) is read as the plus it was.
 */
function windowInstant(value: string): number {
  const restored = value.trim().replace(/ (\d{2}:?\d{2})$/, "+$1");
  return Date.parse(hasExplicitOffset(restored) ? restored : `${restored}Z`);
}

/**
 * Cancelled, free, working-elsewhere and declined events are not busy. An
 * excluded ID is dropped only by its exact ID and only on an event the user
 * organizes (Klorn's own hold); an invite that carries the same ID stays busy.
 */
function countsAsBusy(event: BusyEvent, excludedIds: ReadonlySet<string> | undefined): boolean {
  if (event.isCancelled === true) return false;
  if (NOT_BUSY_SHOW_AS.has(event.showAs ?? "")) return false;
  if (event.responseStatus?.response === "declined") return false;
  return !(excludedIds && event.id && excludedIds.has(event.id) && event.isOrganizer === true);
}

/**
 * A busy interval, or null for a zero-length one (no time taken). Unreadable
 * times and an end before the start make the read incomplete.
 */
function checkedInterval(start: Date | null, end: Date | null): Interval | null {
  if (
    !start ||
    !end ||
    Number.isNaN(start.getTime()) ||
    Number.isNaN(end.getTime()) ||
    end < start
  ) {
    throw new StrictReadError("incomplete");
  }
  return start.getTime() === end.getTime() ? null : { start, end };
}

function timedInterval(event: BusyEvent): Interval | null {
  return checkedInterval(instantOf(event.start, UTC), instantOf(event.end, UTC));
}

/**
 * An all-day event runs midnight to midnight in the zone it was created in.
 * - A value Graph already moved into UTC (no longer midnight) is that instant.
 * - A midnight value is placed in the original zone (a Windows name).
 * - A midnight value in a zone that can't be named covers its dates in every
 *   zone: from the first date's midnight at UTC+14 to the end date's at UTC-12.
 *   Too wide is busy time that may be free; too narrow could book over it.
 */
function allDayInterval(event: BusyEvent): Interval | null {
  const startZone = event.originalStartTimeZone;
  const endZone = event.originalEndTimeZone ?? startZone;
  return checkedInterval(
    allDayEdge(event.start, startZone, -MAX_AHEAD_MS),
    allDayEdge(event.end, endZone, MAX_BEHIND_MS),
  );
}

function allDayEdge(
  value: GraphEvent["start"],
  originalZone: string | null | undefined,
  unknownZoneShiftMs: number,
): Date | null {
  const dateTime = value?.dateTime ?? "";
  if (!MIDNIGHT.test(dateTime)) return instantOf(value, UTC);
  const date = dateTime.match(ISO_DATE)?.[1];
  if (!date) return null;
  const zone = ianaZoneOf(originalZone);
  if (zone) return naiveLocalToUtc(`${date}T00:00`, zone);
  return new Date(Date.parse(`${date}T00:00:00Z`) + unknownZoneShiftMs);
}
