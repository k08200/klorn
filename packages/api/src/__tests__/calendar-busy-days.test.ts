/** GET /api/calendar/busy-days: dates and counts for a year view. */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const rows: Row[] = [];
const findMany = vi.fn(async (_args: { where: Row; select: Row }) => rows);
vi.mock("../db.js", () => {
  const prisma = {
    calendarEvent: {
      findMany: (args: { where: Row; select: Row }) => findMany(args),
      findUnique: vi.fn(async () => null),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../auth.js", async (original) => ({
  ...(await original<typeof import("../auth.js")>()),
  requireAuth: async () => {},
  getUserId: () => "u1",
}));

const { countByDay } = await import("../pim/calendar-busy-days.js");
const { calendarRoutes } = await import("../routes/calendar.js");

const row = (startTime: string, endTime: string, over: Row = {}) => ({
  startTime: new Date(startTime),
  endTime: new Date(endTime),
  allDay: false,
  provider: "GOOGLE",
  externalId: startTime,
  sourceAccountId: null,
  ...over,
});
const count = (list: ReturnType<typeof row>[], zone = "Asia/Seoul", from = "2026-01-01") =>
  Object.fromEntries(
    countByDay(list, from, `${Number(from.slice(0, 4)) + 1}-01-01`, zone).map((d) => [
      d.date,
      d.count,
    ]),
  );

describe("countByDay", () => {
  it("puts a timed event on its local days; one that ends at midnight is not on the next", () => {
    expect(
      count([
        row("2026-06-01T14:00:00Z", "2026-06-01T16:00:00Z"), // 23:00–01:00 in Seoul
        row("2026-06-01T13:00:00Z", "2026-06-01T15:00:00Z"), // 22:00–00:00
        row("2026-06-09T01:00:00Z", "2026-06-09T01:00:00Z"), // no length
      ]),
    ).toEqual({ "2026-06-01": 2, "2026-06-02": 1, "2026-06-09": 1 });
  });

  it("keeps an all-day event on its own dates in any zone", () => {
    const trip = row("2026-06-01T00:00:00Z", "2026-06-03T00:00:00Z", { allDay: true });
    const days = { "2026-06-01": 1, "2026-06-02": 1 };
    expect(count([trip], "Asia/Seoul")).toEqual(days);
    expect(count([trip], "America/Los_Angeles")).toEqual(days);
    // An older row, written at local midnight.
    const old = row("2026-05-31T15:00:00Z", "2026-06-01T15:00:00Z", { allDay: true });
    expect(count([old])).toEqual({ "2026-06-01": 1 });
  });

  it("clips to the range, whatever runs over its ends", () => {
    const long = row("2020-01-01T00:00:00Z", "2030-01-01T00:00:00Z", { allDay: true });
    expect(Object.keys(count([long]))).toHaveLength(365);
    const newYear = row("2026-12-31T14:00:00Z", "2026-12-31T17:00:00Z"); // 23:00–02:00
    expect(count([newYear])).toEqual({ "2026-12-31": 1 });
    expect(count([newYear], "Asia/Seoul", "2027-01-01")).toEqual({ "2027-01-01": 1 });
  });
});

describe("the route", () => {
  beforeEach(() => {
    rows.length = 0;
    findMany.mockClear();
  });
  async function get(query: string) {
    const app = Fastify();
    await app.register(calendarRoutes, { prefix: "/api/calendar" });
    return app.inject({ method: "GET", url: `/api/calendar/busy-days?${query}` });
  }
  const YEAR = "from=2026-01-01&to=2027-01-01&timeZone=Asia/Seoul";

  it("counts an invite that is in two calendars once, and reads only what it needs", async () => {
    rows.push(
      row("2026-06-01T01:00:00Z", "2026-06-01T02:00:00Z", { externalId: "same" }),
      row("2026-06-01T01:00:00Z", "2026-06-01T02:00:00Z", {
        externalId: "same",
        sourceAccountId: "acc",
      }),
    );
    const res = await get(YEAR);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ days: [{ date: "2026-06-01", count: 1 }] });
    const [args] = findMany.mock.calls[0] ?? [];
    expect(args?.where.userId).toBe("u1");
    expect(Object.keys(args?.select ?? {}).sort()).toEqual(
      ["allDay", "endTime", "externalId", "provider", "sourceAccountId", "startTime"].sort(),
    );
  });

  it.each([
    ["no zone", "from=2026-01-01&to=2027-01-01"],
    ["not a zone", "from=2026-01-01&to=2027-01-01&timeZone=Mars/Base"],
    ["not a date", "from=2026-02-30&to=2027-01-01&timeZone=UTC"],
    ["the wrong way round", "from=2027-01-01&to=2026-01-01&timeZone=UTC"],
    ["ten years", "from=2020-01-01&to=2030-01-01&timeZone=UTC"],
  ])("refuses %s without reading", async (_why, query) => {
    expect((await get(query)).statusCode).toBe(400);
    expect(findMany).not.toHaveBeenCalled();
  });
});
