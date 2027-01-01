/**
 * The priority nudge (learning/pattern-learner.ts) on a real Postgres: items that
 * rise to the same priority are written together, and no other item is touched.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import { amplifyStaleAttentionItems } from "../learning/pattern-learner.js";

const HOUR_MS = 3_600_000;

describe.skipIf(!url)("priority nudge for stale items (Postgres)", () => {
  const userId = randomUUID();
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("raises each stale item by its own age, in one statement per new priority", async () => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.test` } });
    const item = (title: string, priority: number, hoursOld: number, over: object = {}) => ({
      userId,
      source: "EMAIL" as const,
      sourceId: randomUUID(),
      type: "DECISION" as const,
      title,
      priority,
      surfacedAt: new Date(Date.now() - hoursOld * HOUR_MS),
      ...over,
    });
    await prisma.attentionItem.createMany({
      data: [
        item("one day", 50, 25),
        item("one day too", 50, 26),
        item("three days", 50, 73),
        item("above the cap", 120, 73),
        item("at the cap", 100, 73),
        item("new", 50, 2),
        item("raised lately", 50, 73, { lastAmplifiedAt: new Date(Date.now() - HOUR_MS) }),
        item("resolved", 50, 73, { status: "RESOLVED" }),
      ],
    });
    // The nudge is for every account: keep it off what other tests made.
    const find = prisma.attentionItem.findMany.bind(prisma.attentionItem);
    const own = vi
      .spyOn(prisma.attentionItem, "findMany")
      .mockImplementation(((args: { where: object }) =>
        find({ ...args, where: { AND: [args.where, { userId }] } })) as never);
    const many = vi.spyOn(prisma.attentionItem, "updateMany");
    await amplifyStaleAttentionItems();
    const statements = many.mock.calls.length;
    many.mockRestore();
    own.mockRestore();

    const rows = await prisma.attentionItem.findMany({ where: { userId } });
    expect(Object.fromEntries(rows.map((row) => [row.title, row.priority]))).toEqual({
      "one day": 53,
      "one day too": 53,
      "three days": 55,
      "above the cap": 100,
      "at the cap": 100,
      new: 50,
      "raised lately": 50,
      resolved: 50,
    });
    const stamped = rows.filter(
      (row) => Date.now() - (row.lastAmplifiedAt?.getTime() ?? 0) < 60_000,
    );
    expect(stamped).toHaveLength(4);
    // To 53, 55 and 100.
    expect(statements).toBe(3);
  });
});
