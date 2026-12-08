import { describe, expect, it, vi } from "vitest";
import type { GoogleBusyApi } from "../pim/busy-strict/google-busy-strict.js";
import type { OutlookBusyApi } from "../pim/busy-strict/outlook-busy-strict.js";
import {
  readBusyStrict,
  type StrictBusyDeps,
  type StrictLinkedAccount,
} from "../pim/busy-strict/read-busy-strict.js";

const WINDOW = {
  timeMin: new Date("2026-12-10T00:00:00Z"),
  timeMax: new Date("2026-12-12T00:00:00Z"),
};

function googleApi(calendarId: string, busy: { start: string; end: string }[] = []): GoogleBusyApi {
  return {
    calendarList: { list: vi.fn(async () => ({ data: { items: [{ id: calendarId }] } })) },
    freebusy: {
      query: vi.fn(async () => ({ data: { calendars: { [calendarId]: { busy } } } })),
    },
    events: { list: vi.fn(async () => ({ data: { items: [], timeZone: "UTC" } })) },
  };
}

/** One Outlook calendar holding these busy events (UTC times). */
function outlookApi(busy: { start: string; end: string }[] = []): OutlookBusyApi {
  return {
    get: vi.fn(async (url: string) => {
      if (url.includes("/calendarView")) {
        return {
          value: busy.map((slot, i) => ({
            id: `o-${i}`,
            showAs: "busy",
            start: { dateTime: slot.start, timeZone: "UTC" },
            end: { dateTime: slot.end, timeZone: "UTC" },
          })),
        };
      }
      if (url.includes("/calendarGroups")) return { value: [] };
      return { value: [{ id: "cal-o" }] };
    }) as OutlookBusyApi["get"],
  };
}

function linked(overrides: Partial<StrictLinkedAccount> & { id: string }): StrictLinkedAccount {
  return { provider: "GOOGLE", needsReconnect: false, ...overrides };
}

function deps(overrides: Partial<StrictBusyDeps> = {}): StrictBusyDeps {
  return {
    primaryGoogle: vi.fn(async () => googleApi("me@example.com")),
    linkedAccounts: vi.fn(async () => []),
    linkedGoogle: vi.fn(async () => googleApi("other@example.com")),
    linkedOutlook: vi.fn(async () => outlookApi()),
    outlookEnabled: vi.fn(() => true),
    localEvents: vi.fn(async () => []),
    ...overrides,
  };
}

describe("readBusyStrict: every calendar source the user has, or nothing", () => {
  it("reads the primary Google account, every linked Google account and Klorn's local events", async () => {
    // Arrange
    const d = deps({
      primaryGoogle: vi.fn(async () =>
        googleApi("me@example.com", [
          { start: "2026-12-10T05:00:00Z", end: "2026-12-10T06:00:00Z" },
        ]),
      ),
      linkedAccounts: vi.fn(async () => [linked({ id: "la-1" })]),
      linkedGoogle: vi.fn(async () =>
        googleApi("work@example.com", [
          { start: "2026-12-10T01:00:00Z", end: "2026-12-10T02:00:00Z" },
        ]),
      ),
      localEvents: vi.fn(async () => [
        {
          id: "local-1",
          startTime: new Date("2026-12-11T03:00:00Z"),
          endTime: new Date("2026-12-11T04:00:00Z"),
        },
      ]),
    });

    // Act
    const result = await readBusyStrict("u-1", WINDOW, {}, d);

    // Assert
    expect(result).toEqual({
      ok: true,
      busy: [
        {
          start: new Date("2026-12-10T01:00:00Z"),
          end: new Date("2026-12-10T02:00:00Z"),
          source: "google:la-1",
        },
        {
          start: new Date("2026-12-10T05:00:00Z"),
          end: new Date("2026-12-10T06:00:00Z"),
          source: "google:primary",
        },
        {
          start: new Date("2026-12-11T03:00:00Z"),
          end: new Date("2026-12-11T04:00:00Z"),
          source: "local",
        },
      ],
      read: [
        { source: "google:primary", calendarId: "me@example.com", via: "freebusy" },
        { source: "google:la-1", calendarId: "work@example.com", via: "freebusy" },
        { source: "local", calendarId: "local", via: "rows" },
      ],
    });
    expect(d.localEvents).toHaveBeenCalledWith("u-1", WINDOW);
  });

  it("is unreadable when one linked Google account can't be read, even though the others could", async () => {
    const failing = googleApi("work@example.com");
    failing.calendarList.list = vi.fn(async () => {
      throw Object.assign(new Error("Forbidden"), { response: { status: 403 } });
    });
    const d = deps({
      linkedAccounts: vi.fn(async () => [linked({ id: "la-1" })]),
      linkedGoogle: vi.fn(async () => failing),
    });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "google:la-1",
      reason: "forbidden",
    });
  });

  it.each([
    ["ICLOUD", "icloud:la-o"],
    ["NAVER", "naver:la-o"],
    ["DEVICE", "device:la-o"],
  ] as const)("is unreadable while a %s calendar is connected: not read yet, so never assumed free", async (provider, source) => {
    const d = deps({ linkedAccounts: vi.fn(async () => [linked({ id: "la-o", provider })]) });

    const result = await readBusyStrict("u-1", WINDOW, {}, d);

    expect(result).toEqual({ ok: false, source, reason: "unsupported" });
    expect(d.primaryGoogle).not.toHaveBeenCalled();
  });

  it("reads a linked Outlook account through the strict Outlook reader, under its own source", async () => {
    const d = deps({
      linkedAccounts: vi.fn(async () => [linked({ id: "la-o", provider: "OUTLOOK" })]),
      linkedOutlook: vi.fn(async () =>
        outlookApi([{ start: "2026-12-10T07:00:00", end: "2026-12-10T08:00:00" }]),
      ),
    });

    const result = await readBusyStrict("u-1", WINDOW, {}, d);

    expect(result.ok && result.busy).toEqual([
      {
        start: new Date("2026-12-10T07:00:00Z"),
        end: new Date("2026-12-10T08:00:00Z"),
        source: "outlook:la-o",
      },
    ]);
    expect(result.ok && result.read).toContainEqual({
      source: "outlook:la-o",
      calendarId: "cal-o",
      via: "events",
    });
    expect(d.linkedOutlook).toHaveBeenCalledWith("u-1", expect.objectContaining({ id: "la-o" }));
    expect(d.linkedGoogle).not.toHaveBeenCalled();
  });

  it("is unreadable while an Outlook calendar is connected but Outlook calendars are switched off", async () => {
    const d = deps({
      linkedAccounts: vi.fn(async () => [linked({ id: "la-o", provider: "OUTLOOK" })]),
      outlookEnabled: vi.fn(() => false),
    });

    const result = await readBusyStrict("u-1", WINDOW, {}, d);

    expect(result).toEqual({ ok: false, source: "outlook:la-o", reason: "unsupported" });
    expect(d.linkedOutlook).not.toHaveBeenCalled();
    expect(d.primaryGoogle).not.toHaveBeenCalled();
  });

  it("is unreadable when a linked Outlook account waits for reconnection, without trying it", async () => {
    const d = deps({
      linkedAccounts: vi.fn(async () => [
        linked({ id: "la-o", provider: "OUTLOOK", needsReconnect: true }),
      ]),
    });

    const result = await readBusyStrict("u-1", WINDOW, {}, d);

    expect(result).toEqual({ ok: false, source: "outlook:la-o", reason: "needs-reconnect" });
    expect(d.linkedOutlook).not.toHaveBeenCalled();
  });

  it.each([
    ["has no usable token", async () => null, "not-connected"],
    [
      "can't be looked up",
      async () => {
        throw new Error("db down");
      },
      "error",
    ],
  ] as const)("is unreadable when a linked Outlook account %s", async (_label, connect, reason) => {
    const d = deps({
      linkedAccounts: vi.fn(async () => [linked({ id: "la-o", provider: "OUTLOOK" })]),
      linkedOutlook: vi.fn(connect),
    });

    const result = await readBusyStrict("u-1", WINDOW, {}, d);

    expect(result).toEqual({ ok: false, source: "outlook:la-o", reason });
  });

  it("is unreadable when a linked Google account waits for reconnection, without trying it", async () => {
    const d = deps({
      linkedAccounts: vi.fn(async () => [linked({ id: "la-1", needsReconnect: true })]),
    });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "google:la-1",
      reason: "needs-reconnect",
    });
    expect(d.linkedGoogle).not.toHaveBeenCalled();
  });

  it("is unreadable when a linked Google account has no usable token", async () => {
    const d = deps({
      linkedAccounts: vi.fn(async () => [linked({ id: "la-1" })]),
      linkedGoogle: vi.fn(async () => null),
    });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "google:la-1",
      reason: "not-connected",
    });
  });

  it("is unreadable when the user's Google login exists but can't be used", async () => {
    const d = deps({ primaryGoogle: vi.fn(async () => null) });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "google:primary",
      reason: "not-connected",
    });
  });

  it("is unreadable when looking up the user's Google login fails", async () => {
    const d = deps({
      primaryGoogle: vi.fn(async () => {
        throw new Error("db down");
      }),
    });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "google:primary",
      reason: "error",
    });
  });

  it("reads linked Google accounts alone when the user has no Google login", async () => {
    const d = deps({
      primaryGoogle: vi.fn(async () => "none" as const),
      linkedAccounts: vi.fn(async () => [linked({ id: "la-1" })]),
    });

    const result = await readBusyStrict("u-1", WINDOW, {}, d);

    expect(result.ok && result.read.map((entry) => entry.source)).toEqual(["google:la-1", "local"]);
  });

  it("is unreadable when the user has no calendar at all: Klorn's local events alone are not a calendar", async () => {
    const d = deps({ primaryGoogle: vi.fn(async () => "none" as const) });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "calendars",
      reason: "no-calendars",
    });
  });

  it("is unreadable when local events can't be read", async () => {
    const d = deps({
      localEvents: vi.fn(async () => {
        throw new Error("db down");
      }),
    });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "local",
      reason: "error",
    });
  });

  it("is unreadable when the linked account list can't be read", async () => {
    const d = deps({
      linkedAccounts: vi.fn(async () => {
        throw new Error("db down");
      }),
    });

    expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
      ok: false,
      source: "linked",
      reason: "error",
    });
  });

  it("drops a local event only by its own ID", async () => {
    const d = deps({
      localEvents: vi.fn(async () => [
        {
          id: "hold",
          startTime: new Date("2026-12-10T05:00:00Z"),
          endTime: new Date("2026-12-10T06:00:00Z"),
        },
        {
          id: "other",
          startTime: new Date("2026-12-10T05:00:00Z"),
          endTime: new Date("2026-12-10T06:00:00Z"),
        },
      ]),
    });

    const result = await readBusyStrict(
      "u-1",
      WINDOW,
      { exclude: [{ source: "local", calendarId: "local", eventId: "hold" }] },
      d,
    );

    expect(result.ok && result.busy.filter((interval) => interval.source === "local")).toHaveLength(
      1,
    );
  });

  it("shares one deadline across every account: two 31-second accounts run out of time on the second", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-09T00:00:00Z"));
    try {
      const slowList = (calendarId: string) =>
        vi.fn(async () => {
          vi.setSystemTime(new Date(Date.now() + 31_000));
          return { data: { items: [{ id: calendarId }] } };
        });
      const primary = googleApi("me@example.com");
      primary.calendarList.list = slowList("me@example.com");
      const work = googleApi("work@example.com");
      work.calendarList.list = slowList("work@example.com");
      const d = deps({
        primaryGoogle: vi.fn(async () => primary),
        linkedAccounts: vi.fn(async () => [linked({ id: "la-1" })]),
        linkedGoogle: vi.fn(async () => work),
      });

      expect(await readBusyStrict("u-1", WINDOW, {}, d)).toEqual({
        ok: false,
        source: "google:la-1",
        reason: "timeout",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["an end before the start", { timeMin: WINDOW.timeMax, timeMax: WINDOW.timeMin }],
    ["an invalid date", { timeMin: new Date(Number.NaN), timeMax: WINDOW.timeMax }],
    [
      "a span over 62 days",
      { timeMin: WINDOW.timeMin, timeMax: new Date(WINDOW.timeMin.getTime() + 63 * 86_400_000) },
    ],
  ])("refuses a window with %s before reading anything", async (_label, window) => {
    const d = deps();

    expect(await readBusyStrict("u-1", window, {}, d)).toEqual({
      ok: false,
      source: "window",
      reason: "bad-window",
    });
    expect(d.primaryGoogle).not.toHaveBeenCalled();
  });
});
