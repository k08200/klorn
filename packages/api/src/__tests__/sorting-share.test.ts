/** The part of an AI limit chat cannot use up, as a share of the account's limit. */

import { afterEach, describe, expect, it, vi } from "vitest";

async function load(env: Record<string, string>) {
  vi.resetModules();
  vi.stubEnv("SORTING_SHARE_PERCENT", "");
  vi.stubEnv("JUDGE_BUDGET_RESERVE_CENTS", "");
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  return import("../billing/sorting-share.js");
}

afterEach(() => vi.unstubAllEnvs());

describe("sortingShareCents", () => {
  it("keeps nothing by default", async () => {
    const { sortingShareCents, sortingShareOn } = await load({});
    expect(sortingShareOn()).toBe(false);
    expect(sortingShareCents(100)).toBe(0);
  });

  it("is the same share of every limit, and never rounds to nothing", async () => {
    const { sortingShareCents } = await load({ SORTING_SHARE_PERCENT: "20" });
    expect([700, 100, 10, 3].map((cap) => sortingShareCents(cap))).toEqual([140, 20, 2, 1]);
    expect(sortingShareCents(0)).toBe(0);
    expect(sortingShareCents(1)).toBe(0);
  });

  it("never keeps more than half", async () => {
    const { sortingShareCents } = await load({ SORTING_SHARE_PERCENT: "90" });
    expect(sortingShareCents(100)).toBe(50);
  });

  it("takes the place of the fixed amount, which otherwise stays as it was", async () => {
    const both = await load({ SORTING_SHARE_PERCENT: "20", JUDGE_BUDGET_RESERVE_CENTS: "25" });
    expect(both.sortingShareCents(100)).toBe(20);
    const fixed = await load({ JUDGE_BUDGET_RESERVE_CENTS: "25" });
    expect(fixed.sortingShareCents(100)).toBe(25);
    expect(fixed.sortingShareCents(10)).toBe(5);
    expect(fixed.sortingShareCents(700, 7)).toBe(175);
  });
});

it("chat stops at the share and sorting goes on to the full limit", async () => {
  vi.resetModules();
  vi.stubEnv("SORTING_SHARE_PERCENT", "20");
  vi.stubEnv("DAILY_COST_CAP_CENTS", "100");
  vi.doMock("../db.js", () => ({
    prisma: { llmCostLedger: { findUnique: async () => ({ cents: 80 }) } },
  }));
  const { checkCostGate } = await import("../billing/cost-guard.js");
  expect(await checkCostGate("u1")).toMatchObject({ allowed: false, capCents: 80 });
  expect(await checkCostGate("u1", { reserved: true })).toMatchObject({
    allowed: true,
    remainingCents: 20,
  });
});
