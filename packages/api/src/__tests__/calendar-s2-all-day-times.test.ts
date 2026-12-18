/**
 * Calendar-chat-accuracy plan, S2 / R10 (provider side): all-day dates.
 *
 *   - D1: a synced all-day event is stored as UTC midnight of its date, end
 *     exclusive, built with Date.UTC (mapGoogleEventTimes / allDayDateToUtc).
 *   - D2: the write side sends Google the date as is for a date-only string, the
 *     UTC date for the stored UTC-midnight convention, and the LOCAL date in the
 *     user's zone for any other offset-bearing instant, never a UTC slice.
 */

import { describe, expect, it } from "vitest";
import { allDayDateToUtc, mapGoogleEventTimes } from "../google-calendar-time.js";
import { allDayDateOf, googleEventTimes } from "../pim/calendar-providers/google.js";

const LA = "America/Los_Angeles";
const SEOUL = "Asia/Seoul";

describe("allDayDateOf (D2)", () => {
  it("keeps a date-only string as is, whatever the zone", () => {
    expect(allDayDateOf("2027-06-01", LA)).toBe("2027-06-01");
    expect(allDayDateOf("2027-06-01", SEOUL)).toBe("2027-06-01");
  });

  it("reads exactly UTC midnight (the stored convention, D1) as its UTC date", () => {
    expect(allDayDateOf("2027-06-01T00:00:00.000Z", LA)).toBe("2027-06-01");
    expect(allDayDateOf("2027-06-01T00:00:00Z", SEOUL)).toBe("2027-06-01");
    expect(allDayDateOf("2027-06-01T00:00:00+00:00", LA)).toBe("2027-06-01");
  });

  it("reads a naive wall clock as the string's date", () => {
    expect(allDayDateOf("2027-06-01T00:00:00", LA)).toBe("2027-06-01");
  });

  it("reads any other instant as the local date in the user's zone, not a UTC slice", () => {
    // Seoul midnight of June 1st is May 31st 15:00 UTC: a slice said May 31st.
    expect(allDayDateOf("2027-05-31T15:00:00.000Z", SEOUL)).toBe("2027-06-01");
    // LA evening of June 1st is June 2nd in UTC: a slice said June 2nd.
    expect(allDayDateOf("2027-06-01T20:00:00-07:00", LA)).toBe("2027-06-01");
    expect(allDayDateOf("2027-06-02T03:00:00.000Z", LA)).toBe("2027-06-01");
    // LA midnight of June 1st.
    expect(allDayDateOf("2027-06-01T07:00:00.000Z", LA)).toBe("2027-06-01");
    // An offset that matches the zone's own midnight.
    expect(allDayDateOf("2026-08-01T00:00:00+09:00", SEOUL)).toBe("2026-08-01");
  });

  it("falls back to UTC for an unknown zone instead of throwing", () => {
    expect(allDayDateOf("2027-05-31T15:00:00.000Z", "Not/AZone")).toBe("2027-05-31");
  });
});

describe("googleEventTimes all-day (D2)", () => {
  it("sends Google the dates, end exclusive", () => {
    expect(
      googleEventTimes({
        startTime: "2027-06-01",
        endTime: "2027-06-02",
        allDay: true,
        timeZone: LA,
      }),
    ).toEqual({ start: { date: "2027-06-01" }, end: { date: "2027-06-02" } });
  });

  it("reads client instants in the user's zone", () => {
    // A Seoul client's local midnights, sent as UTC instants.
    expect(
      googleEventTimes({
        startTime: "2027-05-31T15:00:00.000Z",
        endTime: "2027-06-01T15:00:00.000Z",
        allDay: true,
        timeZone: SEOUL,
      }),
    ).toEqual({ start: { date: "2027-06-01" }, end: { date: "2027-06-02" } });
  });

  it("round-trips a stored UTC-midnight row for a user west of UTC", () => {
    expect(
      googleEventTimes({
        startTime: "2027-06-01T00:00:00.000Z",
        endTime: "2027-06-02T00:00:00.000Z",
        allDay: true,
        timeZone: LA,
      }),
    ).toEqual({ start: { date: "2027-06-01" }, end: { date: "2027-06-02" } });
  });

  it("moves an end that is not after the start to the next day", () => {
    expect(
      googleEventTimes({
        startTime: "2027-06-01",
        endTime: "2027-06-01",
        allDay: true,
        timeZone: LA,
      }),
    ).toEqual({ start: { date: "2027-06-01" }, end: { date: "2027-06-02" } });
    // An inclusive end at 23:59 local is the same date.
    expect(
      googleEventTimes({
        startTime: "2027-06-01T00:00:00-07:00",
        endTime: "2027-06-01T23:59:00-07:00",
        allDay: true,
        timeZone: LA,
      }),
    ).toEqual({ start: { date: "2027-06-01" }, end: { date: "2027-06-02" } });
    // Across a month end.
    expect(
      googleEventTimes({
        startTime: "2027-12-31",
        endTime: "2027-12-31",
        allDay: true,
        timeZone: LA,
      }).end,
    ).toEqual({ date: "2028-01-01" });
  });

  it("leaves timed events untouched", () => {
    expect(
      googleEventTimes({
        startTime: "2027-06-01T09:00:00",
        endTime: "2027-06-01T10:00:00",
        allDay: false,
        timeZone: LA,
      }),
    ).toEqual({
      start: { dateTime: "2027-06-01T09:00:00", timeZone: LA },
      end: { dateTime: "2027-06-01T10:00:00", timeZone: LA },
    });
  });
});

describe("mapGoogleEventTimes all-day (D1)", () => {
  it("stores UTC midnight of the date, end exclusive, in any user zone", () => {
    for (const zone of [LA, SEOUL, "UTC", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
      const mapped = mapGoogleEventTimes(
        { start: { date: "2027-06-01" }, end: { date: "2027-06-02" } },
        zone,
      );
      expect(mapped?.allDay).toBe(true);
      expect(mapped?.startTime.toISOString()).toBe("2027-06-01T00:00:00.000Z");
      expect(mapped?.endTime.toISOString()).toBe("2027-06-02T00:00:00.000Z");
    }
  });

  it("keeps a multi-day event's exclusive end", () => {
    const mapped = mapGoogleEventTimes(
      { start: { date: "2027-12-30" }, end: { date: "2028-01-02" } },
      LA,
    );
    expect(mapped?.startTime.toISOString()).toBe("2027-12-30T00:00:00.000Z");
    expect(mapped?.endTime.toISOString()).toBe("2028-01-02T00:00:00.000Z");
  });

  it("stores the same value the previous date-only parse did", () => {
    expect(allDayDateToUtc("2027-06-01").getTime()).toBe(new Date("2027-06-01").getTime());
    expect(allDayDateToUtc("2028-02-29").toISOString()).toBe("2028-02-29T00:00:00.000Z");
  });

  it("falls back to Date parsing for a value that is not YYYY-MM-DD", () => {
    expect(allDayDateToUtc("2027-06-01T00:00:00Z").toISOString()).toBe("2027-06-01T00:00:00.000Z");
    expect(Number.isNaN(allDayDateToUtc("garbage").getTime())).toBe(true);
  });

  it("leaves timed events on their instant", () => {
    const mapped = mapGoogleEventTimes(
      {
        start: { dateTime: "2027-06-01T09:00:00-07:00" },
        end: { dateTime: "2027-06-01T10:00:00-07:00" },
      },
      SEOUL,
    );
    expect(mapped?.allDay).toBe(false);
    expect(mapped?.startTime.toISOString()).toBe("2027-06-01T16:00:00.000Z");
  });
});
