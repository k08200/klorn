/** The web app's own part of the four states: groups, due days, piles, and who sees them. */
import type { EmailListItem } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  cameWords,
  dueWords,
  faceColour,
  fourStatesOn,
  groupRows,
  isStateView,
  lateWords,
  pileRows,
} from "../../../web/src/lib/mail-state";

// 1 January, 23:30 in Seoul: the day there is not the day in UTC.
const clock = { now: new Date("2027-01-01T14:30:00Z"), timeZone: "Asia/Seoul" };
const row = (id: string, mailState: object = {}, date = "2027-01-01T01:00:00Z") =>
  ({ id, date, mailState: { state: "mine", ...mailState } }) as unknown as EmailListItem;
const ids = (groups: { id: string; rows: EmailListItem[] }[]) =>
  Object.fromEntries(groups.map((group) => [group.id, group.rows.map(({ id }) => id)]));

describe("who sees the four states", () => {
  it("only whom the server opened them to, in the frame made for them", () => {
    expect(
      fourStatesOn({ fourStates: true, peopleHome: true, shellV3: true, unifiedHome: true }),
    ).toBe(true);
    expect(fourStatesOn({ fourStates: true, shellV3: true, unifiedHome: true })).toBe(false);
    expect(fourStatesOn({ peopleHome: true, shellV3: true, unifiedHome: true })).toBe(false);
    expect(fourStatesOn(null)).toBe(false);
  });

  it("a view is one of the four, or one of the lists beside them; a lane is none", () => {
    for (const view of ["mine", "waiting", "see", "done", "later", "unsorted", "all"]) {
      expect(isStateView(view)).toBe(true);
    }
    for (const view of ["PUSH", "queue", "", null, "constructor"]) {
      expect(isStateView(view)).toBe(false);
    }
  });
});

describe("the due day", () => {
  it("is today until the day is over where the user is", () => {
    const today = { dueAt: "2027-01-01T14:59:00Z", dueTimeKnown: false };
    expect(dueWords(today, "en", clock)).toEqual({ key: "state.due.today", vars: {} });
    expect(lateWords(today, clock)).toBeNull();
    const tomorrow = { dueAt: "2027-01-01T15:10:00Z", dueTimeKnown: false };
    expect(dueWords(tomorrow, "en", clock)?.key).toBe("state.due.tomorrow");
  });

  it("names the hour when there is one, and is late once it has passed", () => {
    const passed = { dueAt: "2027-01-01T09:00:00Z", dueTimeKnown: true };
    expect(dueWords(passed, "en", clock)).toMatchObject({ key: "state.due.todayTime" });
    expect(dueWords(passed, "en", clock)?.vars?.time).toMatch(/^6(:00)?\sPM$/);
    expect(lateWords(passed, clock)?.key).toBe("state.late.hour");
    expect(lateWords({ dueAt: "2026-12-31T03:00:00Z" }, clock)?.key).toBe("state.late.day");
    expect(lateWords({ dueAt: "2026-12-29T03:00:00Z" }, clock)).toEqual({
      key: "state.late.days",
      vars: { count: "3" },
    });
  });

  it("says nothing without a day, or with one that cannot be read", () => {
    for (const dueAt of [null, undefined, "soon"]) {
      expect(dueWords({ dueAt } as never, "en", clock)).toBeNull();
      expect(lateWords({ dueAt } as never, clock)).toBeNull();
    }
    expect(cameWords("soon", "en", clock)).toBe("");
  });

  it("says when a mail came: the hour, yesterday, the date, and the year of an old one", () => {
    expect(cameWords("2027-01-01T01:00:00Z", "en", clock)).toMatch(/^10(:00)?\sAM$/);
    expect(cameWords("2026-12-31T01:00:00Z", "en", clock)).toBe("yesterday");
    expect(cameWords("2026-12-20T01:00:00Z", "en", clock)).toMatch(/Dec 20.*26/);
  });
});

describe("the groups of a list", () => {
  it("puts what is mine by its day, each mail once, what is late with today", () => {
    const rows = [
      row("none"),
      row("far", { dueAt: "2027-02-01T03:00:00Z" }),
      row("late", { dueAt: "2026-12-20T03:00:00Z" }),
      row("week", { dueAt: "2027-01-05T03:00:00Z" }),
      row("now", { dueAt: "2027-01-01T03:00:00Z" }),
    ];
    const groups = groupRows("mine", rows, clock);
    expect(groups.map(({ id }) => id)).toEqual(["today", "week", "ahead", "undated"]);
    expect(ids(groups)).toEqual({
      today: ["late", "now"],
      week: ["week"],
      ahead: ["far"],
      undated: ["none"],
    });
  });

  it("needs no heading when nothing has a day, and none for who is waited for", () => {
    expect(groupRows("mine", [row("a"), row("b")], clock)).toMatchObject([{ heading: null }]);
    expect(groupRows("waiting", [row("a")], clock)).toMatchObject([{ heading: null }]);
    expect(groupRows("waiting", [], clock)).toEqual([]);
  });

  it("puts the rest by the day it came", () => {
    const rows = [
      row("a"),
      row("b", {}, "2026-12-31T01:00:00Z"),
      row("c", {}, "2026-12-28T01:00:00Z"),
      row("d", {}, "2026-11-01T01:00:00Z"),
      row("e", {}, "broken"),
    ];
    expect(ids(groupRows("done", rows, clock))).toEqual({
      today: ["a"],
      yesterday: ["b"],
      lastWeek: ["c"],
      before: ["d", "e"],
    });
  });

  it("piles parcels and adverts from two on, and loses none", () => {
    const rows = [
      row("ad1", { pile: "ads" }),
      row("note"),
      row("box", { pile: "parcels" }),
      row("ad2", { pile: "ads" }),
    ];
    const piled = pileRows(rows);
    expect(piled.rows.map(({ id }) => id)).toEqual(["note", "box"]);
    expect(ids(piled.piles)).toEqual({ ads: ["ad1", "ad2"] });
  });

  it("gives one sender one colour", () => {
    expect(faceColour("한도윤")).toBe(faceColour("한도윤"));
    expect(faceColour("")).toMatch(/^#[0-9a-f]{6}$/);
  });
});
