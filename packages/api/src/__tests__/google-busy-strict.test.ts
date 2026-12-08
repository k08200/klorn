import { describe, expect, it, vi } from "vitest";
import { type GoogleBusyApi, readGoogleBusyStrict } from "../pim/busy-strict/google-busy-strict.js";

const WINDOW = {
  timeMin: new Date("2026-12-10T00:00:00Z"),
  timeMax: new Date("2026-12-12T00:00:00Z"),
};
const SOURCE = "google:primary";

type Page<T> = { items?: T[]; nextPageToken?: string };

function fakeApi(opts: {
  calendarPages?: Page<{ id?: string; accessRole?: string; deleted?: boolean }>[];
  freebusy?: (
    ids: string[],
  ) => Record<string, { busy?: { start?: string; end?: string }[]; errors?: unknown[] }>;
  events?: Record<string, { pages: Page<Record<string, unknown>>[]; timeZone?: string }>;
  calendarListError?: unknown;
  freebusyError?: unknown;
  eventsError?: unknown;
}) {
  const calendarListList = vi.fn(async (params: { pageToken?: string }) => {
    if (opts.calendarListError) throw opts.calendarListError;
    const pages = opts.calendarPages ?? [
      { items: [{ id: "me@example.com", accessRole: "owner" }] },
    ];
    const index = params.pageToken ? Number(params.pageToken) : 0;
    return { data: pages[index] ?? {} };
  });
  const freebusyQuery = vi.fn(async (params: { requestBody: { items: { id: string }[] } }) => {
    if (opts.freebusyError) throw opts.freebusyError;
    const ids = params.requestBody.items.map((item) => item.id);
    const calendars = opts.freebusy
      ? opts.freebusy(ids)
      : Object.fromEntries(ids.map((id) => [id, { busy: [] }]));
    return { data: { calendars } };
  });
  const eventsList = vi.fn(async (params: { calendarId: string; pageToken?: string }) => {
    if (opts.eventsError) throw opts.eventsError;
    const entry = opts.events?.[params.calendarId];
    if (!entry) throw Object.assign(new Error("Not Found"), { response: { status: 404 } });
    const index = params.pageToken ? Number(params.pageToken) : 0;
    return { data: { ...(entry.pages[index] ?? {}), timeZone: entry.timeZone } };
  });
  const api: GoogleBusyApi = {
    calendarList: { list: calendarListList },
    freebusy: { query: freebusyQuery },
    events: { list: eventsList },
  };
  return { api, calendarListList, freebusyQuery, eventsList };
}

describe("readGoogleBusyStrict: every calendar, or nothing", () => {
  it("reads every calendar on every calendarList page, read-only ones included, and returns their busy time", async () => {
    // Arrange
    const { api, calendarListList, freebusyQuery } = fakeApi({
      calendarPages: [
        { items: [{ id: "me@example.com", accessRole: "owner" }], nextPageToken: "1" },
        { items: [{ id: "team@group.calendar.google.com", accessRole: "reader" }] },
      ],
      freebusy: (ids) =>
        Object.fromEntries(
          ids.map((id) => [
            id,
            { busy: [{ start: "2026-12-10T05:00:00Z", end: "2026-12-10T06:00:00Z" }] },
          ]),
        ),
    });

    // Act
    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    // Assert
    expect(calendarListList).toHaveBeenCalledTimes(2);
    expect(calendarListList.mock.calls[0]?.[0]).toMatchObject({ showHidden: true });
    expect(calendarListList.mock.calls[0]?.[0]).not.toHaveProperty("minAccessRole");
    expect(freebusyQuery.mock.calls[0]?.[0].requestBody.items).toEqual([
      { id: "me@example.com" },
      { id: "team@group.calendar.google.com" },
    ]);
    expect(result).toEqual({
      ok: true,
      busy: [
        {
          start: new Date("2026-12-10T05:00:00Z"),
          end: new Date("2026-12-10T06:00:00Z"),
          source: SOURCE,
        },
        {
          start: new Date("2026-12-10T05:00:00Z"),
          end: new Date("2026-12-10T06:00:00Z"),
          source: SOURCE,
        },
      ],
      read: [
        { source: SOURCE, calendarId: "me@example.com", via: "freebusy" },
        { source: SOURCE, calendarId: "team@group.calendar.google.com", via: "freebusy" },
      ],
    });
  });

  it("puts a time limit on every Google request and never lets the client retry on its own", async () => {
    const { api, calendarListList, freebusyQuery } = fakeApi({});

    await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    for (const call of [calendarListList.mock.calls[0], freebusyQuery.mock.calls[0]]) {
      expect(call?.[1]).toEqual({ timeout: expect.any(Number), retry: false });
    }
  });

  it("asks freebusy about at most 50 calendars at a time", async () => {
    const items = Array.from({ length: 120 }, (_, i) => ({
      id: `c${i}@group.calendar.google.com`,
      accessRole: "reader",
    }));
    const { api, freebusyQuery } = fakeApi({ calendarPages: [{ items }] });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    expect(freebusyQuery.mock.calls.map((call) => call[0].requestBody.items.length)).toEqual([
      50, 50, 20,
    ]);
    expect(result.ok && result.read).toHaveLength(120);
  });

  it("is unreadable when the account lists no calendar at all", async () => {
    const { api } = fakeApi({ calendarPages: [{ items: [] }] });

    expect(await readGoogleBusyStrict(api, SOURCE, WINDOW, [])).toEqual({
      ok: false,
      source: SOURCE,
      reason: "no-calendars",
    });
  });

  it("is unreadable when the calendar list never ends (more pages than the cap)", async () => {
    const pages = Array.from({ length: 30 }, (_, i) => ({
      items: [{ id: `c${i}@group.calendar.google.com` }],
      nextPageToken: String(i + 1),
    }));
    const { api } = fakeApi({ calendarPages: pages });

    expect(await readGoogleBusyStrict(api, SOURCE, WINDOW, [])).toEqual({
      ok: false,
      source: SOURCE,
      reason: "too-large",
    });
  });

  it("reads a calendar freebusy answered with an error from its full event list instead, never skips it", async () => {
    // A birthday or holiday calendar may answer freebusy with an inline error.
    const { api, eventsList } = fakeApi({
      calendarPages: [
        {
          items: [
            { id: "me@example.com", accessRole: "owner" },
            { id: "addressbook#contacts@group.v.calendar.google.com", accessRole: "reader" },
          ],
        },
      ],
      freebusy: (ids) => ({
        [ids[0] as string]: { busy: [] },
        [ids[1] as string]: { errors: [{ domain: "global", reason: "notFound" }] },
      }),
      events: {
        "addressbook#contacts@group.v.calendar.google.com": {
          timeZone: "Asia/Seoul",
          pages: [
            {
              items: [
                {
                  id: "bday",
                  status: "confirmed",
                  transparency: "transparent",
                  start: { date: "2026-12-10" },
                  end: { date: "2026-12-11" },
                },
              ],
            },
          ],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    expect(eventsList).toHaveBeenCalledWith(
      expect.objectContaining({
        calendarId: "addressbook#contacts@group.v.calendar.google.com",
        singleEvents: true,
        timeMin: WINDOW.timeMin.toISOString(),
        timeMax: WINDOW.timeMax.toISOString(),
      }),
      { timeout: expect.any(Number), retry: false },
    );
    expect(result).toEqual({
      ok: true,
      busy: [],
      read: [
        { source: SOURCE, calendarId: "me@example.com", via: "freebusy" },
        {
          source: SOURCE,
          calendarId: "addressbook#contacts@group.v.calendar.google.com",
          via: "events",
        },
      ],
    });
  });

  it("reads a calendar freebusy left out of its answer from the event list too", async () => {
    const { api } = fakeApi({
      calendarPages: [{ items: [{ id: "a@example.com" }, { id: "b@group.calendar.google.com" }] }],
      freebusy: (ids) => ({ [ids[0] as string]: { busy: [] } }),
      events: { "b@group.calendar.google.com": { timeZone: "UTC", pages: [{ items: [] }] } },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    expect(result.ok && result.read.map((entry) => entry.via)).toEqual(["freebusy", "events"]);
  });

  it("is unreadable when a calendar fails both freebusy and the event list", async () => {
    const { api } = fakeApi({
      calendarPages: [{ items: [{ id: "a@example.com" }, { id: "x@group.calendar.google.com" }] }],
      freebusy: (ids) => ({
        [ids[0] as string]: { busy: [] },
        [ids[1] as string]: { errors: [{ reason: "internalError" }] },
      }),
    });

    expect(await readGoogleBusyStrict(api, SOURCE, WINDOW, [])).toEqual({
      ok: false,
      source: SOURCE,
      reason: "error",
    });
  });

  it.each([
    ["auth", Object.assign(new Error("invalid_grant"), { response: { status: 401 } })],
    ["forbidden", Object.assign(new Error("Forbidden"), { response: { status: 403 } })],
    ["timeout", Object.assign(new Error("timeout of 10000ms exceeded"), { code: "ETIMEDOUT" })],
    ["error", new Error("socket hang up")],
  ])("names the reason (%s) when listing calendars fails, and reads nothing else", async (reason, error) => {
    const { api, freebusyQuery } = fakeApi({ calendarListError: error });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    expect(result).toEqual({ ok: false, source: SOURCE, reason });
    expect(freebusyQuery).not.toHaveBeenCalled();
  });

  it("is unreadable when freebusy itself fails: a 403 never narrows the read to the primary calendar", async () => {
    const { api, eventsList } = fakeApi({
      freebusyError: Object.assign(new Error("Forbidden"), { response: { status: 403 } }),
    });

    expect(await readGoogleBusyStrict(api, SOURCE, WINDOW, [])).toEqual({
      ok: false,
      source: SOURCE,
      reason: "forbidden",
    });
    expect(eventsList).not.toHaveBeenCalled();
  });

  it("drops only the excluded event, by ID, reading that calendar's event list; an event at the same time stays busy", async () => {
    const { api, freebusyQuery } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "UTC",
          pages: [
            {
              items: [
                {
                  id: "klorn-hold-1",
                  status: "tentative",
                  organizer: { self: true },
                  start: { dateTime: "2026-12-10T05:00:00Z" },
                  end: { dateTime: "2026-12-10T06:00:00Z" },
                },
                {
                  id: "someone-else",
                  status: "confirmed",
                  start: { dateTime: "2026-12-10T05:00:00Z" },
                  end: { dateTime: "2026-12-10T06:00:00Z" },
                },
              ],
            },
          ],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "me@example.com", eventId: "klorn-hold-1" },
    ]);

    expect(freebusyQuery).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      busy: [
        {
          start: new Date("2026-12-10T05:00:00Z"),
          end: new Date("2026-12-10T06:00:00Z"),
          source: SOURCE,
        },
      ],
      read: [{ source: SOURCE, calendarId: "me@example.com", via: "events" }],
    });
  });

  it("ignores an exclusion meant for another account", async () => {
    const { api, freebusyQuery, eventsList } = fakeApi({});

    await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: "google:other", calendarId: "me@example.com", eventId: "x" },
    ]);

    expect(freebusyQuery).toHaveBeenCalledTimes(1);
    expect(eventsList).not.toHaveBeenCalled();
  });
});

describe("readGoogleBusyStrict: what counts as busy in an event list", () => {
  async function busyFrom(
    items: Record<string, unknown>[],
    timeZone: string | null = "Asia/Seoul",
  ) {
    const { api } = fakeApi({
      events: { "me@example.com": { timeZone: timeZone ?? undefined, pages: [{ items }] } },
    });
    return readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "me@example.com", eventId: "not-here" },
    ]);
  }

  it("counts an all-day event marked busy (out of office) as the whole day in the calendar's time zone", async () => {
    const result = await busyFrom([
      {
        id: "ooo",
        eventType: "outOfOffice",
        start: { date: "2026-12-10" },
        end: { date: "2026-12-11" },
      },
    ]);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-09T15:00:00Z"),
        end: new Date("2026-12-10T15:00:00Z"),
        source: SOURCE,
      },
    ]);
  });

  it("leaves out cancelled events, events marked free, and events the user declined", async () => {
    const timed = {
      start: { dateTime: "2026-12-10T05:00:00Z" },
      end: { dateTime: "2026-12-10T06:00:00Z" },
    };

    const result = await busyFrom([
      { id: "c", status: "cancelled", ...timed },
      { id: "f", transparency: "transparent", ...timed },
      { id: "d", attendees: [{ self: true, responseStatus: "declined" }], ...timed },
      { id: "o", attendees: [{ self: false, responseStatus: "declined" }], ...timed },
    ]);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-10T05:00:00Z"),
        end: new Date("2026-12-10T06:00:00Z"),
        source: SOURCE,
      },
    ]);
  });

  it("is incomplete when an all-day event comes without the calendar's time zone", async () => {
    const result = await busyFrom(
      [{ id: "a", start: { date: "2026-12-10" }, end: { date: "2026-12-11" } }],
      null,
    );

    expect(result).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("is incomplete when a busy event has no readable start or end", async () => {
    const result = await busyFrom([{ id: "a", start: { dateTime: "nonsense" }, end: {} }]);

    expect(result).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("follows every page of the event list", async () => {
    const timed = (hour: number) => ({
      start: { dateTime: `2026-12-10T0${hour}:00:00Z` },
      end: { dateTime: `2026-12-10T0${hour}:30:00Z` },
    });
    const { api, eventsList } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "UTC",
          pages: [
            { items: [{ id: "1", ...timed(1) }], nextPageToken: "1" },
            { items: [{ id: "2", ...timed(2) }] },
          ],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "me@example.com", eventId: "x" },
    ]);

    expect(eventsList).toHaveBeenCalledTimes(2);
    expect(result.ok && result.busy).toHaveLength(2);
  });
});

describe("readGoogleBusyStrict: review fixes", () => {
  const timed = {
    start: { dateTime: "2026-12-10T05:00:00Z" },
    end: { dateTime: "2026-12-10T06:00:00Z" },
  };

  it('resolves an exclusion aimed at "primary" to the account\'s primary calendar', async () => {
    const { api, freebusyQuery } = fakeApi({
      calendarPages: [{ items: [{ id: "me@example.com", primary: true } as { id: string }] }],
      events: {
        "me@example.com": {
          timeZone: "UTC",
          pages: [{ items: [{ id: "hold", organizer: { self: true }, ...timed }] }],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "primary", eventId: "hold" },
    ]);

    expect(freebusyQuery).not.toHaveBeenCalled();
    expect(result).toEqual({
      ok: true,
      busy: [],
      read: [{ source: SOURCE, calendarId: "me@example.com", via: "events" }],
    });
  });

  it("is incomplete when an exclusion names a calendar the account doesn't list", async () => {
    const { api } = fakeApi({});

    expect(
      await readGoogleBusyStrict(api, SOURCE, WINDOW, [
        { source: SOURCE, calendarId: "gone@group.calendar.google.com", eventId: "hold" },
      ]),
    ).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("drops an excluded ID only on an event the user organizes; someone else's event with that ID stays busy", async () => {
    const { api } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "UTC",
          pages: [{ items: [{ id: "hold", organizer: { self: false }, ...timed }] }],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "me@example.com", eventId: "hold" },
    ]);

    expect(result.ok && result.busy).toHaveLength(1);
  });

  it("does not drop the instances of a series whose master ID is excluded: only the exact ID", async () => {
    const { api } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "UTC",
          pages: [
            {
              items: [
                {
                  id: "hold_20261210T050000Z",
                  recurringEventId: "hold",
                  organizer: { self: true },
                  ...timed,
                },
              ],
            },
          ],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "me@example.com", eventId: "hold" },
    ]);

    expect(result.ok && result.busy).toHaveLength(1);
  });

  it("treats a zero-length event as no busy time instead of failing the read", async () => {
    const { api } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "UTC",
          pages: [
            {
              items: [
                {
                  id: "z",
                  start: { dateTime: "2026-12-10T05:00:00Z" },
                  end: { dateTime: "2026-12-10T05:00:00Z" },
                },
              ],
            },
          ],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "me@example.com", eventId: "x" },
    ]);

    expect(result).toEqual({
      ok: true,
      busy: [],
      read: [{ source: SOURCE, calendarId: "me@example.com", via: "events" }],
    });
  });

  it("is still incomplete for an event that ends before it starts", async () => {
    const { api } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "UTC",
          pages: [
            {
              items: [
                {
                  id: "b",
                  start: { dateTime: "2026-12-10T06:00:00Z" },
                  end: { dateTime: "2026-12-10T05:00:00Z" },
                },
              ],
            },
          ],
        },
      },
    });

    expect(
      await readGoogleBusyStrict(api, SOURCE, WINDOW, [
        { source: SOURCE, calendarId: "me@example.com", eventId: "x" },
      ]),
    ).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("is incomplete for a time zone name that doesn't exist", async () => {
    const { api } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "Not/AZone",
          pages: [
            { items: [{ id: "a", start: { date: "2026-12-10" }, end: { date: "2026-12-11" } }] },
          ],
        },
      },
    });

    expect(
      await readGoogleBusyStrict(api, SOURCE, WINDOW, [
        { source: SOURCE, calendarId: "me@example.com", eventId: "x" },
      ]),
    ).toEqual({ ok: false, source: SOURCE, reason: "incomplete" });
  });

  it("places an all-day event across a DST change at each day's own midnight", async () => {
    const { api } = fakeApi({
      events: {
        "me@example.com": {
          timeZone: "America/New_York",
          pages: [
            { items: [{ id: "a", start: { date: "2026-11-01" }, end: { date: "2026-11-02" } }] },
          ],
        },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [
      { source: SOURCE, calendarId: "me@example.com", eventId: "x" },
    ]);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-11-01T04:00:00Z"),
        end: new Date("2026-11-02T05:00:00Z"),
        source: SOURCE,
      },
    ]);
  });

  it("reads every calendar of a freebusy batch answered with no calendars from its event list", async () => {
    const { api, eventsList } = fakeApi({
      calendarPages: [{ items: [{ id: "a@example.com" }, { id: "b@example.com" }] }],
      freebusy: () => null as unknown as Record<string, never>,
      events: {
        "a@example.com": { timeZone: "UTC", pages: [{ items: [] }] },
        "b@example.com": { timeZone: "UTC", pages: [{ items: [] }] },
      },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    expect(eventsList).toHaveBeenCalledTimes(2);
    expect(result.ok && result.read.map((entry) => entry.via)).toEqual(["events", "events"]);
  });

  it("never takes an inherited property for an answer (a calendar named like one)", async () => {
    const { api, eventsList } = fakeApi({
      calendarPages: [{ items: [{ id: "constructor" }] }],
      freebusy: () => ({}),
      events: { constructor: { timeZone: "UTC", pages: [{ items: [{ id: "e", ...timed }] }] } },
    });

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, []);

    expect(eventsList).toHaveBeenCalledTimes(1);
    expect(result.ok && result.busy).toHaveLength(1);
  });

  it("stops with timeout, before any request, once the read's deadline has passed", async () => {
    const { api, calendarListList } = fakeApi({});

    const result = await readGoogleBusyStrict(api, SOURCE, WINDOW, [], Date.now() - 1);

    expect(result).toEqual({ ok: false, source: SOURCE, reason: "timeout" });
    expect(calendarListList).not.toHaveBeenCalled();
  });

  it("never gives one request more time than the read has left", async () => {
    const { api, calendarListList } = fakeApi({});

    await readGoogleBusyStrict(api, SOURCE, WINDOW, [], Date.now() + 3_000);

    const timeout = calendarListList.mock.calls[0]?.[1].timeout ?? 0;
    expect(timeout).toBeGreaterThan(0);
    expect(timeout).toBeLessThanOrEqual(3_000);
  });

  it("is too-large past the cap on busy intervals", async () => {
    const many = Array.from({ length: 50_001 }, (_, i) => ({
      start: new Date(Date.UTC(2026, 11, 10, 0, 0, i)).toISOString(),
      end: new Date(Date.UTC(2026, 11, 10, 0, 0, i + 1)).toISOString(),
    }));
    const { api } = fakeApi({ freebusy: (ids) => ({ [ids[0] as string]: { busy: many } }) });

    expect(await readGoogleBusyStrict(api, SOURCE, WINDOW, [])).toEqual({
      ok: false,
      source: SOURCE,
      reason: "too-large",
    });
  });
});
