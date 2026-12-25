import { describe, expect, it } from "vitest";
import type { CalendarEventWire } from "../../api/wire";
import { allDayOn, isCalendarMode, layoutDay, nowMinutesOn, openingHour } from "./grid-model";

const SEOUL = "Asia/Seoul";
const DAY = "2026-10-16";

function ev(id: string, startTime: string, endTime: string, allDay = false): CalendarEventWire {
  return { id, title: id, startTime, endTime, allDay } as CalendarEventWire;
}
const at = (id: string, from: string, to: string) =>
  ev(id, `${DAY}T${from}:00+09:00`, `${DAY}T${to}:00+09:00`);

const shape = (events: CalendarEventWire[], day = DAY, zone = SEOUL) =>
  layoutDay(events, day, zone).map((b) => [b.event.id, b.top, b.height, b.column, b.columns]);

describe("layoutDay", () => {
  it("puts an event at its wall-clock minutes", () => {
    expect(shape([at("a", "09:30", "10:15")])).toEqual([["a", 570, 45, 0, 1]]);
  });

  it("shares the column between overlapping events, and names the other one", () => {
    const blocks = layoutDay([at("b", "14:30", "15:00"), at("a", "14:00", "15:00")], DAY, SEOUL);
    expect(blocks.map((b) => [b.event.id, b.column, b.columns, b.overlaps?.id])).toEqual([
      ["a", 0, 2, "b"],
      ["b", 1, 2, "a"],
    ]);
  });

  it("reuses a lane once it is free, and starts afresh after the group", () => {
    expect(
      shape([
        at("a", "09:00", "12:00"),
        at("b", "09:00", "10:00"),
        at("c", "10:00", "11:00"),
        at("d", "12:00", "13:00"),
      ]),
    ).toEqual([
      ["a", 540, 180, 0, 2],
      ["b", 540, 60, 1, 2],
      ["c", 600, 60, 1, 2],
      ["d", 720, 60, 0, 1],
    ]);
  });

  it("draws a short event for half an hour without calling that an overlap", () => {
    const blocks = layoutDay([at("a", "09:00", "09:10"), at("b", "09:15", "10:00")], DAY, SEOUL);
    expect(blocks.map((b) => [b.height, b.columns, b.overlaps])).toEqual([
      [30, 2, null],
      [45, 2, null],
    ]);
    expect(shape([at("late", "23:50", "23:55")])).toEqual([["late", 1410, 30, 0, 1]]);
  });

  it("widens what opens a short block into the free time around it, never onto another", () => {
    const reach = (events: CalendarEventWire[]) =>
      layoutDay(events, DAY, SEOUL).map((b) => [b.event.id, b.reachUp, b.reachDown]);
    expect(reach([at("alone", "09:00", "09:30"), at("long", "12:00", "13:00")])).toEqual([
      ["alone", 10, 10],
      ["long", 0, 0],
    ]);
    // Free on one side only: all of it goes there.
    expect(reach([at("a", "09:00", "10:00"), at("b", "10:00", "10:30")])).toEqual([
      ["a", 0, 0],
      ["b", 0, 20],
    ]);
    // Two short ones share the gap between them; back to back there is none.
    expect(
      reach([at("a", "09:00", "09:30"), at("b", "09:30", "10:00"), at("c", "10:10", "10:40")]),
    ).toEqual([
      ["a", 20, 0],
      ["b", 0, 5],
      ["c", 5, 15],
    ]);
    // Beside another in the same hour, its own lane counts.
    expect(reach([at("a", "14:00", "15:00"), at("b", "14:30", "15:00")])[1]).toEqual(["b", 10, 10]);
  });

  it("splits an event over midnight, and leaves one ending at midnight on its own day", () => {
    const night = ev("n", `${DAY}T23:00:00+09:00`, "2026-10-17T01:30:00+09:00");
    expect(shape([night])).toEqual([["n", 1380, 60, 0, 1]]);
    expect(shape([night], "2026-10-17")).toEqual([["n", 0, 90, 0, 1]]);
    const midnight = ev("m", `${DAY}T22:00:00+09:00`, "2026-10-17T00:00:00+09:00");
    expect(shape([midnight])).toEqual([["m", 1320, 120, 0, 1]]);
    expect(shape([midnight], "2026-10-17")).toEqual([]);
  });

  it("keeps its length when the clocks go back during it", () => {
    const e = ev("dst", "2026-11-01T01:30:00-04:00", "2026-11-01T01:15:00-05:00");
    expect(shape([e], "2026-11-01", "America/New_York")).toEqual([["dst", 90, 45, 0, 1]]);
  });

  it("leaves out all-day and unreadable events", () => {
    const day = ev("all", `${DAY}T00:00:00Z`, "2026-10-17T00:00:00Z", true);
    expect(shape([day, ev("bad", "x", "y")])).toEqual([]);
    expect(allDayOn([day, at("a", "09:00", "10:00")], DAY, SEOUL).map((e) => e.id)).toEqual([
      "all",
    ]);
  });
});

describe("where the grid opens", () => {
  const blocks = [layoutDay([at("a", "10:30", "11:00")], DAY, SEOUL)];
  it("an hour before now, before the first event, or 08:00", () => {
    expect(openingHour(blocks, 15 * 60 + 20)).toBe(14);
    expect(openingHour(blocks, null)).toBe(9);
    expect(openingHour([[]], null)).toBe(8);
    expect(openingHour([[]], 20)).toBe(0);
  });
  it("knows now only on its own day", () => {
    const now = new Date(`${DAY}T15:20:00+09:00`);
    expect(nowMinutesOn(now, DAY, SEOUL)).toBe(920);
    expect(nowMinutesOn(now, "2026-10-17", SEOUL)).toBeNull();
  });
});

it("accepts only the three modes from storage", () => {
  expect(isCalendarMode("week")).toBe(true);
  expect(isCalendarMode("year")).toBe(false);
  expect(isCalendarMode(null)).toBe(false);
});
