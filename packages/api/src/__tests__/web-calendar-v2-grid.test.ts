// Pins the Calendar v2 (CALENDAR_V2) grid models in packages/web: zoned time,
// the view ranges and the time-grid overlap layout. The web package has no
// unit-test runner, so its import-free models are exercised from here.
import { describe, expect, it } from "vitest";
import {
  allDayEventsFor,
  eventsOnDay,
  layoutDay,
  layoutDays,
  MIN_BLOCK_MINUTES,
  nowMinutes,
  overlapCount,
  segmentForDay,
  snapSlot,
} from "../../../web/src/components/calendar/time-grid/layout";
import {
  defaultViewForWidth,
  openingView,
  rangeForDays,
  rangeTitle,
  shiftAnchor,
  VIEW_KEYS,
  viewStorageKey,
  visibleDays,
  weekStartKey,
  workWeekForWidth,
} from "../../../web/src/components/calendar/view-model";
import {
  addDays,
  dayKeyIn,
  formatHhMm,
  isValidTimeZone,
  minutesIn,
  parseHhMm,
  weekdayOfKey,
  zonedInstant,
  zoneOffsetMs,
} from "../../../web/src/components/calendar/zoned-time";

const SEOUL = "Asia/Seoul";
const NY = "America/New_York";

describe("zoned time", () => {
  it("reads an instant's day and minutes in the display zone, not the host's", () => {
    // 2026-12-15T15:30Z is 00:30 on the 16th in Seoul and 10:30 on the 15th in New York.
    const at = new Date("2026-12-15T15:30:00Z");
    expect(dayKeyIn(at, SEOUL)).toBe("2026-12-16");
    expect(minutesIn(at, SEOUL)).toBe(30);
    expect(dayKeyIn(at, NY)).toBe("2026-12-15");
    expect(minutesIn(at, NY)).toBe(10 * 60 + 30);
  });

  it("turns a wall time in a zone into the instant", () => {
    expect(zonedInstant("2026-12-17", 15 * 60, SEOUL).toISOString()).toBe(
      "2026-12-17T06:00:00.000Z",
    );
    expect(zonedInstant("2026-12-17", 15 * 60, NY).toISOString()).toBe("2026-12-17T20:00:00.000Z");
    // Minutes past 24h run into the next day.
    expect(zonedInstant("2026-12-17", 25 * 60, SEOUL).toISOString()).toBe(
      "2026-12-17T16:00:00.000Z",
    );
  });

  it("survives a DST change on both sides", () => {
    // New York springs forward on 2026-03-08 (EST −5 → EDT −4).
    expect(zonedInstant("2026-03-07", 12 * 60, NY).toISOString()).toBe("2026-03-07T17:00:00.000Z");
    expect(zonedInstant("2026-03-08", 12 * 60, NY).toISOString()).toBe("2026-03-08T16:00:00.000Z");
    expect(zoneOffsetMs(new Date("2026-07-01T12:00:00Z"), NY)).toBe(-4 * 3_600_000);
    // A skipped wall time (02:30 does not exist that day) still lands in the day.
    expect(dayKeyIn(zonedInstant("2026-03-08", 150, NY), NY)).toBe("2026-03-08");
  });

  it("parses and formats HH:MM and shifts day keys across month and year ends", () => {
    expect(parseHhMm("09:05")).toBe(545);
    expect(parseHhMm("24:00")).toBeNull();
    expect(parseHhMm("9:5")).toBeNull();
    expect(formatHhMm(545)).toBe("09:05");
    expect(formatHhMm(1440 + 30)).toBe("00:30");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2028-03-01", -1)).toBe("2028-02-29");
    expect(addDays("nope", 1)).toBe("nope");
    expect(weekdayOfKey("2026-12-14")).toBe(1); // Monday
  });

  it("knows a real zone from a typo", () => {
    expect(isValidTimeZone(SEOUL)).toBe(true);
    expect(isValidTimeZone("Asia/Nowhere")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
  });
});

describe("view model", () => {
  it("opens on Week on a desktop, 3 days on a medium screen, the agenda on a phone", () => {
    expect(defaultViewForWidth(1400)).toBe("week");
    expect(defaultViewForWidth(900)).toBe("week");
    expect(defaultViewForWidth(700)).toBe("3day");
    expect(defaultViewForWidth(390)).toBe("agenda");
    // Week is Monday–Friday under 1000px (README §2.1).
    expect(workWeekForWidth(999)).toBe(true);
    expect(workWeekForWidth(1000)).toBe(false);
  });

  it("opens on the stored view, and on the width's default without a usable one (#2115)", () => {
    expect(openingView("month", 1400)).toBe("month");
    expect(openingView("day", 390)).toBe("day");
    expect(openingView(null, 1400)).toBe("week");
    expect(openingView("fortnight", 700)).toBe("3day");
    // 3 days is offered only on a narrow calendar.
    expect(openingView("3day", 700)).toBe("3day");
    expect(openingView("3day", 1400)).toBe("week");
  });

  it("a phone-width calendar keeps its own view (#2115)", () => {
    expect(viewStorageKey(390)).not.toBe(viewStorageKey(1400));
    expect(viewStorageKey(700)).toBe(viewStorageKey(1400));
  });

  it("weeks start on Monday and the work week drops the weekend", () => {
    expect(weekStartKey("2026-12-20")).toBe("2026-12-14"); // Sunday → its Monday
    expect(weekStartKey("2026-12-14")).toBe("2026-12-14");
    expect(visibleDays("week", "2026-12-17")).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-16",
      "2026-12-17",
      "2026-12-18",
      "2026-12-19",
      "2026-12-20",
    ]);
    expect(visibleDays("week", "2026-12-17", true)).toHaveLength(5);
    expect(visibleDays("3day", "2026-12-31")).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(visibleDays("day", "2026-12-17")).toEqual(["2026-12-17"]);
    expect(visibleDays("day", "bad")).toEqual([]);
  });

  it("a month is six Monday-first weeks holding the 1st", () => {
    const days = visibleDays("month", "2026-12-17");
    expect(days).toHaveLength(42);
    expect(days[0]).toBe("2026-11-30");
    expect(days).toContain("2026-12-01");
    expect(days).toContain("2026-12-31");
  });

  it("fetches local midnight to local midnight in the display zone", () => {
    const { start, end } = rangeForDays(["2026-12-14", "2026-12-20"], SEOUL);
    expect(start.toISOString()).toBe("2026-12-13T15:00:00.000Z");
    expect(end.toISOString()).toBe("2026-12-20T15:00:00.000Z");
  });

  it("‹ › move by the view's own step", () => {
    expect(shiftAnchor("day", "2026-12-17", 1)).toBe("2026-12-18");
    expect(shiftAnchor("3day", "2026-12-17", -1)).toBe("2026-12-14");
    expect(shiftAnchor("week", "2026-12-17", 1)).toBe("2026-12-24");
    expect(shiftAnchor("agenda", "2026-12-17", -1)).toBe("2026-12-10");
    expect(shiftAnchor("month", "2026-12-17", 1)).toBe("2027-01-01");
    expect(shiftAnchor("month", "2026-01-31", -1)).toBe("2025-12-01");
  });

  it("titles the range in the UI language", () => {
    expect(rangeTitle("month", visibleDays("month", "2026-12-17"), "en-US")).toBe("December 2026");
    expect(rangeTitle("day", ["2026-12-15"], "en-US")).toBe("Tue, Dec 15, 2026");
    const week = rangeTitle("week", visibleDays("week", "2026-12-17"), "en-US");
    expect(week).toMatch(/Dec 14/);
    expect(week).toMatch(/20, 2026/);
    expect(rangeTitle("week", [], "en-US")).toBe("");
  });

  it("maps the Google-style view keys (calendar.md §7)", () => {
    expect(VIEW_KEYS.d).toBe("day");
    expect(VIEW_KEYS.w).toBe("week");
    expect(VIEW_KEYS.m).toBe("month");
    expect(VIEW_KEYS.a).toBe("agenda");
    expect(VIEW_KEYS.x).toBe("3day");
    expect(VIEW_KEYS["2"]).toBe("week");
    expect(VIEW_KEYS.j).toBeUndefined();
  });
});

function ev(id: string, start: string, end: string, allDay = false) {
  return { id, startTime: start, endTime: end, allDay };
}

describe("time-grid layout", () => {
  const day = "2026-12-17";
  // Seoul wall times → instants (UTC+9, no DST).
  const at = (hhmm: string) => zonedInstant(day, parseHhMm(hhmm) ?? 0, SEOUL).toISOString();

  it("places an event at its local minutes", () => {
    const [p] = layoutDay([ev("a", at("09:00"), at("10:30"))], day, SEOUL);
    expect(p).toMatchObject({ top: 540, height: 90, column: 0, columns: 1, overlaps: false });
  });

  it("puts overlapping events side by side and flags them; back-to-back is not an overlap", () => {
    const out = layoutDay(
      [
        ev("standup", at("09:00"), at("09:30")),
        ev("one-on-one", at("10:00"), at("11:00")),
        ev("investor", at("10:30"), at("11:30")),
        ev("lunch", at("11:30"), at("12:30")),
      ],
      day,
      SEOUL,
    );
    const by = new Map(out.map((p) => [p.event.id, p]));
    expect(by.get("standup")).toMatchObject({ columns: 1, overlaps: false });
    expect(by.get("one-on-one")).toMatchObject({ column: 0, columns: 2, overlaps: true });
    expect(by.get("investor")).toMatchObject({ column: 1, columns: 2, overlaps: true });
    expect(by.get("investor")?.overlapsWith).toEqual(["one-on-one"]);
    // Lunch starts exactly when the investor call ends.
    expect(by.get("lunch")).toMatchObject({ columns: 1, overlaps: false });
  });

  it("reuses a freed column inside one cluster", () => {
    const out = layoutDay(
      [
        ev("long", at("09:00"), at("12:00")),
        ev("early", at("09:00"), at("10:00")),
        ev("late", at("10:00"), at("11:00")),
      ],
      day,
      SEOUL,
    );
    const by = new Map(out.map((p) => [p.event.id, p]));
    expect(by.get("long")?.column).toBe(0);
    expect(by.get("early")?.column).toBe(1);
    expect(by.get("late")?.column).toBe(1);
    expect(by.get("late")?.columns).toBe(2);
    expect(by.get("early")?.overlapsWith).toEqual(["long"]);
  });

  it("is deterministic whatever order the events come in", () => {
    const list = [
      ev("b", at("10:00"), at("11:00")),
      ev("a", at("10:00"), at("11:00")),
      ev("c", at("10:15"), at("10:45")),
    ];
    const one = layoutDay(list, day, SEOUL).map((p) => [p.event.id, p.column]);
    const two = layoutDay([...list].reverse(), day, SEOUL).map((p) => [p.event.id, p.column]);
    expect(one).toEqual(two);
  });

  it("cuts an overnight event at midnight and marks both halves", () => {
    const overnight = ev(
      "red-eye",
      at("22:00"),
      zonedInstant(addDays(day, 1), 120, SEOUL).toISOString(),
    );
    const first = segmentForDay(overnight, day, SEOUL);
    const second = segmentForDay(overnight, addDays(day, 1), SEOUL);
    expect(first).toMatchObject({
      start: 1320,
      end: 1440,
      continuesAfter: true,
      continuesBefore: false,
    });
    expect(second).toMatchObject({
      start: 0,
      end: 120,
      continuesBefore: true,
      continuesAfter: false,
    });
  });

  it("draws a zero-length event at a minimum height, on its own day only", () => {
    const [p] = layoutDay([ev("ping", at("09:00"), at("09:00"))], day, SEOUL);
    expect(p.height).toBe(MIN_BLOCK_MINUTES);
    expect(segmentForDay(ev("ping", at("00:00"), at("00:00")), addDays(day, -1), SEOUL)).toBeNull();
  });

  it("leaves all-day events to the all-day row and reads their days from the UTC date (D1)", () => {
    const offsite = ev("offsite", "2026-12-16T00:00:00.000Z", "2026-12-18T00:00:00.000Z", true);
    expect(layoutDay([offsite], "2026-12-16", SEOUL)).toEqual([]);
    expect(allDayEventsFor([offsite], "2026-12-16", SEOUL)).toHaveLength(1);
    expect(allDayEventsFor([offsite], "2026-12-17", SEOUL)).toHaveLength(1);
    expect(allDayEventsFor([offsite], "2026-12-18", SEOUL)).toHaveLength(0);
  });

  it("lists a day's events all-day first, then by start", () => {
    const list = eventsOnDay(
      [
        ev("late", at("15:00"), at("16:00")),
        ev("early", at("08:00"), at("09:00")),
        ev(
          "holiday",
          zonedInstant(day, 0, SEOUL).toISOString(),
          zonedInstant(addDays(day, 1), 0, SEOUL).toISOString(),
          true,
        ),
      ],
      day,
      SEOUL,
    );
    expect(list.map((e) => e.id)).toEqual(["holiday", "early", "late"]);
  });

  it("counts overlapping events across the shown days and finds the Now line", () => {
    const layout = layoutDays(
      [ev("a", at("10:00"), at("11:00")), ev("b", at("10:30"), at("11:30"))],
      [day, addDays(day, 1)],
      SEOUL,
    );
    expect(overlapCount(layout)).toBe(2);
    expect(nowMinutes(new Date(at("13:45")), day, SEOUL)).toBe(13 * 60 + 45);
    expect(nowMinutes(new Date(at("13:45")), addDays(day, 1), SEOUL)).toBeNull();
  });

  it("snaps a picked slot and keeps it inside the day", () => {
    expect(snapSlot(9 * 60 + 17, 15, 15)).toBe(9 * 60 + 15);
    expect(snapSlot(-20)).toBe(0);
    expect(snapSlot(1439, 30, 30)).toBe(1410);
  });
});
