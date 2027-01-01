/** The plan screen of 31 Dec 2026 (packages/web/src/lib/plans-v2.ts) against what the server sells and gives. */

import { describe, expect, it } from "vitest";
import { leftoverOf, parseAiShare } from "../../../web/src/lib/ai-share.js";
import {
  type CardEnd,
  cardEnd,
  changeSentence,
  linesOf,
  PLAN_LINES,
  type PlanStanding,
  parseTastes,
  planCards,
  WEEKLY_TASTES,
} from "../../../web/src/lib/plans-v2.js";
import {
  EXTRA_USAGE_PRICE,
  FORMER_PRO_PRICE,
  formerProPrice,
  MAX_PRICE_WEB,
  PRO_PRICE_NATIVE,
  PRO_PRICE_WEB,
  proPrice,
} from "../../../web/src/lib/pricing.js";
import { FREE_WEEKLY_TASTES } from "../billing/plan-policy.js";
import { OLD_PRO_PRICE_CENTS, PLAN_PRICES } from "../billing/plan-prices.js";

const cents = (price: string) => Math.round(Number(price.slice(1)) * 100);

describe("the prices", () => {
  it("are the ones Paddle is held to", () => {
    expect(cents(PRO_PRICE_WEB)).toBe(PLAN_PRICES.pro.cents);
    expect(cents(MAX_PRICE_WEB)).toBe(PLAN_PRICES.max.cents);
    expect(cents(FORMER_PRO_PRICE)).toBe(OLD_PRO_PRICE_CENTS);
    expect(proPrice(false)).toBe(PRO_PRICE_WEB);
    expect(proPrice(true)).toBe(PRO_PRICE_NATIVE);
  });

  it("show the former one until the last second of 31 March 2027, UTC", () => {
    expect(formerProPrice(new Date("2027-03-31T23:59:59Z"))).toBe("$29.99");
    expect(formerProPrice(new Date("2027-04-01T00:00:00Z"))).toBeNull();
  });
});

describe("the cards", () => {
  it("count the weekly tastes as the server does", () => {
    expect(WEEKLY_TASTES).toEqual({
      drafts: String(FREE_WEEKLY_TASTES.reply_draft),
      questions: String(FREE_WEEKLY_TASTES.question),
      fromMail: String(FREE_WEEKLY_TASTES.from_mail),
      summaries: String(FREE_WEEKLY_TASTES.summary),
    });
    expect(FREE_WEEKLY_TASTES.bulk).toBe(1);
  });

  it("name nothing that is switched off", () => {
    expect(linesOf("PRO", [])).not.toContain("plans.pro.tidies");
    expect(linesOf("PRO", ["auto_tidy"])).toContain("plans.pro.tidies");
    expect(linesOf("FREE", ["coupons"])).toHaveLength(PLAN_LINES.FREE.length);
  });

  const at = (over: Partial<PlanStanding>): PlanStanding => ({
    own: "FREE",
    onTrial: false,
    action: "startTrial",
    canChangePlan: false,
    proOnSale: true,
    maxOnSale: true,
    native: false,
    ...over,
  });
  it("name Max only to those who can buy it or have it", () => {
    expect(planCards(at({}))).toEqual(["FREE", "PRO", "MAX"]);
    expect(planCards(at({ maxOnSale: false }))).toEqual(["FREE", "PRO"]);
    expect(planCards(at({ native: true }))).toEqual(["FREE", "PRO"]);
    expect(planCards(at({ own: "MAX", maxOnSale: false, native: true }))).toContain("MAX");
  });

  const paying: Partial<PlanStanding> = { action: "manage", canChangePlan: true };
  it.each<[string, Partial<PlanStanding>, CardEnd, CardEnd, CardEnd]>([
    ["Free", {}, "current", "buy", "buy"],
    ["in the trial", { onTrial: true }, "included", "buy", "buy"],
    ["Free, Max without a price", { maxOnSale: false }, "current", "buy", "soon"],
    ["a failed payment", { action: "updatePayment" }, "current", "portal", "portal"],
    ["Pro", { own: "PRO", ...paying }, "included", "current", "change"],
    ["Max", { own: "MAX", ...paying }, "included", "change", "current"],
    ["Pro as a gift", { own: "PRO", action: "manage" }, "included", "current", "none"],
    ["a company", { own: "ENTERPRISE", ...paying }, "included", "none", "none"],
    ["the phone app", { native: true }, "current", "none", "none"],
  ])("%s", (_who, over, free, pro, max) => {
    expect(cardEnd("FREE", at(over))).toBe(free);
    expect(cardEnd("PRO", at(over))).toBe(pro);
    expect(cardEnd("MAX", at(over))).toBe(max);
  });
});

describe("before a change of plan", () => {
  const preview = { dueNow: 2904, thenMonthly: 4999, currency: "USD" };
  it("says what is paid now and then", () => {
    expect(changeSentence(preview, "en")).toEqual({
      key: "plans.change.charge",
      vars: { now: "$29.04", monthly: "$49.99" },
    });
    expect(changeSentence({ ...preview, dueNow: -500 }, "en")).toMatchObject({
      key: "plans.change.credit",
      vars: { now: "$5.00" },
    });
    expect(changeSentence({ ...preview, dueNow: 0 }, "en").key).toBe("plans.change.nothing");
  });

  it("counts a currency without cents right, and never guesses a missing figure", () => {
    const won = changeSentence({ dueNow: 29000, thenMonthly: 65000, currency: "KRW" }, "ko");
    expect(won.vars.now).toContain("29,000");
    expect(changeSentence({ ...preview, dueNow: null }, "en").key).toBe("plans.change.unknown");
  });
});

describe("extra usage", () => {
  const share = { percent: 100, resetsAt: "2027-01-04T00:00:00Z", state: "open" };
  it("costs what Paddle is held to", () => {
    expect(cents(EXTRA_USAGE_PRICE)).toBe(PLAN_PRICES.extra.cents);
  });
  it("is read as a share of a week, more than one too", () => {
    const extra = { leftPercent: 250, packPercent: 250, onSale: true };
    expect(parseAiShare({ ...share, extra })?.extra).toEqual(extra);
    expect(leftoverOf(extra)).toEqual(["extraUsage.left", { percent: "250" }]);
    expect(leftoverOf({ ...extra, leftPercent: 0 })[0]).toBe("extraUsage.none");
  });
  it("is absent for an older API or junk", () => {
    expect(parseAiShare(share)?.extra).toBeNull();
    expect(parseAiShare({ ...share, extra: { leftPercent: -1 } })?.extra).toBeNull();
  });
});

it("reads only tastes it understands", () => {
  const good = { kind: "bulk", used: 1, limit: 1 };
  expect(parseTastes([good, null, { kind: "bulk" }, 3])).toEqual([good]);
  expect(parseTastes(null)).toEqual([]);
});
