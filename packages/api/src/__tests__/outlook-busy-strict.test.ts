import { afterEach, describe, expect, it, vi } from "vitest";
import {
  graphBusyApi,
  type OutlookBusyApi,
  readOutlookBusyStrict,
} from "../pim/busy-strict/outlook-busy-strict.js";
import type { ExcludedEvent } from "../pim/busy-strict/types.js";
import { GraphRequestError } from "../pim/calendar-providers/outlook-graph.js";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SOURCE = "outlook:la-1";
const WINDOW = {
  timeMin: new Date("2026-12-10T00:00:00Z"),
  timeMax: new Date("2026-12-12T00:00:00Z"),
};
const LATER = () => Date.now() + 60_000;

type Route = unknown | Error;

/**
 * A fake Graph: a full URL matches first (page links), then the path alone.
 * A route that is an Error rejects; an unknown URL rejects too, so a request the
 * test did not plan for fails loudly.
 */
function fakeApi(
  routes: Record<string, Route>,
): OutlookBusyApi & { get: ReturnType<typeof vi.fn> } {
  const get = vi.fn((url: string, _deadline: number): Promise<unknown> => {
    const path = url.split("?")[0] ?? url;
    const route = Object.hasOwn(routes, url)
      ? routes[url]
      : Object.hasOwn(routes, path)
        ? routes[path]
        : new Error(`unplanned request ${url}`);
    return route instanceof Error ? Promise.reject(route) : Promise.resolve(route);
  });
  return { get };
}

function view(calendarId: string): string {
  return `${GRAPH}/me/calendars/${encodeURIComponent(calendarId)}/calendarView`;
}

/** One calendar, no calendar groups beyond it, with these events. */
function oneCalendar(events: unknown[], calendarId = "cal-1"): Record<string, Route> {
  return {
    [`${GRAPH}/me/calendars`]: { value: [{ id: calendarId }] },
    [`${GRAPH}/me/calendarGroups`]: { value: [] },
    [view(calendarId)]: { value: events },
  };
}

function timed(id: string, start: string, end: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    isAllDay: false,
    showAs: "busy",
    start: { dateTime: start, timeZone: "UTC" },
    end: { dateTime: end, timeZone: "UTC" },
    ...extra,
  };
}

function read(api: OutlookBusyApi, exclude: readonly ExcludedEvent[] = [], deadline = LATER()) {
  return readOutlookBusyStrict(api, SOURCE, WINDOW, exclude, deadline);
}

describe("readOutlookBusyStrict: every Outlook calendar, or nothing", () => {
  it("reads every calendar of /me/calendars and of every calendar group, once each", async () => {
    // Arrange: cal-2 is listed twice (top level and its group); cal-3 only in a group.
    const api = fakeApi({
      [`${GRAPH}/me/calendars`]: { value: [{ id: "cal-1" }, { id: "cal-2" }] },
      [`${GRAPH}/me/calendarGroups`]: { value: [{ id: "grp-1" }] },
      [`${GRAPH}/me/calendarGroups/grp-1/calendars`]: { value: [{ id: "cal-2" }, { id: "cal-3" }] },
      [view("cal-1")]: {
        value: [timed("e1", "2026-12-10T01:00:00.0000000", "2026-12-10T02:00:00.0000000")],
      },
      [view("cal-2")]: { value: [] },
      [view("cal-3")]: {
        value: [timed("e3", "2026-12-11T05:00:00.0000000", "2026-12-11T06:00:00.0000000")],
      },
    });

    // Act
    const result = await read(api);

    // Assert
    expect(result).toEqual({
      ok: true,
      busy: [
        {
          start: new Date("2026-12-10T01:00:00Z"),
          end: new Date("2026-12-10T02:00:00Z"),
          source: SOURCE,
        },
        {
          start: new Date("2026-12-11T05:00:00Z"),
          end: new Date("2026-12-11T06:00:00Z"),
          source: SOURCE,
        },
      ],
      read: [
        { source: SOURCE, calendarId: "cal-1", via: "events" },
        { source: SOURCE, calendarId: "cal-2", via: "events" },
        { source: SOURCE, calendarId: "cal-3", via: "events" },
      ],
    });
    const viewCalls = api.get.mock.calls.filter(([url]) => String(url).includes("/calendarView"));
    expect(viewCalls).toHaveLength(3);
  });

  it("asks calendarView for the exact window, in UTC, with an encoded calendar id", async () => {
    const id = "AAMk/abc+def=";
    const api = fakeApi(oneCalendar([], id));

    await read(api);

    const url = String(api.get.mock.calls.find(([u]) => String(u).includes("/calendarView"))?.[0]);
    expect(url.startsWith(`${GRAPH}/me/calendars/AAMk%2Fabc%2Bdef%3D/calendarView?`)).toBe(true);
    expect(url).toContain(`startDateTime=${encodeURIComponent("2026-12-10T00:00:00.000Z")}`);
    expect(url).toContain(`endDateTime=${encodeURIComponent("2026-12-12T00:00:00.000Z")}`);
    expect(url).toContain("$top=1000");
    expect(url).toContain("$select=id,isAllDay,isCancelled,isOrganizer,showAs,responseStatus,");
  });

  it("follows every page of calendars, groups and events", async () => {
    const api = fakeApi({
      [`${GRAPH}/me/calendars`]: {
        value: [{ id: "cal-1" }],
        "@odata.nextLink": `${GRAPH}/me/calendars?$skip=10`,
      },
      [`${GRAPH}/me/calendars?$skip=10`]: { value: [{ id: "cal-2" }] },
      [`${GRAPH}/me/calendarGroups`]: {
        value: [],
        "@odata.nextLink": `${GRAPH}/me/calendarGroups?$skip=10`,
      },
      [`${GRAPH}/me/calendarGroups?$skip=10`]: { value: [] },
      [view("cal-1")]: {
        value: [],
        "@odata.nextLink": `${GRAPH}/me/calendars/cal-1/calendarView?$skiptoken=x`,
      },
      [`${GRAPH}/me/calendars/cal-1/calendarView?$skiptoken=x`]: {
        value: [timed("e2", "2026-12-10T03:00:00.0000000", "2026-12-10T04:00:00.0000000")],
      },
      [view("cal-2")]: { value: [] },
    });

    const result = await read(api);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-10T03:00:00Z"),
        end: new Date("2026-12-10T04:00:00Z"),
        source: SOURCE,
      },
    ]);
    expect(result.ok && result.read.map((r) => r.calendarId)).toEqual(["cal-1", "cal-2"]);
  });

  it("is too-large when the event pages never end", async () => {
    const endless = `${GRAPH}/me/calendars/cal-1/calendarView?$skiptoken=again`;
    const api = fakeApi({
      ...oneCalendar([]),
      [view("cal-1")]: { value: [], "@odata.nextLink": endless },
      [endless]: { value: [], "@odata.nextLink": endless },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "too-large" });
  });

  it("is too-large when the calendar pages never end", async () => {
    const endless = `${GRAPH}/me/calendars?$skip=again`;
    const api = fakeApi({
      [`${GRAPH}/me/calendars`]: { value: [], "@odata.nextLink": endless },
      [endless]: { value: [], "@odata.nextLink": endless },
      [`${GRAPH}/me/calendarGroups`]: { value: [] },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "too-large" });
  });

  it("refuses a page link that leaves Microsoft Graph: the read is unreadable, the link never fetched", async () => {
    const api = fakeApi({
      ...oneCalendar([]),
      [`${GRAPH}/me/calendars`]: {
        value: [{ id: "cal-1" }],
        "@odata.nextLink": "https://evil.example/x",
      },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "error" });
    expect(api.get.mock.calls.map(([u]) => String(u))).not.toContain("https://evil.example/x");
  });

  it("is no-calendars when the account lists none", async () => {
    const api = fakeApi({
      [`${GRAPH}/me/calendars`]: { value: [] },
      [`${GRAPH}/me/calendarGroups`]: { value: [] },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "no-calendars" });
  });

  it("is unreadable when one calendar of several can't be read, never skipping it", async () => {
    const api = fakeApi({
      [`${GRAPH}/me/calendars`]: { value: [{ id: "cal-1" }, { id: "shared" }] },
      [`${GRAPH}/me/calendarGroups`]: { value: [] },
      [view("cal-1")]: { value: [] },
      [view("shared")]: new GraphRequestError(403, "ErrorAccessDenied"),
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "forbidden" });
  });

  it.each([
    ["a 401", new GraphRequestError(401, "InvalidAuthenticationToken"), "auth"],
    ["a 429 throttle", new GraphRequestError(429, null), "error"],
    [
      "a refused refresh",
      Object.assign(new Error("invalid_grant: refused"), { code: "invalid_grant" }),
      "auth",
    ],
    [
      "a timeout",
      Object.assign(new Error("The operation timed out"), { name: "TimeoutError" }),
      "timeout",
    ],
  ])("names %s listing the calendar groups", async (_label, error, reason) => {
    const api = fakeApi({ ...oneCalendar([]), [`${GRAPH}/me/calendarGroups`]: error });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason });
  });

  it("starts no request after the deadline, and hands every request the read's one deadline", async () => {
    const late = fakeApi(oneCalendar([]));
    expect(await read(late, [], Date.now() - 1)).toEqual({
      ok: false,
      source: SOURCE,
      reason: "timeout",
    });
    expect(late.get).not.toHaveBeenCalled();

    const deadline = Date.now() + 4_000;
    const api = fakeApi(oneCalendar([]));
    await read(api, [], deadline);
    expect(api.get.mock.calls.length).toBeGreaterThan(0);
    for (const [, given] of api.get.mock.calls) expect(given).toBe(deadline);
  });

  it.each([
    ["no value", {}],
    ["a null value", { value: null }],
    ["a value that is not a list", { value: { id: "x" } }],
  ])("is incomplete when a calendarView page has %s, never 'no events'", async (_label, page) => {
    const api = fakeApi({ ...oneCalendar([]), [view("cal-1")]: page });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("is incomplete when a calendar list page has no value", async () => {
    const api = fakeApi({ ...oneCalendar([]), [`${GRAPH}/me/calendarGroups`]: {} });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it.each([
    ["no id", {}],
    ["an id that is not a string", { id: 42 }],
    ["an empty id", { id: "" }],
    ["a dot id", { id: "." }],
    ["a dot-dot id, which would climb the URL path", { id: ".." }],
  ])("is incomplete when a calendar has %s: it is never skipped or misread", async (_label, entry) => {
    const api = fakeApi({
      ...oneCalendar([]),
      [`${GRAPH}/me/calendars`]: { value: [{ id: "cal-1" }, entry] },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("is incomplete when a calendar group has a dot-dot id", async () => {
    const api = fakeApi({
      ...oneCalendar([]),
      [`${GRAPH}/me/calendarGroups`]: { value: [{ id: ".." }] },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("is incomplete when an event page link narrows the window it was asked for", async () => {
    const narrowed =
      `${GRAPH}/me/calendars/cal-1/calendarView?startDateTime=${encodeURIComponent("2026-12-11T00:00:00.000Z")}` +
      `&endDateTime=${encodeURIComponent("2026-12-12T00:00:00.000Z")}&$skip=10`;
    const api = fakeApi({
      ...oneCalendar([]),
      [view("cal-1")]: { value: [], "@odata.nextLink": narrowed },
      [narrowed]: { value: [] },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
    expect(api.get.mock.calls.map(([u]) => String(u))).not.toContain(narrowed);
  });

  it("follows an event page link that keeps the same window", async () => {
    const same =
      `${GRAPH}/me/calendars/cal-1/calendarView?startDateTime=${encodeURIComponent("2026-12-10T00:00:00.000Z")}` +
      `&endDateTime=${encodeURIComponent("2026-12-12T00:00:00.000Z")}&$skip=10`;
    const api = fakeApi({
      ...oneCalendar([]),
      [view("cal-1")]: { value: [], "@odata.nextLink": same },
      [same]: { value: [timed("e", "2026-12-10T01:00:00", "2026-12-10T02:00:00")] },
    });

    const result = await read(api);

    expect(result.ok && result.busy).toHaveLength(1);
  });

  it("follows a page link that repeats the window without a Z, with Graph's 7-digit fraction, on any server zone", async () => {
    vi.stubEnv("TZ", "Asia/Seoul");
    const same =
      `${GRAPH}/me/calendars/cal-1/calendarView?startDateTime=2026-12-10T00:00:00.0000000` +
      `&endDateTime=2026-12-12T00:00:00.0000000&$skip=10`;
    const api = fakeApi({
      ...oneCalendar([]),
      [view("cal-1")]: { value: [], "@odata.nextLink": same },
      [same]: { value: [timed("e", "2026-12-10T01:00:00", "2026-12-10T02:00:00")] },
    });

    const result = await read(api);
    vi.unstubAllEnvs();

    expect(result.ok && result.busy).toHaveLength(1);
  });

  it("follows a page link whose +00:00 offset came back with the plus as a space", async () => {
    const same =
      `${GRAPH}/me/calendars/cal-1/calendarView?startDateTime=2026-12-10T00:00:00+00:00` +
      `&endDateTime=2026-12-12T00:00:00+00:00&$skip=10`;
    const api = fakeApi({
      ...oneCalendar([]),
      [view("cal-1")]: { value: [], "@odata.nextLink": same },
      [same]: { value: [] },
    });

    expect((await read(api)).ok).toBe(true);
  });

  it.each([
    [
      "a window parameter in other letter case",
      `startdatetime=${encodeURIComponent("2026-12-11T00:00:00.000Z")}&$skip=10`,
    ],
    [
      "a second, narrower startDateTime",
      `startDateTime=${encodeURIComponent("2026-12-10T00:00:00.000Z")}` +
        `&startDateTime=${encodeURIComponent("2026-12-11T00:00:00.000Z")}&$skip=10`,
    ],
    ["an unreadable window", "startDateTime=soon&$skip=10"],
  ])("is incomplete for a page link with %s", async (_label, query) => {
    const link = `${GRAPH}/me/calendars/cal-1/calendarView?${query}`;
    const api = fakeApi({
      ...oneCalendar([]),
      [view("cal-1")]: { value: [], "@odata.nextLink": link },
      [link]: { value: [] },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("stops listing calendar groups once past 500 calendars, before reading the rest", async () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: `cal-${i}` }));
    const more = Array.from({ length: 300 }, (_, i) => ({ id: `grp-cal-${i}` }));
    const api = fakeApi({
      [`${GRAPH}/me/calendars`]: { value: many },
      [`${GRAPH}/me/calendarGroups`]: { value: [{ id: "g1" }, { id: "g2" }] },
      [`${GRAPH}/me/calendarGroups/g1/calendars`]: { value: more },
      [`${GRAPH}/me/calendarGroups/g2/calendars`]: { value: [] },
    });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "too-large" });
    expect(api.get.mock.calls.map(([u]) => String(u)).some((u) => u.includes("/g2/"))).toBe(false);
  });

  it("is too-large past 500 calendars", async () => {
    const many = Array.from({ length: 501 }, (_, i) => ({ id: `cal-${i}` }));
    const api = fakeApi({ ...oneCalendar([]), [`${GRAPH}/me/calendars`]: { value: many } });

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "too-large" });
    expect(api.get.mock.calls.some(([u]) => String(u).includes("/calendarView"))).toBe(false);
  });
});

describe("graphBusyApi: the read's deadline holds across token refresh and the 401 retry", () => {
  const fetchMock = vi.fn();

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  function ok(): Response {
    return new Response(JSON.stringify({ value: [] }), { status: 200 });
  }

  it("gives each Graph request at most 10 seconds, and no more than is left", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const timeouts: number[] = [];
    const spy = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockImplementation(async () => ok());
    const api = graphBusyApi({
      accessToken: vi.fn(async () => "tok"),
      renewAfterUnauthorized: vi.fn(async () => null),
    });

    await api.get(`${GRAPH}/me/calendars`, Date.now() + 60_000);
    await api.get(`${GRAPH}/me/calendars`, Date.now() + 3_000);

    for (const [ms] of spy.mock.calls) timeouts.push(Number(ms));
    spy.mockRestore();
    expect(timeouts).toHaveLength(2);
    expect(timeouts[0]).toBeLessThanOrEqual(10_000);
    expect(timeouts[1]).toBeLessThanOrEqual(3_000);
  });

  it("stops at the deadline while a token refresh is still running, without calling Graph", async () => {
    vi.stubGlobal("fetch", fetchMock);
    const api = graphBusyApi({
      accessToken: vi.fn(() => new Promise<string>(() => {})), // a refresh that never answers
      renewAfterUnauthorized: vi.fn(async () => null),
    });
    const started = Date.now();

    await expect(api.get(`${GRAPH}/me/calendars`, Date.now() + 50)).rejects.toMatchObject({
      reason: "timeout",
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry after a 401 once the renewal has used up the time left", async () => {
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 401 }));
    const api = graphBusyApi({
      accessToken: vi.fn(async () => "tok-1"),
      renewAfterUnauthorized: vi.fn(
        () => new Promise<string>((resolve) => setTimeout(() => resolve("tok-2"), 120)),
      ),
    });

    await expect(api.get(`${GRAPH}/me/calendars`, Date.now() + 60)).rejects.toMatchObject({
      reason: "timeout",
    });
    // Let the late renewal land: the retry it would have made must not reach Graph.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("which Outlook events are busy", () => {
  it.each([
    ["busy", true],
    ["tentative", true],
    ["oof", true],
    ["unknown", true],
    [undefined, true],
    ["free", false],
    ["workingElsewhere", false],
  ])("showAs %s busy: %s", async (showAs, busy) => {
    const api = fakeApi(
      oneCalendar([
        timed("e1", "2026-12-10T01:00:00.0000000", "2026-12-10T02:00:00.0000000", { showAs }),
      ]),
    );

    const result = await read(api);

    expect(result.ok && result.busy.length).toBe(busy ? 1 : 0);
  });

  it("leaves out cancelled events and ones the user declined", async () => {
    const api = fakeApi(
      oneCalendar([
        timed("c", "2026-12-10T01:00:00", "2026-12-10T02:00:00", { isCancelled: true }),
        timed("d", "2026-12-10T03:00:00", "2026-12-10T04:00:00", {
          responseStatus: { response: "declined" },
        }),
        timed("t", "2026-12-10T05:00:00", "2026-12-10T06:00:00", {
          responseStatus: { response: "tentativelyAccepted" },
        }),
      ]),
    );

    const result = await read(api);

    expect(result.ok && result.busy.map((b) => b.start.toISOString())).toEqual([
      "2026-12-10T05:00:00.000Z",
    ]);
  });

  it("reads a time in the zone Graph names, and an explicit offset as it is", async () => {
    const api = fakeApi(
      oneCalendar([
        {
          id: "seoul",
          showAs: "busy",
          start: { dateTime: "2026-12-10T10:00:00.0000000", timeZone: "Asia/Seoul" },
          end: { dateTime: "2026-12-10T11:00:00.0000000", timeZone: "Asia/Seoul" },
        },
        timed("offset", "2026-12-10T10:00:00+02:00", "2026-12-10T11:00:00+02:00"),
      ]),
    );

    const result = await read(api);

    expect(
      result.ok && result.busy.map((b) => [b.start.toISOString(), b.end.toISOString()]),
    ).toEqual([
      ["2026-12-10T01:00:00.000Z", "2026-12-10T02:00:00.000Z"],
      ["2026-12-10T08:00:00.000Z", "2026-12-10T09:00:00.000Z"],
    ]);
  });

  it.each([
    ["a missing start", { start: null }],
    ["an unreadable end", { end: { dateTime: "not a time", timeZone: "UTC" } }],
    ["an end before the start", { end: { dateTime: "2026-12-10T00:30:00", timeZone: "UTC" } }],
  ])("is incomplete for a busy event with %s", async (_label, broken) => {
    const api = fakeApi(
      oneCalendar([timed("e", "2026-12-10T01:00:00", "2026-12-10T02:00:00", broken)]),
    );

    expect(await read(api)).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("does not need the times of an event that is not busy", async () => {
    const api = fakeApi(oneCalendar([{ id: "free", showAs: "free", start: null, end: null }]));

    expect((await read(api)).ok).toBe(true);
  });

  it("places an all-day out-of-office day at midnight in the zone it was created in", async () => {
    const api = fakeApi(
      oneCalendar([
        {
          id: "vacation",
          isAllDay: true,
          showAs: "oof",
          start: { dateTime: "2026-12-11T00:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-12-12T00:00:00.0000000", timeZone: "UTC" },
          originalStartTimeZone: "Korea Standard Time",
          originalEndTimeZone: "Korea Standard Time",
        },
      ]),
    );

    const result = await read(api);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-10T15:00:00Z"),
        end: new Date("2026-12-11T15:00:00Z"),
        source: SOURCE,
      },
    ]);
  });

  it("reads an all-day day Graph already moved into UTC by its instants", async () => {
    const api = fakeApi(
      oneCalendar([
        {
          id: "vacation",
          isAllDay: true,
          showAs: "oof",
          start: { dateTime: "2026-12-10T15:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-12-11T15:00:00.0000000", timeZone: "UTC" },
          originalStartTimeZone: "Korea Standard Time",
        },
      ]),
    );

    const result = await read(api);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-10T15:00:00Z"),
        end: new Date("2026-12-11T15:00:00Z"),
        source: SOURCE,
      },
    ]);
  });

  it("widens an all-day day whose zone can't be named to cover that date in every zone", async () => {
    const api = fakeApi(
      oneCalendar([
        {
          id: "vacation",
          isAllDay: true,
          showAs: "busy",
          start: { dateTime: "2026-12-11T00:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-12-12T00:00:00.0000000", timeZone: "UTC" },
          originalStartTimeZone: "Customized Time Zone",
        },
      ]),
    );

    const result = await read(api);

    // From the date's midnight at UTC+14 to the end date's midnight at UTC-12.
    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-10T10:00:00Z"),
        end: new Date("2026-12-12T12:00:00Z"),
        source: SOURCE,
      },
    ]);
  });

  it("leaves out an all-day day marked free, such as a holiday", async () => {
    const api = fakeApi(
      oneCalendar([
        {
          id: "holiday",
          isAllDay: true,
          showAs: "free",
          start: { dateTime: "2026-12-11T00:00:00.0000000", timeZone: "UTC" },
          end: { dateTime: "2026-12-12T00:00:00.0000000", timeZone: "UTC" },
        },
      ]),
    );

    const result = await read(api);

    expect(result.ok && result.busy).toEqual([]);
  });
});

describe("leaving out Klorn's own events: by ID only", () => {
  const exclude = [{ source: SOURCE, calendarId: "cal-1", eventId: "hold-1" }];

  it("drops the excluded event the user organizes, and keeps another event at the same time", async () => {
    const api = fakeApi(
      oneCalendar([
        timed("hold-1", "2026-12-10T01:00:00", "2026-12-10T02:00:00", { isOrganizer: true }),
        timed("other", "2026-12-10T01:00:00", "2026-12-10T02:00:00", { isOrganizer: true }),
      ]),
    );

    const result = await read(api, exclude);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-10T01:00:00Z"),
        end: new Date("2026-12-10T02:00:00Z"),
        source: SOURCE,
      },
    ]);
  });

  it("keeps an event with the excluded ID that the user does not organize (an invite)", async () => {
    const api = fakeApi(
      oneCalendar([
        timed("hold-1", "2026-12-10T01:00:00", "2026-12-10T02:00:00", { isOrganizer: false }),
      ]),
    );

    const result = await read(api, exclude);

    expect(result.ok && result.busy).toHaveLength(1);
  });

  it("ignores exclusions for other sources, and is incomplete for one naming a calendar this account lacks", async () => {
    const elsewhere = [{ source: "google:primary", calendarId: "nope", eventId: "x" }];
    expect((await read(fakeApi(oneCalendar([])), elsewhere)).ok).toBe(true);

    const missing = [{ source: SOURCE, calendarId: "cal-9", eventId: "x" }];
    expect(await read(fakeApi(oneCalendar([])), missing)).toEqual({
      ok: false,
      source: SOURCE,
      reason: "incomplete",
    });
  });
});
