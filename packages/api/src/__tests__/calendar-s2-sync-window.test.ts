/**
 * Calendar-chat-accuracy plan, S2 / R9: the sync window.
 *
 *   - Every sync lists the past 60 days through the next 400, capped at 2,500
 *     events per account.
 *   - Google's listing follows nextPageToken until that cap, a page at a time,
 *     and a small listing (the agent's "next N events") stays one request.
 *   - The window reconcile (CalDAV / Outlook) is handed the listing of that same
 *     window, so nothing outside it is removed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  eventsList: vi.fn(),
  removeRowsMissingFromWindow: vi.fn(),
  upsertLinkedEventRow: vi.fn(),
  upsertGoogleEventRow: vi.fn(),
}));

vi.mock("googleapis", () => ({
  google: { calendar: vi.fn(() => ({ events: { list: m.eventsList } })) },
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthedClient: vi.fn(async () => ({})),
  buildLinkedCalendarClient: vi.fn(),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: {}, INTERACTIVE_TX_OPTIONS: {} }));
vi.mock("../pim/calendar-rows.js", () => ({
  PRIMARY_CALENDAR_REF_ID: "primary",
  upsertGoogleEventRow: m.upsertGoogleEventRow,
  upsertLinkedEventRow: m.upsertLinkedEventRow,
}));
vi.mock("../pim/calendar-window-reconcile.js", () => ({
  removeRowsMissingFromWindow: m.removeRowsMissingFromWindow,
}));
vi.mock("../pim/calendar-cancellation.js", () => ({
  reconcileCancelledEvents: vi.fn(async () => undefined),
  removeCancelledGoogleEventRows: vi.fn(async () => ({ removed: 0, resolved: 0 })),
}));

import {
  googleSessionFromClient,
  LIST_MAX_PAGES,
  LIST_PAGE_SIZE,
} from "../pim/calendar-providers/google.js";
import type {
  CalendarListQuery,
  CalendarSession,
  CalendarWindowListing,
} from "../pim/calendar-providers/types.js";
import {
  CALENDAR_SYNC_MAX_RESULTS,
  CALENDAR_SYNC_PAST_DAYS,
  CALENDAR_SYNC_WINDOW_DAYS,
  syncLinkedCalendarWindow,
  syncPrimaryCalendarWindow,
  syncQuery,
} from "../pim/calendar-sync.js";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const ZONE = "America/Los_Angeles";
const AUTH = {} as Parameters<typeof googleSessionFromClient>[0];

function googleItem(id: number) {
  return {
    id: `g-${id}`,
    summary: `Event ${id}`,
    start: { dateTime: "2027-01-05T09:00:00-08:00" },
    end: { dateTime: "2027-01-05T10:00:00-08:00" },
  };
}

/** Pages of `size` items, `total` in all, each but the last with a nextPageToken. */
function pagedGoogle(total: number) {
  let served = 0;
  m.eventsList.mockImplementation(async (params: { maxResults: number }) => {
    const count = Math.min(params.maxResults, total - served);
    const items = Array.from({ length: count }, (_, k) => googleItem(served + k));
    served += count;
    return { data: { items, nextPageToken: served < total ? `tok-${served}` : undefined } };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  m.removeRowsMissingFromWindow.mockResolvedValue({ removed: 0, resolved: 0 });
});

describe("syncQuery", () => {
  it("covers the past 60 days through the next 400, capped at 2500, in the user's zone", () => {
    expect(CALENDAR_SYNC_PAST_DAYS).toBe(60);
    expect(CALENDAR_SYNC_WINDOW_DAYS).toBe(400);
    expect(CALENDAR_SYNC_MAX_RESULTS).toBe(2500);
    expect(syncQuery(NOW, ZONE)).toStrictEqual({
      timeMin: "2026-10-19T12:00:00.000Z",
      timeMax: "2028-01-22T12:00:00.000Z",
      maxResults: 2500,
      timeZone: ZONE,
    });
  });
});

describe("Google listEvents pagination", () => {
  it("follows nextPageToken until the listing ends", async () => {
    pagedGoogle(600);
    const events = await googleSessionFromClient(AUTH).listEvents(syncQuery(NOW, ZONE));

    expect(events).toHaveLength(600);
    expect(m.eventsList).toHaveBeenCalledTimes(3);
    const calls = m.eventsList.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(calls[0]).not.toHaveProperty("pageToken");
    expect(calls[1]).toMatchObject({ pageToken: "tok-250", maxResults: LIST_PAGE_SIZE });
    expect(calls[2]).toMatchObject({ pageToken: "tok-500" });
    for (const call of calls) {
      expect(call).toMatchObject({
        calendarId: "primary",
        timeMin: "2026-10-19T12:00:00.000Z",
        timeMax: "2028-01-22T12:00:00.000Z",
        singleEvents: true,
        orderBy: "startTime",
        timeZone: ZONE,
      });
    }
    expect(events[599]?.externalId).toBe("g-599");
  });

  it("stops at the cap even when Google has more", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    pagedGoogle(CALENDAR_SYNC_MAX_RESULTS + 400);
    const events = await googleSessionFromClient(AUTH).listEvents(syncQuery(NOW, ZONE));

    expect(events).toHaveLength(CALENDAR_SYNC_MAX_RESULTS);
    expect(m.eventsList).toHaveBeenCalledTimes(CALENDAR_SYNC_MAX_RESULTS / LIST_PAGE_SIZE);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("cap of 2500"));
    warn.mockRestore();
  });

  it("asks a last page for only what is left under the cap", async () => {
    pagedGoogle(1000);
    const events = await googleSessionFromClient(AUTH).listEvents({
      timeMin: NOW.toISOString(),
      maxResults: 300,
      timeZone: ZONE,
    });
    expect(events).toHaveLength(300);
    expect(m.eventsList.mock.calls.map((c) => (c[0] as { maxResults: number }).maxResults)).toEqual(
      [250, 50],
    );
  });

  it("keeps a small listing to one request of exactly its size", async () => {
    pagedGoogle(1000);
    const events = await googleSessionFromClient(AUTH).listEvents({
      timeMin: NOW.toISOString(),
      maxResults: 10,
    });
    expect(events).toHaveLength(10);
    expect(m.eventsList).toHaveBeenCalledTimes(1);
    expect(m.eventsList.mock.calls[0]?.[0]).toMatchObject({ maxResults: 10 });
  });

  it("never loops past the page bound on a token that does not end", async () => {
    m.eventsList.mockResolvedValue({ data: { items: [], nextPageToken: "again" } });
    expect(await googleSessionFromClient(AUTH).listEvents(syncQuery(NOW, ZONE))).toEqual([]);
    expect(m.eventsList).toHaveBeenCalledTimes(LIST_MAX_PAGES);
  });

  it("asks nothing for a cap of zero", async () => {
    expect(
      await googleSessionFromClient(AUTH).listEvents({ timeMin: NOW.toISOString(), maxResults: 0 }),
    ).toEqual([]);
    expect(m.eventsList).not.toHaveBeenCalled();
  });

  it("the primary sync writes every page's events", async () => {
    pagedGoogle(300);
    const written = await syncPrimaryCalendarWindow(googleSessionFromClient(AUTH), "u1", ZONE, NOW);
    expect(written).toBe(300);
    expect(m.upsertGoogleEventRow).toHaveBeenCalledTimes(300);
  });
});

describe("the window reconcile sees the sync's own window", () => {
  it("lists through listWindow with syncQuery and hands that listing to the reconcile", async () => {
    const listWindow = vi.fn(
      async (query: CalendarListQuery): Promise<CalendarWindowListing> => ({
        events: [],
        complete: true,
        window: { timeMin: query.timeMin, timeMax: query.timeMax ?? query.timeMin },
        listedAt: NOW,
        calendarKeys: ["cal-1"],
      }),
    );
    const session = {
      provider: "ICLOUD",
      listEvents: vi.fn(async () => []),
      listWindow,
    } as unknown as CalendarSession;

    await syncLinkedCalendarWindow(session, "u1", "acct-1", ZONE, NOW);

    expect(listWindow).toHaveBeenCalledWith(syncQuery(NOW, ZONE));
    expect(m.removeRowsMissingFromWindow).toHaveBeenCalledTimes(1);
    const listing = m.removeRowsMissingFromWindow.mock.calls[0]?.[3] as CalendarWindowListing;
    expect(listing.window).toEqual({
      timeMin: "2026-10-19T12:00:00.000Z",
      timeMax: "2028-01-22T12:00:00.000Z",
    });
  });
});
