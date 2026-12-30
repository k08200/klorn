/**
 * Find a time (SCHEDULING_PANEL): POST /api/calendar/freebusy and
 * /suggest-slots — gating, validation, visibility (an unseen calendar is
 * unknown, never free) and the multi-zone working-hours walk.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { findWorkingHourSlots, parseWorkingHours } from "../routes/calendar-freebusy.js";

const ownRows: Array<{ startTime: Date; endTime: Date }> = [];
const memberBusy = vi.fn(
  async (
    _userId: string,
    emails: string[],
  ): Promise<Array<{ email: string; blocks: Array<{ start: string; end: string }> | null }>> =>
    emails.map((email) =>
      email === "seen@corp.com"
        ? {
            email,
            blocks: [{ start: "2026-12-21T01:00:00.000Z", end: "2026-12-21T02:00:00.000Z" }],
          }
        : { email, blocks: null },
    ),
);
const orgBusy = vi.fn(
  async (_u: string, emails: readonly string[]) =>
    new Map(
      emails
        .filter((e) => e === "org@corp.com")
        .map((e) => [e, [{ start: "2026-12-21T02:00:00.000Z", end: "2026-12-21T03:00:00.000Z" }]]),
    ),
);

vi.mock("../pim/calendar.js", () => ({
  getAttendeeBusyByMember: (...a: unknown[]) => memberBusy(...(a as [string, string[]])),
}));
vi.mock("../org/org-availability.js", () => ({
  grantedOrgFreeBusy: (...a: unknown[]) => orgBusy(...(a as [string, string[]])),
}));
vi.mock("../pim/calendar-read.js", () => ({
  readCalendarRows: vi.fn(async () =>
    ownRows.map((r, i) => ({ id: `r${i}`, title: "x", ...r, allDay: false })),
  ),
}));
vi.mock("../db.js", () => {
  const prisma = {
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: "Asia/Seoul" })) },
    user: { findUnique: vi.fn(async () => ({ id: "user-1", plan: "PRO", role: "USER" })) },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});

const auth = { authorization: `Bearer ${signToken({ userId: "user-1", email: "me@x.com" })}` };

async function buildApp() {
  const { calendarFreeBusyRoutes } = await import("../routes/calendar-freebusy.js");
  const app = Fastify();
  await app.register(calendarFreeBusyRoutes, { prefix: "/api/calendar" });
  return app;
}

beforeEach(() => {
  vi.stubEnv("SCHEDULING_PANEL", "true");
  ownRows.length = 0;
  vi.clearAllMocks();
  // Before every range below: suggest-slots never offers a time already gone.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-20T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("gating", () => {
  it("answers the default 404 while SCHEDULING_PANEL is off, even unauthenticated", async () => {
    vi.stubEnv("SCHEDULING_PANEL", "");
    const app = await buildApp();
    for (const url of ["/api/calendar/freebusy", "/api/calendar/suggest-slots"]) {
      const res = await app.inject({ method: "POST", url, payload: {} });
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe(`Route POST:${url} not found`);
    }
    await app.close();
  });

  it("401s without a session when on", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/calendar/freebusy", payload: {} });
    expect(res.statusCode).toBe(401);
    await app.close();
  });
});

describe("POST /api/calendar/freebusy", () => {
  it("answers the user's busy times and each visible person's; unseen people are unknown", async () => {
    ownRows.push({
      startTime: new Date("2026-12-21T00:00:00Z"),
      endTime: new Date("2026-12-21T00:30:00Z"),
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/freebusy",
      headers: auth,
      payload: {
        emails: ["Seen@Corp.com", "org@corp.com", "hidden@else.com"],
        start: "2026-12-21T00:00:00Z",
        end: "2026-12-22T00:00:00Z",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.timeZone).toBe("Asia/Seoul");
    expect(body.self.busy).toEqual([
      { start: "2026-12-21T00:00:00.000Z", end: "2026-12-21T00:30:00.000Z" },
    ]);
    expect(body.people).toEqual([
      {
        email: "seen@corp.com",
        busy: [{ start: "2026-12-21T01:00:00.000Z", end: "2026-12-21T02:00:00.000Z" }],
        source: "calendar",
      },
      {
        email: "org@corp.com",
        busy: [{ start: "2026-12-21T02:00:00.000Z", end: "2026-12-21T03:00:00.000Z" }],
        source: "org",
      },
      { email: "hidden@else.com", busy: null, source: null },
    ]);
    expect(body.unknownMembers).toEqual(["hidden@else.com"]);
    // The org grant is asked only about the people the calendar could not see.
    expect(orgBusy.mock.calls[0][1]).toEqual(["org@corp.com", "hidden@else.com"]);
    await app.close();
  });

  it("takes an empty list (the user alone)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/freebusy",
      headers: auth,
      payload: { emails: [], start: "2026-12-21T00:00:00Z", end: "2026-12-22T00:00:00Z" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().people).toEqual([]);
    expect(memberBusy).not.toHaveBeenCalled();
    await app.close();
  });

  it.each([
    [{ emails: ["nope"], start: "2026-12-21T00:00:00Z", end: "2026-12-22T00:00:00Z" }],
    [{ emails: [], start: "garbage", end: "2026-12-22T00:00:00Z" }],
    [{ emails: [], start: "2026-12-22T00:00:00Z", end: "2026-12-21T00:00:00Z" }],
    [{ emails: [], start: "2026-12-01T00:00:00Z", end: "2026-12-31T00:00:00Z" }],
    [
      {
        emails: Array.from({ length: 31 }, (_, i) => `p${i}@x.com`),
        start: "2026-12-21T00:00:00Z",
        end: "2026-12-22T00:00:00Z",
      },
    ],
  ])("400s %j", async (payload) => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/freebusy",
      headers: auth,
      payload,
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe("POST /api/calendar/suggest-slots", () => {
  it("offers slots free for everyone visible, inside working hours, read in every zone", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/suggest-slots",
      headers: auth,
      payload: {
        emails: ["seen@corp.com"],
        durationMin: 60,
        // Monday 2026-12-21, KST 09:00 → 18:00
        range: { start: "2026-12-21T00:00:00Z", end: "2026-12-21T09:00:00Z" },
        tzs: ["Asia/Seoul", "Asia/Bangkok"],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.durationMin).toBe(60);
    expect(body.timeZones).toEqual(["Asia/Seoul", "Asia/Bangkok"]);
    expect(body.checkedMembers).toEqual(["seen@corp.com"]);
    // Bangkok (UTC+7) opens at 09:00 = 11:00 KST, and 10:00–11:00 KST is busy for
    // seen@corp.com anyway: the first common slot is 11:00 KST / 09:00 Bangkok.
    expect(body.slots[0]).toEqual({
      start: "2026-12-21T02:00:00.000Z",
      end: "2026-12-21T03:00:00.000Z",
      local: [
        { timeZone: "Asia/Seoul", date: "2026-12-21", start: "11:00", end: "12:00" },
        { timeZone: "Asia/Bangkok", date: "2026-12-21", start: "09:00", end: "10:00" },
      ],
    });
    // No slot overlaps the visible person's 10:00–11:00 KST block.
    for (const slot of body.slots) {
      const s = Date.parse(slot.start);
      const e = Date.parse(slot.end);
      expect(s < Date.parse("2026-12-21T02:00:00Z") && Date.parse("2026-12-21T01:00:00Z") < e).toBe(
        false,
      );
    }
    await app.close();
  });

  it("offers no time that has already passed", async () => {
    // Monday 14:10 KST, searching from the start of Monday (the panel's default).
    vi.setSystemTime(new Date("2026-12-21T05:10:00Z"));
    const app = await buildApp();
    const search = async (range: { start: string; end: string }) => {
      const res = await app.inject({
        method: "POST",
        url: "/api/calendar/suggest-slots",
        headers: auth,
        payload: { emails: [], durationMin: 30, range },
      });
      expect(res.statusCode).toBe(200);
      return res.json().slots as Array<{ start: string }>;
    };
    const today = await search({ start: "2026-12-20T15:00:00Z", end: "2026-12-22T15:00:00Z" });
    expect(today[0].start).toBe("2026-12-21T05:30:00.000Z");
    // A range wholly in the past has nothing to offer.
    expect(await search({ start: "2026-12-17T15:00:00Z", end: "2026-12-18T15:00:00Z" })).toEqual(
      [],
    );
    await app.close();
  });

  it.each([
    [{ durationMin: 3 }],
    [{ durationMin: 61.5 }],
    [{ durationMin: 600 }],
    [{ durationMin: 30, tzs: ["Mars/Base"] }],
    [{ durationMin: 30, tzs: [] }],
    [{ durationMin: 30, workingHours: { start: "18:00", end: "09:00" } }],
    [{ durationMin: 30, workingHours: { start: "9", end: "17:00" } }],
    [{ durationMin: 30, workingHours: { start: "09:00", end: "17:00", days: [0] } }],
  ])("400s %j", async (extra) => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/suggest-slots",
      headers: auth,
      payload: {
        emails: [],
        range: { start: "2026-12-21T00:00:00Z", end: "2026-12-22T00:00:00Z" },
        ...extra,
      },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe("findWorkingHourSlots (pure)", () => {
  const monday = { start: new Date("2026-12-21T00:00:00Z"), end: new Date("2026-12-23T00:00:00Z") };

  it("finds no slot when the zones' working hours never overlap", () => {
    // Seoul 09–18 and New York 09–18 do not overlap on a weekday.
    const slots = findWorkingHourSlots({
      range: monday,
      durationMs: 30 * 60_000,
      busy: [],
      timeZones: ["Asia/Seoul", "America/New_York"],
      workingHours: { start: 9 * 60, end: 18 * 60, days: [1, 2, 3, 4, 5] },
      maxSlots: 8,
    });
    expect(slots).toEqual([]);
  });

  it("finds the overlap when the hours are wide enough, reading each zone's own date", () => {
    const slots = findWorkingHourSlots({
      range: monday,
      durationMs: 60 * 60_000,
      busy: [],
      timeZones: ["Asia/Seoul", "America/New_York"],
      workingHours: { start: 7 * 60, end: 22 * 60, days: [1, 2, 3, 4, 5] },
      maxSlots: 1,
    });
    // New York opens at 07:00 Monday = 12:00Z = 21:00 Monday in Seoul, the last hour there.
    expect(slots[0].local).toEqual([
      { timeZone: "Asia/Seoul", date: "2026-12-21", start: "21:00", end: "22:00" },
      { timeZone: "America/New_York", date: "2026-12-21", start: "07:00", end: "08:00" },
    ]);
  });

  it("skips weekends, slots crossing the end of the day, and busy intervals", () => {
    const saturday = {
      start: new Date("2026-12-19T00:00:00Z"),
      end: new Date("2026-12-21T09:00:00Z"),
    };
    const slots = findWorkingHourSlots({
      range: saturday,
      durationMs: 60 * 60_000,
      busy: [{ start: "2026-12-21T00:00:00Z", end: "2026-12-21T08:00:00Z" }],
      timeZones: ["Asia/Seoul"],
      workingHours: { start: 9 * 60, end: 18 * 60, days: [1, 2, 3, 4, 5] },
      maxSlots: 8,
    });
    // Monday KST 09:00–17:00 is busy; only 17:00–18:00 is left.
    expect(slots.map((s) => s.local[0])).toEqual([
      { timeZone: "Asia/Seoul", date: "2026-12-21", start: "17:00", end: "18:00" },
    ]);
  });

  it("never offers a slot that ends past the range", () => {
    const slots = findWorkingHourSlots({
      range: { start: new Date("2026-12-21T08:30:00Z"), end: new Date("2026-12-21T09:00:00Z") },
      durationMs: 60 * 60_000,
      busy: [],
      timeZones: ["Asia/Seoul"],
      workingHours: { start: 0, end: 24 * 60, days: [1, 2, 3, 4, 5, 6, 7] },
      maxSlots: 8,
    });
    expect(slots).toEqual([]);
  });
});

describe("parseWorkingHours", () => {
  it("defaults the days to Monday–Friday and accepts 24:00 as an end", () => {
    expect(parseWorkingHours({ start: "08:30", end: "24:00" })).toEqual({
      start: 510,
      end: 1440,
      days: [1, 2, 3, 4, 5],
    });
    expect(parseWorkingHours(undefined)).toBeUndefined();
    expect(parseWorkingHours({ start: "24:00", end: "24:00" })).toBeNull();
  });
});
