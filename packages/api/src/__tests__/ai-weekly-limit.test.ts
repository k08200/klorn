/**
 * The AI limit counted per week (AI_WEEKLY_LIMIT_ENABLED): Monday 00:00 UTC to
 * Monday 00:00 UTC, the account's own limit before the plan's, the daily figure
 * as the brake under it, and the one bar Settings shows.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  llmCostLedger: { findUnique: vi.fn(), findMany: vi.fn(), upsert: vi.fn() },
}));
const trip = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => ({ prisma: db, db }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../billing/cost-trip-alert.js", () => ({ notifyCostCapTrip: trip }));

import { parseAiShare } from "../../../web/src/lib/ai-share";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { showsWeek } from "../../../web/src/lib/usage-person";
import { nextWeekStart, weekStart } from "../billing/ai-week.js";

/** A Thursday. */
const NOW = new Date("2026-12-31T15:00:00.000Z");
const MONDAY = "2026-12-28";
const TODAY = "2026-12-31";

let ledger: Record<string, number> = {};
let account: Record<string, unknown> = {};

async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  vi.stubEnv("AI_WEEKLY_LIMIT_ENABLED", "true");
  vi.stubEnv("PAYWALL_ENABLED", "true");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  const guard = await import("../billing/cost-guard.js");
  const { readAiShare } = await import("../billing/ai-share.js");
  return { ...guard, readAiShare };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.clearAllMocks();
  ledger = {};
  account = { plan: "PRO", role: "USER", aiWeeklyLimitCents: null };
  db.user.findUnique.mockImplementation(async () => account);
  db.llmCostLedger.findUnique.mockImplementation(
    async (q: { where: { userId_dayKey: { dayKey: string } } }) => {
      const cents = ledger[q.where.userId_dayKey.dayKey];
      return cents === undefined ? null : { cents };
    },
  );
  db.llmCostLedger.findMany.mockImplementation(async (q: { where: { dayKey: { gte: string } } }) =>
    Object.entries(ledger)
      .filter(([dayKey]) => dayKey >= q.where.dayKey.gte)
      .map(([dayKey, cents]) => ({ dayKey, cents })),
  );
  db.llmCostLedger.upsert.mockImplementation(
    async (q: { create: { dayKey: string; cents: number } }) => {
      ledger[q.create.dayKey] = (ledger[q.create.dayKey] ?? 0) + q.create.cents;
      return { cents: ledger[q.create.dayKey] };
    },
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the week", () => {
  it.each([
    ["2026-12-31T15:00:00.000Z", "2026-12-28", "2027-01-04"],
    ["2026-12-28T00:00:00.000Z", "2026-12-28", "2027-01-04"],
    ["2027-01-03T23:59:59.999Z", "2026-12-28", "2027-01-04"],
  ])("%s runs from Monday %s to Monday %s", (now, from, to) => {
    expect(weekStart(new Date(now)).toISOString().slice(0, 10)).toBe(from);
    expect(nextWeekStart(new Date(now)).toISOString()).toBe(`${to}T00:00:00.000Z`);
  });
});

describe("checkCostGate", () => {
  it("is the daily gate, and reads no week, while the flag is off", async () => {
    ledger = { [MONDAY]: 700, [TODAY]: 10 };
    const { checkCostGate } = await load({ AI_WEEKLY_LIMIT_ENABLED: "" });
    expect(await checkCostGate("u1")).toEqual({
      allowed: true,
      remainingCents: 90,
      usedCents: 10,
      capCents: 100,
      freeCapApplied: false,
    });
    expect(db.llmCostLedger.findMany).not.toHaveBeenCalled();
  });

  it("stops at seven days of the plan's amount and counts from Monday only", async () => {
    ledger = { "2026-12-27": 500, [MONDAY]: 400, "2026-12-29": 299 };
    const { checkCostGate } = await load();
    expect(await checkCostGate("u1")).toMatchObject({ allowed: true, remainingCents: 1 });
    ledger["2026-12-30"] = 1;
    expect(await checkCostGate("u1")).toMatchObject({
      allowed: false,
      period: "week",
      usedCents: 700,
      capCents: 700,
    });
    expect(trip).toHaveBeenCalledWith(expect.objectContaining({ period: "week" }));
  });

  it("gives a Free account seven days of the free amount", async () => {
    account.plan = "FREE";
    ledger = { [MONDAY]: 70 };
    const { checkCostGate } = await load();
    expect(await checkCostGate("u1")).toMatchObject({
      allowed: false,
      capCents: 70,
      freeCapApplied: true,
    });
  });

  it("keeps the daily figure as the brake, or as many of them as set", async () => {
    ledger = { [TODAY]: 100 };
    const strict = await load({ WEEKLY_LIMIT_DAY_FACTOR: "1" });
    expect(await strict.checkCostGate("u1")).toMatchObject({ allowed: false, period: "day" });
    const looser = await load({ WEEKLY_LIMIT_DAY_FACTOR: "" });
    expect(await looser.checkCostGate("u1")).toMatchObject({ allowed: true, remainingCents: 200 });
  });

  it("reads the account's own limit before the plan's, lower or higher, with no alert", async () => {
    account.aiWeeklyLimitCents = 50;
    ledger = { [MONDAY]: 50 };
    const { checkCostGate } = await load();
    expect(await checkCostGate("u1")).toMatchObject({ allowed: false, capCents: 50 });
    expect(trip).not.toHaveBeenCalled();
    account.aiWeeklyLimitCents = 2_100;
    ledger = { [TODAY]: 299 };
    expect(await checkCostGate("u1")).toMatchObject({ allowed: true, capCents: 900 });
  });

  it("limits an account even where the plan's gate is switched off", async () => {
    account.aiWeeklyLimitCents = 50;
    ledger = { [MONDAY]: 60 };
    const { checkCostGate } = await load({ DAILY_COST_CAP_CENTS: "0" });
    expect(await checkCostGate("u1")).toMatchObject({ allowed: false, capCents: 50 });
    account.aiWeeklyLimitCents = null;
    expect(await checkCostGate("u1")).toMatchObject({ allowed: true, capCents: 0 });
  });

  it("keeps the sorting share of the week for sorting", async () => {
    ledger = { [MONDAY]: 560 };
    const { checkCostGate } = await load({ SORTING_SHARE_PERCENT: "20" });
    expect((await checkCostGate("u1")).allowed).toBe(false);
    expect((await checkCostGate("u1", { reserved: true })).allowed).toBe(true);
    expect(trip).not.toHaveBeenCalled();
  });
});

it("a charge that crosses the week is reported to the call that made it", async () => {
  ledger = { [MONDAY]: 699 };
  const { recordCostUsage } = await load();
  expect(await recordCostUsage("u1", 1, "m")).toEqual({ totalCents: 1, overCap: false });
  expect(await recordCostUsage("u1", 1, "m")).toEqual({
    totalCents: 2,
    overCap: true,
    period: "week",
  });
});

describe("the bar", () => {
  it("is absent while the flag is off", async () => {
    const { readAiShare } = await load({ AI_WEEKLY_LIMIT_ENABLED: "" });
    expect(await readAiShare("u1", {}, NOW)).toBeNull();
  });

  it("says a share and a moment, with no money and no tokens", async () => {
    ledger = { [MONDAY]: 100, [TODAY]: 50 };
    const { readAiShare } = await load();
    expect(await readAiShare("u1", {}, NOW)).toEqual({
      percent: 21,
      resetsAt: "2027-01-04T00:00:00.000Z",
      state: "open",
      resumesAt: null,
      ownKey: false,
      ownSharePercent: null,
      ownKeyUse: null,
      extra: null,
    });
  });

  it("shows the smallest use, and 100 only at the limit", async () => {
    const { readAiShare, recordCostUsage } = await load();
    await recordCostUsage("u1", 0.2, "m");
    expect((await readAiShare("u1", {}, NOW))?.percent).toBe(1);
    ledger = { [MONDAY]: 699 };
    expect((await readAiShare("u1", {}, NOW))?.percent).toBe(99);
    ledger = { [MONDAY]: 700 };
    expect(await readAiShare("u1", {}, NOW)).toMatchObject({ percent: 100, state: "used_up" });
  });

  it("tells a full day from a full week, and a week kept for sorting", async () => {
    ledger = { [TODAY]: 300 };
    const { readAiShare } = await load({ SORTING_SHARE_PERCENT: "20" });
    expect(await readAiShare("u1", {}, NOW)).toMatchObject({
      state: "paused_today",
      resumesAt: "2027-01-01T00:00:00.000Z",
    });
    ledger = { [MONDAY]: 600 };
    expect(await readAiShare("u1", {}, NOW)).toMatchObject({
      state: "sorting_only",
      resumesAt: null,
    });
  });

  it("shows no empty bar to someone whose own key does the work", async () => {
    const { readAiShare } = await load();
    const share = parseAiShare(await readAiShare("u1", { anthropicApiKey: "k" }, NOW));
    expect(share).toMatchObject({ ownKey: true, percent: 0 });
    expect(share && showsWeek(share, null)).toBe(false);
  });

  it("is refused by the web when it is junk, and worded in every language", () => {
    for (const junk of [null, {}, { percent: 120, resetsAt: TODAY, state: "open" }]) {
      expect(parseAiShare(junk)).toBeNull();
    }
    const states = ["smaller_only", "own_limit", "paused_today", "sorting_only", "used_up"];
    const keys = states.map((state) => `usagePerson.limit.${state}`);
    for (const locale of [en, ko, zh]) {
      for (const key of [...keys, "weeklyCap.free"]) {
        expect(locale[key], key).toBeTruthy();
      }
    }
  });
});
