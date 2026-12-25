/**
 * The provider half of calendar redesign Phase 0: Google writes to a named
 * calendar with an explicit sendUpdates, lists calendars with colours (a linked
 * grant writes nothing), finds and moves events; Outlook lists its calendars,
 * none writable. Plus the `send_invites` floor hash.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  insert: vi.fn(),
  patch: vi.fn(),
  get: vi.fn(),
  move: vi.fn(),
  del: vi.fn(),
  calendarList: vi.fn(),
}));

vi.mock("googleapis", () => ({
  google: {
    calendar: vi.fn(() => ({
      events: { insert: m.insert, patch: m.patch, get: m.get, move: m.move, delete: m.del },
      calendarList: { list: m.calendarList },
    })),
  },
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthedClient: vi.fn(async () => ({})),
  buildLinkedCalendarClient: vi.fn(() => ({ client: {} })),
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { sendInvitesPayloadHash } from "../judge/attention-floor.js";
import {
  googleCalendarActions,
  googleSessionFromClient,
  toProviderCalendars,
} from "../pim/calendar-providers/google.js";
import { toOutlookCalendars } from "../pim/calendar-providers/outlook.js";

beforeEach(() => {
  vi.clearAllMocks();
  m.insert.mockResolvedValue({ data: { id: "e1", start: {}, end: {} } });
  m.patch.mockResolvedValue({ data: { start: {}, end: {} } });
});

const create = {
  summary: "Review",
  startTime: "2026-12-20T10:00:00",
  endTime: "2026-12-20T11:00:00",
  allDay: false,
  timeZone: "Asia/Seoul",
};

describe("Google createEvent", () => {
  it("writes to the named calendar and adds guests silently with sendUpdates none", async () => {
    const session = googleSessionFromClient({} as never);
    await session.createEvent({
      ...create,
      attendees: ["a@b.com"],
      calendarId: "work@corp.com",
      sendUpdates: "none",
    });
    expect(m.insert).toHaveBeenCalledWith(
      expect.objectContaining({ calendarId: "work@corp.com", sendUpdates: "none" }),
    );
    expect(m.insert.mock.calls[0][0].requestBody.attendees).toEqual([{ email: "a@b.com" }]);
  });

  it("keeps the older rule without sendUpdates: invitations exactly when there are guests", async () => {
    const session = googleSessionFromClient({} as never);
    await session.createEvent({ ...create, attendees: ["a@b.com"] });
    expect(m.insert.mock.calls[0][0]).toMatchObject({ calendarId: "primary", sendUpdates: "all" });
    await session.createEvent(create);
    expect(m.insert.mock.calls[1][0].sendUpdates).toBeUndefined();
  });
});

describe("Google updateEvent", () => {
  it("patches attendees in the named calendar with the given sendUpdates", async () => {
    const session = googleSessionFromClient({} as never);
    await session.updateEvent("e1", {
      timeZone: "Asia/Seoul",
      attendees: ["c@d.com"],
      calendarId: "work@corp.com",
      sendUpdates: "all",
    });
    expect(m.patch).toHaveBeenCalledWith({
      calendarId: "work@corp.com",
      eventId: "e1",
      requestBody: { attendees: [{ email: "c@d.com" }] },
      sendUpdates: "all",
    });
  });

  it("an older edit still targets primary and emails no one", async () => {
    const session = googleSessionFromClient({} as never);
    await session.updateEvent("e1", { timeZone: "Asia/Seoul", summary: "x" });
    expect(m.patch).toHaveBeenCalledWith({
      calendarId: "primary",
      eventId: "e1",
      requestBody: { summary: "x" },
      sendUpdates: "none",
    });
  });
});

describe("Google listCalendars / hasEvent / move / delete", () => {
  const items = [
    {
      id: "me@gmail.com",
      summary: "Me",
      backgroundColor: "#7986CB",
      foregroundColor: "#000000",
      accessRole: "owner",
      primary: true,
      timeZone: "Asia/Seoul",
    },
    { id: "team@group", summary: "Team", summaryOverride: "My team", accessRole: "writer" },
    { id: "boss@corp.com", summary: "Boss", accessRole: "reader", backgroundColor: "red" },
    { id: "gone", accessRole: "owner", deleted: true },
    { summary: "no id", accessRole: "owner" },
  ];

  it("lists calendars with colours; only owner/writer roles are writable", () => {
    expect(toProviderCalendars(items, true)).toEqual([
      {
        id: "me@gmail.com",
        name: "Me",
        color: "#7986cb",
        foregroundColor: "#000000",
        primary: true,
        timeZone: "Asia/Seoul",
        writable: true,
      },
      {
        id: "team@group",
        name: "My team",
        color: null,
        foregroundColor: null,
        primary: false,
        timeZone: null,
        writable: true,
      },
      {
        id: "boss@corp.com",
        name: "Boss",
        color: null,
        foregroundColor: null,
        primary: false,
        timeZone: null,
        writable: false,
      },
    ]);
  });

  it("a linked account's grant writes nothing, whatever its roles", async () => {
    m.calendarList.mockResolvedValue({ data: { items } });
    const linked = await googleCalendarActions.connect({
      userId: "u",
      linkedAccountId: "lc-1",
      linked: { id: "lc-1" } as never,
    });
    const calendars = await (
      linked as { listCalendars: () => Promise<Array<{ writable: boolean }>> }
    ).listCalendars();
    expect(calendars.every((c) => c.writable === false)).toBe(true);
    const primary = await googleCalendarActions.connect({ userId: "u", linkedAccountId: null });
    const own = await (
      primary as { listCalendars: () => Promise<Array<{ writable: boolean }>> }
    ).listCalendars();
    expect(own.filter((c) => c.writable)).toHaveLength(2);
  });

  it("hasEvent: true for a live event, false for 404/410 or cancelled, throws otherwise", async () => {
    const session = googleSessionFromClient({} as never);
    m.get.mockResolvedValueOnce({ data: { id: "e1", status: "confirmed" } });
    expect(await session.hasEvent?.("primary", "e1")).toBe(true);
    m.get.mockResolvedValueOnce({ data: { id: "e1", status: "cancelled" } });
    expect(await session.hasEvent?.("primary", "e1")).toBe(false);
    m.get.mockRejectedValueOnce(Object.assign(new Error("nf"), { code: 404 }));
    expect(await session.hasEvent?.("primary", "e1")).toBe(false);
    m.get.mockRejectedValueOnce(Object.assign(new Error("gone"), { response: { status: 410 } }));
    expect(await session.hasEvent?.("primary", "e1")).toBe(false);
    m.get.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
    await expect(session.hasEvent?.("primary", "e1")).rejects.toThrow("boom");
  });

  it("moves and deletes in the named calendar", async () => {
    const session = googleSessionFromClient({} as never);
    await session.moveEvent?.("e1", "primary", "team@group");
    expect(m.move).toHaveBeenCalledWith({
      calendarId: "primary",
      eventId: "e1",
      destination: "team@group",
    });
    await session.deleteEvent("e1", "team@group");
    expect(m.del).toHaveBeenCalledWith({
      calendarId: "team@group",
      eventId: "e1",
      sendUpdates: "none",
    });
    await session.deleteEvent("e2");
    expect(m.del).toHaveBeenLastCalledWith({
      calendarId: "primary",
      eventId: "e2",
      sendUpdates: "none",
    });
  });
});

describe("Outlook calendars", () => {
  it("lists calendars with colours, never writable (Calendars.Read only)", () => {
    expect(
      toOutlookCalendars([
        { id: "AAA", name: "Calendar", hexColor: "#E3008C", isDefaultCalendar: true },
        { id: "BBB", name: "  ", hexColor: "" },
        { name: "no id" },
      ]),
    ).toEqual([
      {
        id: "AAA",
        name: "Calendar",
        color: "#e3008c",
        foregroundColor: null,
        primary: true,
        timeZone: null,
        writable: false,
      },
      {
        id: "BBB",
        name: "Calendar",
        color: null,
        foregroundColor: null,
        primary: false,
        timeZone: null,
        writable: false,
      },
    ]);
  });
});

describe("sendInvitesPayloadHash", () => {
  const base = {
    calendar: "primary/primary",
    title: "Review",
    startTime: "2026-12-20T10:00:00",
    endTime: "2026-12-20T11:00:00",
    timeZone: "Asia/Seoul",
    allDay: false,
    attendees: ["a@b.com", "c@d.com"],
  };

  it("is stable across invitee order, case, whitespace and NFC/NFD", () => {
    const h = sendInvitesPayloadHash(base);
    expect(sendInvitesPayloadHash({ ...base, attendees: [" C@D.com", "a@b.com", "a@b.com"] })).toBe(
      h,
    );
    const nfd = "회의".normalize("NFD");
    expect(sendInvitesPayloadHash({ ...base, title: nfd })).toBe(
      sendInvitesPayloadHash({ ...base, title: "회의" }),
    );
    expect(sendInvitesPayloadHash({ ...base, location: null })).toBe(h);
  });

  it.each([
    ["calendar", { calendar: "primary/work@corp.com" }],
    ["title", { title: "Review!" }],
    ["start", { startTime: "2026-12-20T10:30:00" }],
    ["end", { endTime: "2026-12-20T11:30:00" }],
    ["zone", { timeZone: "Asia/Tokyo" }],
    ["all-day", { allDay: true }],
    ["location", { location: "Room 1" }],
    ["description", { description: "agenda" }],
    ["an added invitee", { attendees: ["a@b.com", "c@d.com", "e@f.com"] }],
  ])("flips when the %s changes", (_name, change) => {
    expect(sendInvitesPayloadHash({ ...base, ...change })).not.toBe(sendInvitesPayloadHash(base));
  });
});
