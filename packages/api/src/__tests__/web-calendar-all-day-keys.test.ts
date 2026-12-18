// Pins D1 / R10 on the web side (calendar plan 2026-12-18): an all-day event
// is stored at UTC midnight of its date (end exclusive) and every reader keys
// it by that UTC date, never by the display zone — "Jun 1" must stay Jun 1 in
// Los Angeles. Multi-day all-day events land on every day they cover.
import { describe, expect, it } from "vitest";
import { draftForEvent } from "../../../web/src/components/calendar/composer/composer-model";
import {
  allDayCovers,
  allDayLastKey,
  allDayRange,
  busyDayCounts,
  eventDayKeys,
  groupEventsByDay,
  MAX_SPAN_DAYS,
} from "../../../web/src/components/calendar/day-keys";
import {
  allDayEventsFor,
  eventsOnDay,
} from "../../../web/src/components/calendar/time-grid/layout";

const LA = "America/Los_Angeles";
const SEOUL = "Asia/Seoul";

function allDay(id: string, start: string, end: string) {
  return { id, title: id, startTime: start, endTime: end, allDay: true };
}
function timed(id: string, start: string, end: string) {
  return { id, title: id, startTime: start, endTime: end, allDay: false };
}

const remitly = allDay("remitly", "2027-06-01T00:00:00.000Z", "2027-06-02T00:00:00.000Z");
const trip = allDay("trip", "2027-06-01T00:00:00.000Z", "2027-06-04T00:00:00.000Z");

describe("all-day day keys (D1)", () => {
  it("reads a one-day all-day event by its UTC date in every zone", () => {
    for (const zone of [LA, SEOUL, "UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      expect(eventDayKeys(remitly, zone)).toEqual(["2027-06-01"]);
      expect(allDayRange(remitly, zone)).toEqual({
        first: "2027-06-01",
        endExclusive: "2027-06-02",
      });
    }
  });

  it("puts a multi-day all-day event on every day it covers (end exclusive)", () => {
    expect(eventDayKeys(trip, LA)).toEqual(["2027-06-01", "2027-06-02", "2027-06-03"]);
    expect(allDayLastKey(trip, LA)).toBe("2027-06-03");
    expect(allDayCovers(trip, "2027-05-31", LA)).toBe(false);
    expect(allDayCovers(trip, "2027-06-03", LA)).toBe(true);
    expect(allDayCovers(trip, "2027-06-04", LA)).toBe(false);
  });

  it("treats a missing or inverted end as one day", () => {
    expect(eventDayKeys(allDay("x", "2027-06-01T00:00:00.000Z", "nope"), LA)).toEqual([
      "2027-06-01",
    ]);
    expect(
      eventDayKeys(allDay("x", "2027-06-01T00:00:00.000Z", "2027-05-30T00:00:00.000Z"), LA),
    ).toEqual(["2027-06-01"]);
    expect(eventDayKeys(allDay("x", "garbage", "garbage"), LA)).toEqual([]);
  });

  it("reads a legacy non-midnight all-day row (a client instant) in the display zone", () => {
    // Seoul midnight Dec 16 → Dec 17, written as a raw instant before D1.
    const legacy = allDay("legacy", "2026-12-15T15:00:00.000Z", "2026-12-16T15:00:00.000Z");
    expect(eventDayKeys(legacy, SEOUL)).toEqual(["2026-12-16"]);
  });

  it("caps a runaway span", () => {
    const huge = allDay("huge", "2027-01-01T00:00:00.000Z", "2099-01-01T00:00:00.000Z");
    expect(eventDayKeys(huge, LA)).toHaveLength(MAX_SPAN_DAYS);
  });
});

describe("timed day keys", () => {
  it("keys a timed event by the display zone and spans midnight", () => {
    // 2027-06-01 23:00 → 06-02 01:00 in LA (PDT, -07:00).
    const late = timed("late", "2027-06-02T06:00:00.000Z", "2027-06-02T08:00:00.000Z");
    expect(eventDayKeys(late, LA)).toEqual(["2027-06-01", "2027-06-02"]);
    expect(eventDayKeys(late, SEOUL)).toEqual(["2027-06-02"]);
  });

  it("does not spill an event ending exactly at midnight onto the next day", () => {
    const evening = timed("eve", "2027-06-02T05:00:00.000Z", "2027-06-02T07:00:00.000Z");
    expect(eventDayKeys(evening, LA)).toEqual(["2027-06-01"]);
  });
});

describe("readers use the D1 keys", () => {
  it("groups the legacy month by every covered day, all-day first", () => {
    const meeting = timed("meet", "2027-06-02T16:00:00.000Z", "2027-06-02T17:00:00.000Z");
    const map = groupEventsByDay([meeting, trip, remitly], LA);
    expect(map.get("2027-05-31")).toBeUndefined();
    expect(map.get("2027-06-01")?.map((e) => e.id)).toEqual(["remitly", "trip"]);
    expect(map.get("2027-06-02")?.map((e) => e.id)).toEqual(["trip", "meet"]);
    expect(map.get("2027-06-03")?.map((e) => e.id)).toEqual(["trip"]);
  });

  it("puts the all-day row and the month/agenda lists on the UTC date in LA", () => {
    expect(allDayEventsFor([remitly], "2027-05-31", LA)).toEqual([]);
    expect(allDayEventsFor([remitly], "2027-06-01", LA)).toEqual([remitly]);
    expect(eventsOnDay([remitly], "2027-06-01", LA)).toEqual([remitly]);
    expect(eventsOnDay([remitly], "2027-05-31", LA)).toEqual([]);
  });

  it("counts busy days for the Year view", () => {
    const counts = busyDayCounts([remitly, trip], LA);
    expect(counts.get("2027-06-01")).toBe(2);
    expect(counts.get("2027-06-03")).toBe(1);
    expect(counts.has("2027-05-31")).toBe(false);
  });

  it("opens the composer on the all-day event's own date", () => {
    const draft = draftForEvent({ ...remitly, location: null }, LA);
    expect(draft.allDay).toBe(true);
    expect(draft.date).toBe("2027-06-01");
  });
});
