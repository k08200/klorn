/** What Settings tells each kind of account about its AI use (packages/web/src/lib/usage-person.ts). */

import type { UsagePerson } from "@klorn/contract";
import { describe, expect, it } from "vitest";
import { type AiShare, parseAiShare } from "../../../web/src/lib/ai-share";
import {
  countsLeft,
  daysLeft,
  nearlyUsedWays,
  parseUsagePerson,
  showsWeek,
  usedPercent,
  waysOn,
} from "../../../web/src/lib/usage-person";

const share = (over: Partial<AiShare> = {}): AiShare => ({
  percent: 40,
  resetsAt: "2027-01-04T00:00:00.000Z",
  state: "open",
  resumesAt: null,
  ownKey: false,
  ownSharePercent: null,
  ownKeyUse: null,
  extra: null,
  ...over,
});
const person = (over: Partial<UsagePerson> = {}): UsagePerson => ({
  who: "paid",
  plan: "PRO",
  trialEndsAt: null,
  tastes: null,
  most: [],
  smaller: null,
  ownKeyMonthCents: null,
  pot: null,
  maxOnSale: false,
  ...over,
});
const forSale = { leftPercent: 0, packPercent: 250, onSale: true };

describe("what is shown", () => {
  it("is counts for Free, and no bar for Free or an own key", () => {
    expect(showsWeek(share(), person())).toBe(true);
    expect(showsWeek(share(), person({ who: "free", plan: "FREE" }))).toBe(false);
    expect(showsWeek(share({ ownKey: true }), person())).toBe(false);
  });

  it("is the pot where a seat draws on one", () => {
    const pot = { usedPercent: 70, minePercent: 20 } as UsagePerson["pot"];
    expect(usedPercent(share(), person({ who: "seat", plan: "TEAM", pot }))).toBe(70);
    expect(usedPercent(share(), null)).toBe(40);
  });

  it("counts the running day and names the scarcest count first", () => {
    const now = new Date("2027-01-01T12:00:00Z");
    expect(daysLeft("2027-01-15T12:00:00Z", now)).toBe(14);
    expect(daysLeft("2027-01-01T13:00:00Z", now)).toBe(1);
    const counts = countsLeft([
      { kind: "question", used: 1, limit: 15, resetsAt: "" },
      { kind: "reply_draft", used: 12, limit: 10, resetsAt: "" },
    ]);
    expect(counts.map(({ kind, left }) => [kind, left])).toEqual([
      ["reply_draft", 0],
      ["question", 14],
    ]);
  });

  it("is nothing for an answer the page cannot read", () => {
    expect(parseUsagePerson(null)).toBeNull();
    expect(parseUsagePerson({ who: "owner", plan: "PRO" })).toBeNull();
    expect(parseUsagePerson({ who: "paid", plan: "PRO" })).toEqual(person());
  });
});

describe("the ways on", () => {
  it("offer nothing while the AI works", () => {
    expect(waysOn(share(), person(), false)).toEqual([]);
  });

  it.each([
    ["Free", person({ who: "free", plan: "FREE" }), null, ["pro", "ownKey"]],
    ["Pro", person({ maxOnSale: true }), null, ["max", "ownKey"]],
    ["Pro while Max is not sold", person(), null, ["ownKey"]],
    ["Pro where extra usage is sold", person(), forSale, ["extra", "ownKey"]],
    ["Max", person({ plan: "MAX" }), null, ["ownKey"]],
  ] as const)("for %s", (_who, who, extra, ways) => {
    for (const state of ["smaller_only", "used_up"] as const) {
      expect(waysOn(share({ state, extra }), who, false)).toEqual(ways);
      // The phone app names no purchase on the web.
      expect(waysOn(share({ state, extra }), who, true)).toEqual(["ownKey"]);
    }
  });

  it("lead to the person's own limit when that one was reached", () => {
    expect(waysOn(share({ state: "own_limit" }), person(), false)).toEqual(["ownLimit"]);
  });

  it("are named from 80 percent on, and only where they exist", () => {
    const smaller = person({ smaller: "Claude Haiku 5.5" });
    expect(nearlyUsedWays(share({ percent: 79, extra: forSale }), smaller, false)).toEqual([]);
    expect(nearlyUsedWays(share({ percent: 80, extra: forSale }), smaller, false)).toEqual([
      "smaller",
      "extra",
    ]);
    expect(nearlyUsedWays(share({ percent: 90 }), person(), false)).toEqual([]);
  });

  it("know that only the strong models are used up", () => {
    expect(parseAiShare({ ...share({ state: "smaller_only" }) })?.state).toBe("smaller_only");
  });
});
