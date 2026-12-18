// Pins the Calendar v2 Year view math (calendar plan 2026-12-18, R12): the
// view's days and fetch range cover the whole year, ‹ › move a year, `y`/`6`
// open it, and the segments read Day · Week · Month · Year · Schedule.
import { describe, expect, it } from "vitest";
import {
  CALENDAR_VIEWS,
  rangeForDays,
  rangeTitle,
  segmentViews,
  shiftAnchor,
  VIEW_KEYS,
  visibleDays,
  yearDays,
  yearMonths,
  yearStartKey,
} from "../../../web/src/components/calendar/view-model";

const LA = "America/Los_Angeles";

describe("year view model", () => {
  it("shows every day of the anchor's year", () => {
    const days = visibleDays("year", "2027-06-01");
    expect(days).toHaveLength(365);
    expect(days[0]).toBe("2027-01-01");
    expect(days[364]).toBe("2027-12-31");
    expect(yearDays("2028-02-10")).toHaveLength(366);
    expect(yearStartKey("2027-06-01")).toBe("2027-01-01");
  });

  it("fetches the whole year in the display zone", () => {
    const range = rangeForDays(visibleDays("year", "2027-06-01"), LA);
    expect(range.start.toISOString()).toBe("2027-01-01T08:00:00.000Z");
    expect(range.end.toISOString()).toBe("2028-01-01T08:00:00.000Z");
  });

  it("moves a year with ‹ ›, folding Feb 29 to Feb 28", () => {
    expect(shiftAnchor("year", "2027-06-01", 1)).toBe("2028-06-01");
    expect(shiftAnchor("year", "2027-06-01", -1)).toBe("2026-06-01");
    expect(shiftAnchor("year", "2028-02-29", 1)).toBe("2029-02-28");
    expect(shiftAnchor("year", "2028-02-29", -1)).toBe("2027-02-28");
  });

  it("titles the header with the year", () => {
    expect(rangeTitle("year", visibleDays("year", "2027-06-01"), "en-US")).toBe("2027");
    expect(rangeTitle("year", visibleDays("year", "2027-06-01"), "ko-KR")).toBe("2027년");
  });

  it("builds 12 Monday-first mini months", () => {
    const months = yearMonths("2027-06-01");
    expect(months).toHaveLength(12);
    expect(months.map((m) => m.monthKey)[5]).toBe("2027-06-01");
    // 2027-06-01 is a Tuesday: one padding cell, then the 1st.
    const june = months[5];
    expect(june.weeks[0]).toEqual([
      null,
      "2027-06-01",
      "2027-06-02",
      "2027-06-03",
      "2027-06-04",
      "2027-06-05",
      "2027-06-06",
    ]);
    for (const m of months) {
      const days = m.weeks.flat().filter((d): d is string => d !== null);
      expect(days[0]).toBe(m.monthKey);
      expect(days.every((d) => d.slice(0, 7) === m.monthKey.slice(0, 7))).toBe(true);
      expect(m.weeks.every((w) => w.length === 7)).toBe(true);
    }
    // February 2027 starts on a Monday and has exactly 4 weeks.
    expect(months[1].weeks).toHaveLength(4);
  });

  it("opens with y / 6, as Google Calendar does", () => {
    expect(VIEW_KEYS.y).toBe("year");
    expect(VIEW_KEYS["6"]).toBe("year");
  });

  it("orders the segments Day · Week · Month · Year · Schedule, 3 days only when narrow", () => {
    expect(CALENDAR_VIEWS).toContain("year");
    expect(segmentViews(1280, "week")).toEqual(["day", "week", "month", "year", "agenda"]);
    expect(segmentViews(700, "week")).toEqual(["day", "3day", "week", "month", "year", "agenda"]);
    expect(segmentViews(1280, "3day")).toContain("3day");
  });
});
