/**
 * Today keeps only today's all-day events (D1, plan 2026-12-18): the overlap
 * query returns the neighbouring date's all-day row in any zone off UTC,
 * because all-day rows are stored at UTC midnight of their date.
 */
import { describe, expect, it } from "vitest";
import { type CalendarEventWire, eventsOnToday } from "../../../web/src/app/today/model";

function allDay(id: string, date: string, endDate: string): CalendarEventWire {
  return {
    id,
    title: id,
    startTime: `${date}T00:00:00.000Z`,
    endTime: `${endDate}T00:00:00.000Z`,
    location: null,
    allDay: true,
  };
}

function timed(id: string, start: string, end: string): CalendarEventWire {
  return { id, title: id, startTime: start, endTime: end, location: null, allDay: false };
}

const ROWS = [
  allDay("jun-1", "2027-06-01", "2027-06-02"),
  allDay("jun-2", "2027-06-02", "2027-06-03"),
  allDay("jun-3", "2027-06-03", "2027-06-04"),
];

describe("eventsOnToday", () => {
  it("in Seoul keeps today's all-day event, not yesterday's that overlaps the morning", () => {
    // 2027-06-02 10:00 in Seoul. The Seoul day is Jun 1 15:00Z → Jun 2 15:00Z,
    // which the Jun 1 and Jun 2 rows both overlap.
    const now = new Date("2027-06-02T01:00:00Z");
    expect(eventsOnToday(ROWS, now, "Asia/Seoul").map((e) => e.id)).toEqual(["jun-2"]);
  });

  it("in Los Angeles keeps today's all-day event, not tomorrow's that overlaps the evening", () => {
    // 2027-06-02 10:00 in LA. The LA day is Jun 2 07:00Z → Jun 3 07:00Z.
    const now = new Date("2027-06-02T17:00:00Z");
    expect(eventsOnToday(ROWS, now, "America/Los_Angeles").map((e) => e.id)).toEqual(["jun-2"]);
  });

  it("keeps a multi-day all-day event on each day it covers, end exclusive", () => {
    const trip = allDay("trip", "2027-06-01", "2027-06-03");
    const zone = "America/Los_Angeles";
    expect(eventsOnToday([trip], new Date("2027-06-02T17:00:00Z"), zone)).toHaveLength(1);
    expect(eventsOnToday([trip], new Date("2027-06-03T17:00:00Z"), zone)).toHaveLength(0);
  });

  it("leaves timed events as the server sent them", () => {
    const late = timed("late", "2027-06-01T23:30:00Z", "2027-06-02T00:30:00Z");
    expect(eventsOnToday([late], new Date("2027-06-02T01:00:00Z"), "Asia/Seoul")).toEqual([late]);
  });

  it("reads an unknown zone as UTC", () => {
    const now = new Date("2027-06-02T12:00:00Z");
    expect(eventsOnToday(ROWS, now, "Not/AZone").map((e) => e.id)).toEqual(["jun-2"]);
  });
});
