import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import { mockWeekEvents } from "../../api/mock/fixtures-hub";
import type { CalendarEventWire } from "../../api/wire";
import {
  addDays,
  agendaTime,
  allDayLabel,
  allDayRange,
  busyDays,
  busyDaysOfYear,
  conflictsOf,
  dayKeyOf,
  defaultFormFor,
  draftFromForm,
  eventDayKey,
  eventsOnDay,
  formFromDraft,
  isDayKey,
  isPast,
  legendOf,
  monthTitle,
  nowLineIndex,
  overlapOf,
  parseAttendees,
  reminderLabel,
  saveStateAfterFailure,
  slotLabel,
  timesOn,
  weekOf,
  weekRange,
  weekStartsOn,
  yearMonths,
  zonedInstant,
} from "./model";

const ZONE = "Asia/Seoul";
const NOW = new Date("2026-10-16T10:28:00+09:00");
const EVENTS = mockWeekEvents(NOW.getTime());
const TODAY = "2026-10-16";

describe("day keys and weeks", () => {
  it("validates and moves day keys", () => {
    expect(isDayKey("2026-10-16")).toBe(true);
    expect(isDayKey("2026-02-30")).toBe(false);
    expect(isDayKey("16/10/2026")).toBe(false);
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(dayKeyOf(NOW, ZONE)).toBe(TODAY);
    expect(dayKeyOf(NOW, "America/Los_Angeles")).toBe("2026-10-15");
  });

  it("builds Monday-first weeks (Sunday-first in English) and their range", () => {
    expect(weekStartsOn("ko-KR")).toBe(1);
    expect(weekStartsOn("en")).toBe(0);
    const week = weekOf(TODAY, 1);
    // 2026-10-16 is a Friday.
    expect(week[0]).toBe("2026-10-12");
    expect(week[6]).toBe("2026-10-18");
    expect(weekOf(TODAY, 0)[0]).toBe("2026-10-11");
    const range = weekRange(week, ZONE);
    expect(range.start.toISOString()).toBe("2026-10-11T15:00:00.000Z");
    expect(range.end.toISOString()).toBe("2026-10-18T15:00:00.000Z");
  });

  it("converts wall-clock times in a zone, across DST", () => {
    expect(zonedInstant(TODAY, "09:30", ZONE).toISOString()).toBe("2026-10-16T00:30:00.000Z");
    // 2026-11-01 is the US fall-back day: 01:30 happens in EST after the change? Pin 12:00.
    expect(zonedInstant("2026-11-01", "12:00", "America/New_York").toISOString()).toBe(
      "2026-11-01T17:00:00.000Z",
    );
  });
});

describe("agenda", () => {
  const day = eventsOnDay(EVENTS, TODAY, ZONE);

  it("lists the day's events across every calendar, by start", () => {
    expect(day.map((e) => e.id)).toEqual([
      "evt-standup",
      "evt-review",
      "evt-lunch",
      "evt-investor",
      "evt-1on1",
    ]);
    expect(eventsOnDay(EVENTS, "2026-10-15", ZONE)).toEqual([]);
    expect(eventsOnDay(EVENTS, "2026-10-17", ZONE).map((e) => e.id)).toEqual([
      "evt-doctor",
      "evt-offsite",
      "evt-dinner",
    ]);
  });

  it("marks busy days for the strip (the artboard: 13, 14, 16, 17)", () => {
    const busy = busyDays(EVENTS, weekOf(TODAY, 1), ZONE);
    expect([...busy].sort()).toEqual(["2026-10-13", "2026-10-14", "2026-10-16", "2026-10-17"]);
  });

  it("dims past events and puts the now line before the next one", () => {
    expect(day.filter((e) => isPast(e, NOW)).map((e) => e.id)).toEqual(["evt-standup"]);
    expect(nowLineIndex(day, TODAY, NOW, ZONE)).toBe(1);
    expect(nowLineIndex(day, "2026-10-17", NOW, ZONE)).toBe(-1);
    expect(nowLineIndex(day, TODAY, new Date("2026-10-16T23:00:00+09:00"), ZONE)).toBe(5);
  });

  it("finds conflicts and puts them on the earlier event", () => {
    const conflicts = conflictsOf(day);
    expect([...conflicts.keys()]).toEqual(["evt-investor"]);
    expect(conflicts.get("evt-investor")?.with.id).toBe("evt-1on1");
    expect(overlapOf(day, "evt-1on1")?.id).toBe("evt-investor");
    expect(overlapOf(day, "evt-review")).toBeNull();
    const back2back = conflictsOf(eventsOnDay(EVENTS, "2026-10-13", ZONE));
    expect(back2back.size).toBe(0);
  });

  it("shows a night event on both of its days, with the times that belong to each", () => {
    const night = {
      id: "night",
      title: "x",
      startTime: "2026-10-16T14:00:00Z", // 23:00–01:00 in Seoul
      endTime: "2026-10-16T16:00:00Z",
    } as CalendarEventWire;
    const next = "2026-10-17";
    expect(busyDays([night], [TODAY, next, "2026-10-18"], ZONE)).toEqual(new Set([TODAY, next]));
    expect(eventsOnDay([night], next, ZONE)).toEqual([night]);
    expect(timesOn(night, TODAY, ZONE).from).toEqual(new Date(night.startTime));
    expect(timesOn(night, next, ZONE)).toEqual({ from: null, until: new Date(night.endTime) });
    // A day it fills has no time of its own.
    const long = { ...night, endTime: "2026-10-18T03:00:00Z" };
    expect(timesOn(long, next, ZONE)).toEqual({ from: null, until: null });
    // One that ends at midnight stays on its day.
    const midnight = { ...night, endTime: "2026-10-16T15:00:00Z" };
    expect(eventsOnDay([midnight], next, ZONE)).toEqual([]);
    // An overlap after midnight is found from either event.
    const early = { ...night, id: "early", startTime: "2026-10-16T15:30:00Z" };
    expect(overlapOf([night, early], "night")?.id).toBe("early");
  });

  it("builds the source legend once per calendar", () => {
    const legend = legendOf(day, "personal");
    expect(legend.map((s) => s.key)).toEqual(["cal-work", "cal-icloud", "cal-partners"]);
    const week = legendOf(EVENTS, "personal");
    expect(week.find((s) => s.key === "primary")?.purpose).toBe("personal");
  });

  it("formats times and titles per locale", () => {
    expect(agendaTime(new Date("2026-10-16T09:30:00+09:00"), "ko-KR", ZONE)).toBe("9:30");
    expect(agendaTime(new Date("2026-10-16T14:00:00+09:00"), "ko-KR", ZONE)).toBe("14:00");
    expect(agendaTime(new Date("2026-10-16T14:00:00+09:00"), "en", ZONE)).toBe("2:00 PM");
    expect(monthTitle(TODAY, "ko-KR")).toEqual({ month: "10월", year: "2026" });
    expect(monthTitle(TODAY, "en").month).toBe("October");
    expect(slotLabel("2026-10-21T01:00:00.000Z", "2026-10-21T02:00:00.000Z", "ko-KR", ZONE)).toBe(
      "10월 21일 (수) · 10:00–11:00",
    );
  });
});

describe("new event draft", () => {
  const base = defaultFormFor(TODAY, NOW, ZONE);

  it("starts at the next whole hour today, 10:00 on other days", () => {
    expect(base.start).toBe("11:00");
    expect(base.end).toBe("12:00");
    expect(defaultFormFor("2026-10-20", NOW, ZONE).start).toBe("10:00");
  });

  it("refuses a missing title, a reversed time or a bad address", () => {
    expect(draftFromForm({ ...base, title: " " }, ZONE).problem).toBe("title");
    expect(draftFromForm({ ...base, title: "x", start: "12:00", end: "11:00" }, ZONE).problem).toBe(
      "time",
    );
    expect(draftFromForm({ ...base, title: "x", attendees: "a@b.co, nope" }, ZONE).problem).toBe(
      "attendees",
    );
  });

  it("builds exactly what POST /api/calendar receives", () => {
    const { draft } = draftFromForm(
      { ...base, title: " 점심 ", location: " 성수동 ", attendees: "A@x.io b@y.io a@x.io" },
      ZONE,
    );
    expect(draft).toEqual({
      title: "점심",
      startTime: "2026-10-16T02:00:00.000Z",
      endTime: "2026-10-16T03:00:00.000Z",
      location: "성수동",
      attendees: ["a@x.io", "b@y.io"],
    });
    // D2: an all-day draft carries its dates, end exclusive, in any zone.
    const allDay = draftFromForm({ ...base, title: "휴가", allDay: true }, ZONE).draft;
    expect(allDay?.startTime).toBe("2026-10-16");
    expect(allDay?.endTime).toBe("2026-10-17");
    expect(allDay?.allDay).toBe(true);
    const la = draftFromForm({ ...base, title: "Off", allDay: true }, "America/Los_Angeles").draft;
    expect(la?.startTime).toBe("2026-10-16");
    expect(parseAttendees("x@y.z;;w@v.u").valid).toEqual(["x@y.z", "w@v.u"]);
  });

  it("turns a draft back into the form", () => {
    const form = formFromDraft(
      {
        title: "디자인팀 회의",
        startTime: "2026-10-21T01:00:00.000Z",
        endTime: "2026-10-21T02:00:00.000Z",
        attendees: ["a@x.io"],
      },
      base,
      ZONE,
    );
    expect(form).toMatchObject({
      day: "2026-10-21",
      start: "10:00",
      end: "11:00",
      attendees: "a@x.io",
    });
  });
});

describe("saveStateAfterFailure", () => {
  const http = (status: number, code: string | null = null) =>
    new ApiError("http", status, `HTTP ${status}`, null, code);

  it("shows the plans prompt only for the entitlement refusal", () => {
    expect(saveStateAfterFailure(http(403, "ENTITLEMENT_REQUIRED"))).toBe("paywalled");
  });

  it("shows the plain error for every other failure", () => {
    expect(saveStateAfterFailure(http(403))).toBe("error"); // "Forbidden": not your event
    expect(saveStateAfterFailure(http(402))).toBe("error");
    expect(saveStateAfterFailure(http(500))).toBe("error");
    expect(saveStateAfterFailure(new ApiError("network", 0, "offline", null))).toBe("error");
    expect(saveStateAfterFailure(new Error("boom"))).toBe("error");
  });
});

describe("month grid", () => {
  it("adds months, clamped to the target month's last day", async () => {
    const { addMonths } = await import("./model");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonths("2026-12-16", 1)).toBe("2027-01-16");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonths("2026-03-31", -13)).toBe("2025-02-28");
  });

  it("lays out six whole weeks from the week that holds the 1st", async () => {
    const { monthGridOf, sameMonth } = await import("./model");
    // December 2026 starts on a Tuesday.
    const monday = monthGridOf("2026-12-16", 1);
    expect(monday).toHaveLength(42);
    expect(monday[0]).toBe("2026-11-30");
    expect(monday[1]).toBe("2026-12-01");
    expect(monday[41]).toBe("2027-01-10");
    const sunday = monthGridOf("2026-12-16", 0);
    expect(sunday[0]).toBe("2026-11-29");
    expect(sameMonth("2026-12-01", "2026-12-31")).toBe(true);
    expect(sameMonth("2026-11-30", "2026-12-01")).toBe(false);
  });
});

describe("all-day events (calendar plan D1/D2)", () => {
  const rent = {
    id: "evt-rent",
    title: "Rent",
    startTime: "2026-10-20T00:00:00.000Z",
    endTime: "2026-10-21T00:00:00.000Z",
    allDay: true,
  } as unknown as Parameters<typeof eventsOnDay>[0][number];

  it("reads a UTC-midnight event as its UTC date in every zone", () => {
    for (const zone of ["Asia/Seoul", "America/Los_Angeles", "UTC"]) {
      expect(allDayRange(rent, zone)).toEqual({ first: "2026-10-20", endExclusive: "2026-10-21" });
      expect(eventsOnDay([rent], "2026-10-20", zone).map((e) => e.id)).toEqual(["evt-rent"]);
      expect(eventsOnDay([rent], "2026-10-19", zone)).toEqual([]);
      expect(eventsOnDay([rent], "2026-10-21", zone)).toEqual([]);
      expect(eventDayKey(rent, zone)).toBe("2026-10-20");
    }
  });

  it("reads date-only values, multi-day spans and legacy local-midnight rows", () => {
    expect(allDayRange({ startTime: "2026-10-20", endTime: "2026-10-23" }, ZONE)).toEqual({
      first: "2026-10-20",
      endExclusive: "2026-10-23",
    });
    // Legacy: Seoul midnight of Oct 20 written as an instant.
    expect(
      allDayRange(
        { startTime: "2026-10-19T15:00:00.000Z", endTime: "2026-10-20T15:00:00.000Z" },
        ZONE,
      ),
    ).toEqual({ first: "2026-10-20", endExclusive: "2026-10-21" });
    // A missing or reversed end still covers the start day.
    expect(allDayRange({ startTime: "2026-10-20", endTime: "2026-10-20" }, ZONE)).toEqual({
      first: "2026-10-20",
      endExclusive: "2026-10-21",
    });
    expect(allDayRange({ startTime: "nope", endTime: "2026-10-20" }, ZONE)).toBeNull();
  });

  it("labels an all-day draft by its dates, not shifted by the zone", () => {
    const one = allDayLabel(
      { startTime: "2026-10-20", endTime: "2026-10-21" },
      "en",
      "America/Los_Angeles",
    );
    expect(one).toBe("Tue, October 20");
    const span = allDayLabel({ startTime: "2026-10-20", endTime: "2026-10-23" }, "en", ZONE);
    expect(span).toBe("Tue, October 20 – Thu, October 22");
  });

  it("turns an all-day draft back into a form on its own date", () => {
    const form = formFromDraft(
      { title: "Rent", startTime: "2026-10-20", endTime: "2026-10-21", allDay: true },
      defaultFormFor(TODAY, NOW, ZONE),
      "America/Los_Angeles",
    );
    expect(form).toMatchObject({ day: "2026-10-20", allDay: true });
  });
});

describe("reminder line", () => {
  const t = (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key;

  it("counts back from the start of a timed event", () => {
    expect(reminderLabel(0, false, t)).toBe("calendar.draft.remind.atStart");
    expect(reminderLabel(30, false, t)).toBe('calendar.draft.remind.minutesBefore:{"n":30}');
    expect(reminderLabel(120, false, t)).toBe('calendar.draft.remind.hoursBefore:{"n":2}');
    expect(reminderLabel(1440, false, t)).toBe("calendar.draft.remind.dayBefore");
    expect(reminderLabel(2880, false, t)).toBe('calendar.draft.remind.daysBefore:{"n":2}');
  });

  it("counts back from 00:00 of an all-day event's day", () => {
    expect(reminderLabel(0, true, t)).toBe('calendar.draft.remind.sameDayAt:{"time":"00:00"}');
    expect(reminderLabel(900, true, t)).toBe('calendar.draft.remind.dayBeforeAt:{"time":"09:00"}');
    expect(reminderLabel(2340, true, t)).toBe(
      'calendar.draft.remind.daysBeforeAt:{"n":2,"time":"09:00"}',
    );
  });
});

describe("the year", () => {
  const event = (startTime: string, endTime: string, allDay = false) =>
    ({ id: startTime, title: "x", startTime, endTime, allDay }) as CalendarEventWire;

  it("has twelve months", () => {
    const months = yearMonths("2028-02-29");
    expect(months).toHaveLength(12);
    expect([months[0], months[11]]).toEqual(["2028-01-01", "2028-12-01"]);
  });

  it("marks the same days as the week strip, clipped to the year", () => {
    const events = [
      event("2026-12-31T16:00:00.000Z", "2026-12-31T17:00:00.000Z"), // Jan 1 in Seoul
      event("2026-06-01T00:00:00.000Z", "2026-06-03T00:00:00.000Z", true),
      event("2026-12-30T00:00:00.000Z", "2027-01-03T00:00:00.000Z", true),
      event("2026-12-31T14:00:00.000Z", "2026-12-31T17:00:00.000Z"), // 23:00–02:00, both years
      event("not a date", "2026-06-05T00:00:00.000Z"),
    ];
    expect([...busyDaysOfYear(events, "2026", "Asia/Seoul")].sort()).toEqual([
      "2026-06-01",
      "2026-06-02",
      "2026-12-30",
      "2026-12-31",
    ]);
    expect([...busyDaysOfYear(events, "2027", "Asia/Seoul")].sort()).toEqual([
      "2027-01-01",
      "2027-01-02",
    ]);
  });
});
