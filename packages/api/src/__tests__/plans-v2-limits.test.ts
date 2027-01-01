/**
 * The weekly AI amounts per plan with PLANS_V2_ENABLED (founder's decision,
 * 31 Dec 2026), the brake of half a week per day, and that nothing moves while
 * the flag is off.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  llmCostLedger: { findUnique: vi.fn(), findMany: vi.fn() },
}));
const pool = vi.hoisted(() => vi.fn(async (): Promise<number | null> => null));
vi.mock("../db.js", () => ({ prisma: db, db }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../billing/cost-trip-alert.js", () => ({ notifyCostCapTrip: vi.fn() }));
vi.mock("../billing/team-cost-pool.js", () => ({ teamPoolCapCents: pool }));

const NOW = new Date("2026-12-31T15:00:00.000Z");

async function gate(
  account: Record<string, unknown>,
  spent: Record<string, number> = {},
  env: Record<string, string> = {},
) {
  vi.resetModules();
  vi.stubEnv("PAYWALL_ENABLED", "true");
  vi.stubEnv("PLANS_V2_ENABLED", "true");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  db.user.findUnique.mockResolvedValue({ role: "USER", aiWeeklyLimitCents: null, ...account });
  db.llmCostLedger.findMany.mockResolvedValue(
    Object.entries(spent).map(([dayKey, cents]) => ({ dayKey, cents })),
  );
  db.llmCostLedger.findUnique.mockResolvedValue(null);
  const { checkCostGate } = await import("../billing/cost-guard.js");
  return checkCostGate("u1");
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  pool.mockResolvedValue(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("weekly AI amounts", () => {
  it.each([
    [{ plan: "FREE" }, 30, true],
    [{ plan: "PRO" }, 200, false],
    [{ plan: "MAX" }, 600, false],
    [{ plan: "TEAM" }, 200, false],
    [{ plan: "ENTERPRISE" }, 600, false],
    [{ plan: "FREE", role: "ADMIN" }, 600, false],
  ])("%o gets %i cents a week, three sevenths of it a day", async (account, week, free) => {
    const day = Math.ceil((week * 3) / 7);
    const fresh = await gate(account);
    expect(fresh).toMatchObject({
      allowed: true,
      period: "day",
      capCents: day,
      freeCapApplied: free,
    });
    expect(await gate(account, { "2026-12-31": day })).toMatchObject({
      allowed: false,
      period: "day",
    });
    const overWeek = await gate(account, { "2026-12-29": day, "2026-12-30": week - day });
    expect(overWeek).toMatchObject({ allowed: false, period: "week", capCents: week });
    expect(await gate(account, { "2026-12-29": day, "2026-12-30": week - day - 1 })).toMatchObject({
      allowed: true,
      remainingCents: 1,
    });
  });

  it("keeps an account's own limit before the plan's", async () => {
    const result = await gate({ plan: "FREE", aiWeeklyLimitCents: 5 }, { "2026-12-29": 5 });
    expect(result).toMatchObject({ allowed: false, capCents: 5, freeCapApplied: false });
  });

  it("gives a seat holder the pool when it is more, and never less than their own plan", async () => {
    pool.mockResolvedValue(400);
    const seat = await gate({ plan: "FREE" }, { "2026-12-29": 100 }, { TEAMS_ENABLED: "true" });
    expect(seat).toMatchObject({ allowed: true, freeCapApplied: false, remainingCents: 300 });
    pool.mockResolvedValue(0);
    const max = await gate({ plan: "MAX" }, { "2026-12-29": 299 }, { TEAMS_ENABLED: "true" });
    expect(max).toMatchObject({ allowed: true, remainingCents: 258 });
  });

  it("falls back to Pro's amount when the plan cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.user.findUnique.mockReset();
    vi.resetModules();
    vi.stubEnv("PAYWALL_ENABLED", "true");
    vi.stubEnv("PLANS_V2_ENABLED", "true");
    db.user.findUnique.mockRejectedValue(new Error("down"));
    db.llmCostLedger.findMany.mockResolvedValue([]);
    const { checkCostGate } = await import("../billing/cost-guard.js");
    expect(await checkCostGate("u1")).toMatchObject({ capCents: 86, freeCapApplied: false });
  });
});

describe("with the flag off", () => {
  it.each([
    [{ PLANS_V2_ENABLED: "false" }],
    [{ PLANS_V2_ENABLED: "cohort", ROLLOUT_COHORT_USER_IDS: "somebody-else" }],
  ])("the daily figures stay (%o)", async (env) => {
    expect(await gate({ plan: "FREE" }, {}, env)).toMatchObject({ capCents: 10 });
    expect(await gate({ plan: "PRO" }, {}, env)).toMatchObject({ capCents: 100 });
    // Max exists for an admin to give; it is a paid plan like any other.
    expect(await gate({ plan: "MAX" }, {}, env)).toMatchObject({ capCents: 100 });
  });

  it("means nothing without the paywall", async () => {
    const env = { PAYWALL_ENABLED: "false" };
    expect(await gate({ plan: "FREE" }, {}, env)).toMatchObject({
      capCents: 100,
      freeCapApplied: false,
    });
  });
});
