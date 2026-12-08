import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  createOutlookCalendarTokenSource: vi.fn(),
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
vi.mock("../pim/calendar-providers/outlook-token.js", () => ({
  createOutlookCalendarTokenSource: m.createOutlookCalendarTokenSource,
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

describe("readBusyStrict wiring to Microsoft Graph", () => {
  const OUTLOOK_ROW = { id: "la-o", provider: "OUTLOOK", email: "me@contoso.com" };
  const fetchMock = vi.fn();

  function graphResponse(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function answerGraph(url: string): Response {
    if (url.includes("/calendarView")) return graphResponse(200, { value: [] });
    if (url.includes("/calendarGroups")) return graphResponse(200, { value: [] });
    return graphResponse(200, { value: [{ id: "cal-o" }] });
  }

  beforeEach(() => {
    vi.stubEnv("OUTLOOK_INBOX_ENABLED", "true");
    vi.stubEnv("OUTLOOK_CALENDAR_ENABLED", "true");
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url: string) => answerGraph(url));
    m.userTokenFindFirst.mockResolvedValue(null);
    m.linkedFindMany.mockResolvedValue([
      { id: "la-o", provider: "OUTLOOK", needsReconnect: false },
    ]);
    m.linkedFindFirst.mockResolvedValue(OUTLOOK_ROW);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reads an Outlook account with its own tokens, in UTC, opening them with markUnusable: false", async () => {
    m.createOutlookCalendarTokenSource.mockReturnValue({
      accessToken: vi.fn(async () => "tok-1"),
      renewAfterUnauthorized: vi.fn(async () => null),
    });

    const result = await readBusyStrict("u-1", WINDOW);

    expect(result).toEqual({
      ok: true,
      busy: [],
      read: [
        { source: "outlook:la-o", calendarId: "cal-o", via: "events" },
        { source: "local", calendarId: "local", via: "rows" },
      ],
    });
    expect(m.linkedFindFirst).toHaveBeenCalledWith({
      where: { id: "la-o", userId: "u-1", provider: "OUTLOOK" },
    });
    expect(m.createOutlookCalendarTokenSource).toHaveBeenCalledWith("u-1", OUTLOOK_ROW, {
      markUnusable: false,
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url.startsWith("https://graph.microsoft.com/v1.0/me/calendars")).toBe(true);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer tok-1");
    expect(headers.Prefer).toContain('outlook.timezone="UTC"');
    expect(init.method).toBe("GET");
  });

  it("gives a 401 one renewed token and retries, like every Outlook read", async () => {
    const renew = vi.fn(async () => "tok-2");
    m.createOutlookCalendarTokenSource.mockReturnValue({
      accessToken: vi.fn(async () => "tok-1"),
      renewAfterUnauthorized: renew,
    });
    fetchMock.mockImplementationOnce(async () => graphResponse(401, { error: { code: "x" } }));

    const result = await readBusyStrict("u-1", WINDOW);

    expect(result.ok).toBe(true);
    expect(renew).toHaveBeenCalledWith("tok-1");
    const second = fetchMock.mock.calls[1] as [string, RequestInit];
    expect((second[1].headers as Record<string, string>).Authorization).toBe("Bearer tok-2");
  });

  it("calls an Outlook account whose tokens are unusable not-connected", async () => {
    m.createOutlookCalendarTokenSource.mockReturnValue(null);

    expect(await readBusyStrict("u-1", WINDOW)).toEqual({
      ok: false,
      source: "outlook:la-o",
      reason: "not-connected",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an Outlook account while either Outlook flag is off, with no Graph call", async () => {
    vi.stubEnv("OUTLOOK_CALENDAR_ENABLED", "false");

    expect(await readBusyStrict("u-1", WINDOW)).toEqual({
      ok: false,
      source: "outlook:la-o",
      reason: "unsupported",
    });
    expect(m.linkedFindFirst).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
