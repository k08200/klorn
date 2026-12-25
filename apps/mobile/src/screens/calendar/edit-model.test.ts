import { describe, expect, it } from "vitest";
import type { CalendarEventWire } from "../../api/wire";
import { editFormOf, eventEndDay, moveStartDay, patchOf } from "./edit-model";

const ZONE = "Asia/Seoul";
const timed: CalendarEventWire = {
  id: "e1",
  title: "Dinner",
  startTime: "2026-10-16T10:00:30.000Z",
  endTime: "2026-10-16T11:30:00.000Z",
  location: "Seongsu",
  allDay: false,
};
const trip: CalendarEventWire = {
  ...timed,
  title: "Trip",
  startTime: "2026-10-20T00:00:00.000Z",
  endTime: "2026-10-23T00:00:00.000Z",
  location: null,
  allDay: true,
};

describe("event edit", () => {
  it("sends nothing when nothing changed, and only the field that did", () => {
    const form = editFormOf(timed, ZONE);
    expect(form).toMatchObject({ day: "2026-10-16", start: "19:00", end: "20:30" });
    expect(patchOf(form, form, ZONE)).toEqual({ patch: {}, problem: null });
    expect(patchOf(form, { ...form, title: " Late dinner " }, ZONE).patch).toEqual({
      title: "Late dinner",
    });
    expect(patchOf(form, { ...form, location: " " }, ZONE).patch).toEqual({ location: null });
  });

  it("sends both times when one moves", () => {
    const form = editFormOf(timed, ZONE);
    expect(patchOf(form, { ...form, end: "21:00" }, ZONE).patch).toEqual({
      startTime: "2026-10-16T10:00:00.000Z",
      endTime: "2026-10-16T12:00:00.000Z",
    });
  });

  it("keeps the length of an event over several days", () => {
    const form = editFormOf(trip, ZONE);
    expect(form).toMatchObject({ day: "2026-10-20", endDay: "2026-10-22" });
    const moved = moveStartDay(form, "2026-10-30");
    expect(moved.endDay).toBe("2026-11-01");
    expect(patchOf(form, moved, ZONE).patch).toEqual({
      startTime: "2026-10-30",
      endTime: "2026-11-02",
    });
  });

  it("reads an event over midnight, and one ending at midnight", () => {
    const night = { ...timed, startTime: "2026-10-16T13:00:00Z", endTime: "2026-10-16T16:00:00Z" };
    expect(editFormOf(night, ZONE)).toMatchObject({ endDay: "2026-10-17", end: "01:00" });
    expect(eventEndDay(night, ZONE)).toBe("2026-10-17");
    const midnight = { ...night, endTime: "2026-10-16T15:00:00Z" };
    expect(editFormOf(midnight, ZONE)).toMatchObject({ endDay: "2026-10-17", end: "00:00" });
    expect(eventEndDay(midnight, ZONE)).toBe("2026-10-16");
  });

  it("switches between all-day and timed", () => {
    const form = editFormOf(timed, ZONE);
    expect(patchOf(form, { ...form, allDay: true }, ZONE).patch).toEqual({
      startTime: "2026-10-16",
      endTime: "2026-10-17",
      allDay: true,
    });
    const days = editFormOf({ ...trip, endTime: "2026-10-21T00:00:00.000Z" }, ZONE);
    expect(patchOf(days, { ...days, allDay: false }, ZONE).patch).toEqual({
      startTime: "2026-10-20T01:00:00.000Z",
      endTime: "2026-10-20T02:00:00.000Z",
      allDay: false,
    });
  });

  it("refuses an empty title and an end before the start", () => {
    const form = editFormOf(timed, ZONE);
    expect(patchOf(form, { ...form, title: " " }, ZONE).problem).toBe("title");
    expect(patchOf(form, { ...form, end: "18:00" }, ZONE).problem).toBe("time");
    expect(patchOf(form, { ...form, endDay: "2026-10-15" }, ZONE).problem).toBe("time");
    expect(patchOf(form, { ...form, day: "" }, ZONE).problem).toBe("time");
  });
});
