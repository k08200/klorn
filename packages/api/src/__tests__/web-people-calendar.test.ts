import { describe, expect, it } from "vitest";
import {
  hourLabel,
  mailDeadlines,
  mailOffers,
  spanTitle,
} from "../../../web/src/components/calendar/people-week.js";
import { visibleDays } from "../../../web/src/components/calendar/view-model.js";
import { clauseLead } from "../../../web/src/lib/people-home.js";

/** The calendar's inside under PEOPLE_HOME (founder design v10, picture 5). */

const WEEK = visibleDays("week", "2026-12-23", false, true);

describe("the week that begins today", () => {
  it("shows seven days from the anchor, five on a narrow calendar", () => {
    expect(WEEK[0]).toBe("2026-12-23");
    expect(WEEK.at(-1)).toBe("2026-12-29");
    expect(visibleDays("week", "2026-12-23", true, true)).toHaveLength(5);
  });
  it("leaves the week alone without the flag", () => {
    expect(visibleDays("week", "2026-12-23")[0]).toBe("2026-12-21");
  });
});

describe("the title", () => {
  it("says the span, and the year only when it is another one", () => {
    expect(spanTitle(WEEK, "2026-12-23", "ko")).toBe("12월 23일부터 29일");
    expect(spanTitle(WEEK, "2026-12-23", "en")).toMatch(/^December 23\s–\s29$/);
    expect(spanTitle(WEEK, "2028-01-01", "en")).toContain("2026");
    const over = visibleDays("week", "2026-12-30", false, true);
    expect(spanTitle(over, "2026-12-30", "ko")).toBe("12월 30일부터 1월 5일");
  });
  it("names the weekday of a single day", () => {
    expect(spanTitle(["2026-12-23"], "2026-12-23", "ko")).toBe("12월 23일 수요일");
    expect(spanTitle([], "2026-12-23", "ko")).toBe("");
  });
});

describe("the hour beside its line", () => {
  it("is short in every language", () => {
    expect([9, 12, 13].map((h) => hourLabel(h, "ko"))).toEqual(["오전 9", "낮 12", "오후 1"]);
    expect([9, 12, 13].map((h) => hourLabel(h, "en"))).toEqual(["9 AM", "12 PM", "1 PM"]);
    expect(hourLabel(9, "zh")).toMatch(/^上午\s?9时?$/);
  });
});

describe("mail deadlines", () => {
  const due = (dueAt: string | null, dueTimeKnown?: boolean) => ({
    emailId: "m-1",
    title: "Contract",
    name: "Ann",
    dueAt,
    ...(dueTimeKnown !== undefined && { dueTimeKnown }),
  });
  const one = (at: string | null, known?: boolean) =>
    mailDeadlines([due(at, known)], "2026-12-23", "Asia/Seoul")[0];

  it("stands at its hour in the user's zone", () => {
    expect(one("2026-12-23T09:00:00Z")).toMatchObject({
      dayKey: "2026-12-23",
      minutes: 18 * 60,
      urgent: true,
    });
  });
  it("covers the day when the hour is not known", () => {
    expect(one("2026-12-24T03:00:00Z", false)).toMatchObject({
      dayKey: "2026-12-24",
      minutes: null,
      urgent: false,
    });
    expect(one("2026-12-24T14:59:00Z").minutes).toBeNull();
  });
  it("drops what has no readable date", () => {
    expect(one(null)).toBeUndefined();
    expect(one("soon")).toBeUndefined();
  });
});

describe("mailOffers", () => {
  it("places each time a waiting mail offers in the user's day, and skips a broken one", () => {
    const offers = mailOffers(
      [
        {
          emailId: "e-1",
          title: "커피챗",
          name: "이준호",
          offeredTimes: ["2026-12-28T16:00:00.000Z", "soon"],
        },
        { emailId: "e-2", title: "견적", name: "최민지" },
      ],
      "Asia/Seoul",
    );
    expect(offers).toHaveLength(1);
    // One in the morning of the next day in Seoul; never red.
    expect(offers[0]).toMatchObject({
      emailId: "e-1",
      dayKey: "2026-12-29",
      minutes: 60,
      urgent: false,
      offer: true,
    });
  });
});

describe("clauseLead", () => {
  it("keeps a short lead, and cuts a long one at a word", () => {
    expect(clauseLead("within ")).toBe("within ");
    const cut = clauseLead(`${"The buyer pays the full price of the goods ".repeat(3)}within `);
    expect(cut.startsWith("…")).toBe(true);
    expect(cut.endsWith("within ")).toBe(true);
    expect(cut.length).toBeLessThanOrEqual(49);
  });
});
