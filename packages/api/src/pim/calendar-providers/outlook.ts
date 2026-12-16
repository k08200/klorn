/**
 * OUTLOOK implementation of CalendarProviderActions, read-only, over Microsoft
 * Graph (step C4 of docs/providers/unified-platform-plan.md).
 *
 * Reachable only for a linked OUTLOOK calendar account, and only while
 * OUTLOOK_CALENDAR_ENABLED and OUTLOOK_INBOX_ENABLED are both on: the
 * dispatcher (dispatch.ts) answers the unsupported result otherwise. The
 * account's tokens carry Calendars.Read and nothing else, so a write would be
 * refused by Microsoft itself; the write methods refuse first.
 *
 *   - events: outlook-events.ts (GET /me/calendarView). The sync lists through
 *     `listWindow`: calendarView expands every occurrence of the window, so a
 *     complete listing is the window's whole set and the C3 window reconcile
 *     removes the rows it lacks (an event deleted, or cancelled, after its first
 *     sync), with the same guards as CalDAV.
 *   - free/busy: outlook-freebusy.ts (POST /me/calendar/getSchedule)
 *   - tokens: outlook-token.ts
 */

import {
  calendarViewWindow,
  listCalendarView,
  readCalendarView,
  toProviderEvent,
} from "./outlook-events.js";
import { busyBlocksVia, peopleFreeBusyVia, primaryBusyVia } from "./outlook-freebusy.js";
import { GRAPH_BASE_URL, GraphRequestError, graphRequest } from "./outlook-graph.js";
import {
  createOutlookCalendarTokenSource,
  type OutlookCalendarTokenSource,
} from "./outlook-token.js";
import {
  type CalendarProviderActions,
  CalendarReadOnlyError,
  type CalendarSession,
  type ProviderCalendar,
} from "./types.js";

function refuseWrite(): Promise<never> {
  return Promise.reject(new CalendarReadOnlyError("OUTLOOK"));
}

const HTTP_UNAUTHORIZED = 401;

/** One calendar of GET /me/calendars, the fields asked for. */
interface GraphCalendar {
  id?: unknown;
  name?: unknown;
  hexColor?: unknown;
  isDefaultCalendar?: unknown;
}

/** The most calendars listed for one account (Graph's page; a mailbox has far fewer). */
const OUTLOOK_CALENDAR_PAGE = 50;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * The account's calendars with their colours (calendar redesign Phase 0). The
 * token carries Calendars.Read only, so none is writable from Klorn, whatever
 * Graph's `canEdit` says for the mailbox owner.
 */
export function toOutlookCalendars(items: readonly GraphCalendar[]): ProviderCalendar[] {
  const out: ProviderCalendar[] = [];
  for (const item of items) {
    if (typeof item.id !== "string" || item.id === "") continue;
    const name = typeof item.name === "string" && item.name.trim() ? item.name : "Calendar";
    out.push({
      id: item.id,
      name: name.slice(0, 200),
      color:
        typeof item.hexColor === "string" && HEX_COLOR.test(item.hexColor)
          ? item.hexColor.toLowerCase()
          : null,
      foregroundColor: null,
      primary: item.isDefaultCalendar === true,
      timeZone: null,
      writable: false,
    });
  }
  return out;
}

async function listOutlookCalendars(token: string): Promise<ProviderCalendar[]> {
  const url = `${GRAPH_BASE_URL}/me/calendars?$select=id,name,hexColor,isDefaultCalendar&$top=${OUTLOOK_CALENDAR_PAGE}`;
  const page = await graphRequest<{ value?: GraphCalendar[] }>(token, url, { method: "GET" });
  return toOutlookCalendars(Array.isArray(page.value) ? page.value : []);
}

/**
 * The one calendar an Outlook account lists (its default calendar), named like a
 * CalDAV collection key so the window reconcile can account for its rows.
 */
export const OUTLOOK_CALENDAR_KEY = "outlook:default";

/**
 * The most events a sync listing holds and can still be complete, like CalDAV's
 * cap: not Google's page of 100, or a busy month would turn every removal off.
 */
export const OUTLOOK_LISTING_MAX_EVENTS = 500;

/**
 * Run one Graph operation with the account's token. A 401 gets ONE forced refresh
 * and ONE retry with the new token before it is allowed to reach the failure
 * policy, which flags the account for reconnect: a token that still looked fresh
 * can be dead without the grant being revoked. A second 401, or a refresh that is
 * refused, propagates. The operations are reads, so repeating one is harmless.
 */
export async function withToken<T>(
  tokens: OutlookCalendarTokenSource,
  run: (token: string) => Promise<T>,
): Promise<T> {
  const token = await tokens.accessToken();
  try {
    return await run(token);
  } catch (err) {
    if (!(err instanceof GraphRequestError) || err.status !== HTTP_UNAUTHORIZED) throw err;
    const renewed = await tokens.renewAfterUnauthorized(token);
    if (renewed === null) throw err;
    return run(renewed);
  }
}

function outlookSession(tokens: OutlookCalendarTokenSource, accountEmail: string): CalendarSession {
  return {
    provider: "OUTLOOK",
    async listEvents(query) {
      if (query.maxResults < 1) return [];
      const events = await withToken(tokens, (token) => listCalendarView(token, query));
      return events.map((event) => toProviderEvent(event, query.timeZone));
    },
    async listWindow(query) {
      // Before the request, so a row a concurrent sync writes meanwhile is never
      // taken for a vanished one.
      const listedAt = new Date();
      const bounded = {
        ...query,
        maxResults: Math.max(query.maxResults, OUTLOOK_LISTING_MAX_EVENTS),
      };
      const listing = await withToken(tokens, (token) => readCalendarView(token, bounded));
      return {
        events: listing.events.map((event) => ({
          ...toProviderEvent(event, query.timeZone),
          calendarKey: OUTLOOK_CALENDAR_KEY,
        })),
        complete: listing.complete,
        window: calendarViewWindow(query),
        listedAt,
        calendarKeys: [OUTLOOK_CALENDAR_KEY],
      };
    },
    createEvent: refuseWrite,
    updateEvent: refuseWrite,
    deleteEvent: refuseWrite,
    async listCalendars() {
      return withToken(tokens, (token) => listOutlookCalendars(token));
    },
    async busyBlocks(window) {
      return withToken(tokens, (token) => busyBlocksVia(token, accountEmail, window));
    },
    async primaryBusyBlocks(window) {
      return withToken(tokens, (token) => primaryBusyVia(token, window));
    },
    async peopleFreeBusy(emails, window) {
      return withToken(tokens, (token) => peopleFreeBusyVia(token, emails, window));
    },
  };
}

export const outlookCalendarActions: CalendarProviderActions = {
  provider: "OUTLOOK",
  async connect(account) {
    // The primary calendar is the Google login; Outlook only ever links.
    if (account.linkedAccountId === null) return null;
    const tokens = createOutlookCalendarTokenSource(account.userId, account.linked);
    return tokens ? outlookSession(tokens, account.linked.email) : null;
  },
};
