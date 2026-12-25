import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof that the spending is added in one statement, keeps the
// daily counts in the same row, and is read back by a new process. Skipped
// unless KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { prisma } from "../db.js";
import { countPlaygroundTry, flushPlaygroundCounts } from "../routes/playground-daily-count.js";
import {
  _resetDemoBudget,
  flushDemoBudget,
  loadDemoBudget,
  returnDemoBudget,
  takeDemoBudget,
} from "../routes/playground-demo-budget.js";

const describePg = url ? describe : describe.skip;
// A day no other test and no real row uses.
const DAY = new Date("2001-02-03T12:00:00Z");
const ID = "playground_day:2001-02-03";
const clean = () => prisma.analyticsEvent.deleteMany({ where: { id: ID } });

describePg("the free playground's spending in Postgres", () => {
  beforeAll(clean);
  afterAll(async () => {
    await clean();
    await prisma.$disconnect();
  });

  it("adds, gives back, keeps the counts, and survives a restart", async () => {
    _resetDemoBudget();
    await loadDemoBudget(DAY);
    const day = takeDemoBudget(40, 50, DAY);
    countPlaygroundTry("free", "sorted", DAY);
    await Promise.all([flushDemoBudget(DAY), flushPlaygroundCounts()]);
    returnDemoBudget(String(day), 15.5);
    await flushDemoBudget(DAY);
    const row = await prisma.analyticsEvent.findUniqueOrThrow({ where: { id: ID } });
    expect(row.meta).toEqual({ free_sorted: 1, free_spentMicroCents: 24_500_000 });

    _resetDemoBudget();
    await loadDemoBudget(DAY);
    expect(takeDemoBudget(26, 50, DAY)).toBeNull();
    expect(takeDemoBudget(25, 50, DAY)).toBe("2001-02-03");
    _resetDemoBudget();
  });

  it("holds more than an int4 of micro-cents", async () => {
    _resetDemoBudget();
    await loadDemoBudget(DAY);
    takeDemoBudget(9_000, 10_000, DAY);
    await flushDemoBudget(DAY);
    _resetDemoBudget();
    await loadDemoBudget(DAY);
    expect(takeDemoBudget(1_000, 10_000, DAY)).toBeNull();
    _resetDemoBudget();
  });
});
