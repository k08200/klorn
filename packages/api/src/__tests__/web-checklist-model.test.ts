/** What the checklist shows (packages/web/src/lib/checklist.ts), without a browser. */

import type { ChecklistItem } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  addDays,
  dueFromFields,
  dueWords,
  groupItems,
  homeItems,
  inView,
  onClock,
  openCount,
} from "../../../web/src/lib/checklist";
import { goEntries } from "../../../web/src/lib/palette/sources/go";

const item = (id: string, over: Partial<ChecklistItem> = {}): ChecklistItem => ({
  id,
  title: id,
  state: "todo",
  area: "work",
  due: null,
  overdue: false,
  dueToday: false,
  remindAt: null,
  quietUntil: null,
  doneAt: null,
  doneToday: false,
  mail: null,
  promise: null,
  askDone: false,
  ...over,
});
const TODAY = "2027-01-05";

describe("the checklist's views", () => {
  const items = [
    item("late", { overdue: true }),
    item("today", { dueToday: true, area: "personal" }),
    item("some-day"),
    item("doing", { state: "doing" }),
    item("done-today", { state: "done", doneToday: true, dueToday: true }),
    item("done-before", { state: "done", dueToday: true }),
  ];
  const ids = (list: readonly ChecklistItem[]) => list.map((one) => one.id);

  it("Today is due today, late, being done, and finished today", () => {
    expect(ids(items.filter((one) => inView(one, "today")))).toEqual([
      "late",
      "today",
      "doing",
      "done-today",
    ]);
    expect(openCount(items, "today")).toBe(3);
    expect(openCount(items, "work")).toBe(3);
    expect(openCount(items, "all")).toBe(4);
  });

  it("puts each item in one group, and folds away what was finished before today", () => {
    const groups = groupItems(items, "all");
    expect(ids(groups.doing)).toEqual(["doing"]);
    expect(ids(groups.todo)).toEqual(["late", "today", "some-day"]);
    expect(ids(groups.doneToday)).toEqual(["done-today"]);
    expect(ids(groups.doneBefore)).toEqual(["done-before"]);
    expect(ids(homeItems(items))).toEqual(["doing", "late", "today"]);
  });
});

describe("its days and times", () => {
  it("names the near days in the reader's language, on the wall clock given", () => {
    const at = (date: string, time: string | null = null) => ({ date, time });
    expect(dueWords(at(TODAY, "15:00"), TODAY, "en")).toMatch(/^today 3:00\sPM$/);
    expect(dueWords(at("2027-01-04"), TODAY, "ko")).toBe("어제");
    expect(dueWords(at("2027-01-06"), TODAY, "zh")).toBe("明天");
    expect(dueWords(at("2027-01-12"), TODAY, "en")).toBe("Tue, Jan 12");
    expect(dueWords(at("2028-01-12"), TODAY, "en")).toContain("2028");
  });

  it("reads a time alone as its next occurrence", () => {
    const now = { date: "2027-12-31", time: "15:00" };
    expect(dueFromFields("", "16:00", now)).toEqual({ date: "2027-12-31", time: "16:00" });
    expect(dueFromFields("", "09:00", now)).toEqual({ date: "2028-01-01", time: "09:00" });
    expect(dueFromFields("2027-12-31", "", now)).toEqual({ date: "2027-12-31", time: null });
    expect(dueFromFields("", "", now)).toBeNull();
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("puts an instant on the person's clock, not the device's", () => {
    expect(onClock("2027-01-05T15:30:00Z", "Asia/Seoul")).toEqual({
      date: "2027-01-06",
      time: "00:30",
    });
    expect(onClock("2027-01-05T15:30:00Z", "America/New_York").time).toBe("10:30");
  });
});

describe("the command palette", () => {
  it("opens the checklist only for a user who has it", () => {
    const ctx = { query: "", t: (key: string) => key, actions: [], subscriptionsAvailable: false };
    const has = (user: { checklist?: boolean }) =>
      goEntries({ ...ctx, user }).some((entry) => entry.id === "go.checklist");
    expect(has({ checklist: true })).toBe(true);
    expect(has({})).toBe(false);
  });
});
