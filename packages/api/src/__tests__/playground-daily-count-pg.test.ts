import { afterAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of the daily count's upsert. Skipped unless
// KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import { countPlaygroundTry, flushPlaygroundCounts } from "../routes/playground-daily-count.js";

// A day no other test writes.
const NOW = new Date("2001-03-04T15:16:17Z");
const ID = "playground_day:2001-03-04";

(url ? describe : describe.skip)("playground daily count on Postgres", () => {
  afterAll(async () => {
    await prisma.analyticsEvent.deleteMany({ where: { id: ID } });
    await prisma.$disconnect();
  });

  it("keeps one row per day and adds to it", async () => {
    countPlaygroundTry("free", "sorted", NOW);
    countPlaygroundTry("free", "sorted", NOW);
    await flushPlaygroundCounts();
    countPlaygroundTry("free", "sorted", NOW);
    countPlaygroundTry("ownKey", "failed", NOW);
    await flushPlaygroundCounts();

    expect(await prisma.analyticsEvent.findUnique({ where: { id: ID } })).toMatchObject({
      event: "playground_day",
      userId: null,
      meta: { free_sorted: 3, ownKey_failed: 1 },
      createdAt: new Date("2001-03-04T00:00:00Z"),
    });
  });
});
