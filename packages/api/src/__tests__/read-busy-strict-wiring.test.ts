import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  userTokenFindFirst: vi.fn(),
  linkedFindMany: vi.fn(),
  linkedFindFirst: vi.fn(),
  calendarEventFindMany: vi.fn(),
  getAuthedClient: vi.fn(),
  buildLinkedCalendarClient: vi.fn(),
  calendarListList: vi.fn(),
  freebusyQuery: vi.fn(),
  eventsList: vi.fn(),
  googleCalendar: vi.fn(),
}));

vi.mock("../db.js", () => ({
  prisma: {
    userToken: { findFirst: m.userTokenFindFirst },
    linkedCalendarAccount: { findMany: m.linkedFindMany, findFirst: m.linkedFindFirst },
    calendarEvent: { findMany: m.calendarEventFindMany },
  },
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthedClient: m.getAuthedClient,
  buildLinkedCalendarClient: m.buildLinkedCalendarClient,
}));
vi.mock("googleapis", () => ({
  google: {
    calendar: m.googleCalendar.mockImplementation(() => ({
      calendarList: { list: m.calendarListList },
      freebusy: { query: m.freebusyQuery },
      events: { list: m.eventsList },
    })),
  },
}));

const { readBusyStrict } = await import("../pim/busy-strict/read-busy-strict.js");

const WINDOW = {
  timeMin: new Date("2026-12-10T00:00:00Z"),
  timeMax: new Date("2026-12-12T00:00:00Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  m.linkedFindMany.mockResolvedValue([]);
  m.calendarEventFindMany.mockResolvedValue([]);
  m.calendarListList.mockResolvedValue({ data: { items: [{ id: "me@example.com" }] } });
  m.freebusyQuery.mockResolvedValue({ data: { calendars: { "me@example.com": { busy: [] } } } });
});

describe("readBusyStrict wiring to the database and Google", () => {
  it("reads the Google login through the user's own client, with a time limit on each call", async () => {
    m.userTokenFindFirst.mockResolvedValue({ id: "t-1" });
    m.getAuthedClient.mockResolvedValue({ tag: "primary-auth" });

    const result = await readBusyStrict("u-1", WINDOW);

    expect(result.ok).toBe(true);
    expect(m.userTokenFindFirst).toHaveBeenCalledWith({
      where: { userId: "u-1", provider: "google" },
      select: { id: true },
    });
    expect(m.googleCalendar).toHaveBeenCalledWith({ version: "v3", auth: { tag: "primary-auth" } });
    expect(m.calendarListList.mock.calls[0]?.[1]).toEqual({
      timeout: expect.any(Number),
      retry: false,
    });
    expect(m.getAuthedClient).toHaveBeenCalledWith("u-1", { markUnusable: false });
  });

  it("asks only the user's own LOCAL rows that overlap the window", async () => {
    m.userTokenFindFirst.mockResolvedValue({ id: "t-1" });
    m.getAuthedClient.mockResolvedValue({ tag: "primary-auth" });

    await readBusyStrict("u-1", WINDOW);

    expect(m.calendarEventFindMany).toHaveBeenCalledWith({
      where: {
        userId: "u-1",
        provider: "LOCAL",
        sourceAccountId: null,
        startTime: { lt: WINDOW.timeMax },
        endTime: { gt: WINDOW.timeMin },
      },
      select: { id: true, startTime: true, endTime: true },
    });
  });

  it("calls a dead Google login not-connected, and does not touch the token", async () => {
    m.userTokenFindFirst.mockResolvedValue({ id: "t-1" });
    m.getAuthedClient.mockResolvedValue(null);

    expect(await readBusyStrict("u-1", WINDOW)).toEqual({
      ok: false,
      source: "google:primary",
      reason: "not-connected",
    });
  });

  it("loads a linked account's tokens only for that user and that account", async () => {
    m.userTokenFindFirst.mockResolvedValue(null);
    m.linkedFindMany.mockResolvedValue([{ id: "la-1", provider: "GOOGLE", needsReconnect: false }]);
    m.linkedFindFirst.mockResolvedValue({ id: "la-1", email: "w@example.com" });
    m.buildLinkedCalendarClient.mockReturnValue({
      client: { tag: "linked" },
      id: "la-1",
      email: "w@example.com",
    });

    const result = await readBusyStrict("u-1", WINDOW);

    expect(result.ok).toBe(true);
    expect(m.linkedFindMany).toHaveBeenCalledWith({
      where: { userId: "u-1" },
      orderBy: { createdAt: "asc" },
      select: { id: true, provider: true, needsReconnect: true },
    });
    expect(m.linkedFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "la-1", userId: "u-1", provider: "GOOGLE" } }),
    );
    expect(m.googleCalendar).toHaveBeenCalledWith({ version: "v3", auth: { tag: "linked" } });
    expect(m.buildLinkedCalendarClient).toHaveBeenCalledWith(
      "u-1",
      { id: "la-1", email: "w@example.com" },
      { markUnusable: false },
    );
  });

  it("calls a linked account that vanished between the two reads not-connected", async () => {
    m.userTokenFindFirst.mockResolvedValue(null);
    m.linkedFindMany.mockResolvedValue([{ id: "la-1", provider: "GOOGLE", needsReconnect: false }]);
    m.linkedFindFirst.mockResolvedValue(null);

    expect(await readBusyStrict("u-1", WINDOW)).toEqual({
      ok: false,
      source: "google:la-1",
      reason: "not-connected",
    });
  });
});
