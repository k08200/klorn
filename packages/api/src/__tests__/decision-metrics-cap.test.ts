/**
 * getDecisionMetrics must stay memory-bounded as the DecisionLabel ledger grows.
 * The trailing window bounds the DATE range but not the row count, so at high
 * fleet volume the read is additionally capped to the most-recent-N rows. These
 * tests pin the cap + ordering so a refactor can't reintroduce an unbounded
 * fleet-wide read (the OOM-at-scale hazard).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// vi.hoisted so the spy exists before the hoisted vi.mock factory references it.
const queryRaw = vi.hoisted(() =>
  vi.fn(async (_sql: { text: string; values: unknown[] }) => [] as unknown[]),
);
vi.mock("../db.js", () => {
  const prisma = { $queryRaw: queryRaw };
  return { prisma, db: prisma };
});

import { getDecisionMetrics } from "../judge/decision-metrics.js";

const CAP = 50_000;
const alike = (n: number) => ({
  userId: "u",
  shownTier: "QUEUE",
  outcome: null,
  decidedBy: "llm",
  engagementKind: null,
  n,
});

beforeEach(() => {
  vi.clearAllMocks();
  queryRaw.mockResolvedValue([]);
});

describe("getDecisionMetrics — bounded fleet read", () => {
  it("caps rows and orders most-recent-first so memory can't scale with ledger volume", async () => {
    await getDecisionMetrics({});
    const sql = queryRaw.mock.calls[0]?.[0];
    expect(sql?.text).toMatch(/ORDER BY "judgedAt" DESC\s+LIMIT \$\d\s+\) newest\s+GROUP BY/);
    expect(sql?.values.at(-1)).toBe(CAP);
  });

  it("warns when the row cap is hit (metrics reflect only the most recent N)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    queryRaw.mockResolvedValueOnce([alike(CAP)]);
    await getDecisionMetrics({});
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`${CAP}-row cap`));
    warn.mockRestore();
  });

  it("does not warn when the result is under the cap", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    queryRaw.mockResolvedValueOnce([alike(CAP - 1)]);
    await getDecisionMetrics({});
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
