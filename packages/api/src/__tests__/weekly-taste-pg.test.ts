import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The weekly tastes of Free on a real database: two requests at the same moment
// never both have the last one. Skipped unless KLORN_TEST_PG_URL is set.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

import { giveTasteBack, takeTaste, tastesThisWeek } from "../billing/weekly-taste.js";
import { prisma } from "../db.js";
import { purgeUserData } from "../purge-user-data.js";

const describePg = url ? describe : describe.skip;
const userId = randomUUID();
const MONDAY = new Date("2027-01-04T00:00:00Z");
const SUNDAY = new Date("2027-01-03T23:59:59Z");
const used = async (now: Date) =>
  (await tastesThisWeek(userId, now)).find((taste) => taste.kind === "question");

describePg("weekly tastes", () => {
  beforeAll(async () => {
    await prisma.user.create({ data: { id: userId, email: `${userId}@example.com` } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("gives exactly as many as there are, however many ask at once", async () => {
    const asks = await Promise.all(
      Array.from({ length: 40 }, () => takeTaste(userId, "question", SUNDAY)),
    );
    expect(asks.filter(Boolean)).toHaveLength(15);
    expect(await used(SUNDAY)).toEqual({ kind: "question", used: 15, limit: 15 });
  });

  it("gives one back, once", async () => {
    await giveTasteBack(userId, "question", SUNDAY);
    expect(await takeTaste(userId, "question", SUNDAY)).toBe(true);
    expect(await takeTaste(userId, "question", SUNDAY)).toBe(false);
  });

  it("starts afresh on Monday 00:00 UTC and drops the week before", async () => {
    expect(await used(MONDAY)).toMatchObject({ used: 0 });
    expect(await takeTaste(userId, "question", MONDAY)).toBe(true);
    expect(await prisma.weeklyTaste.count({ where: { userId } })).toBe(1);
  });

  it("stays through a data wipe while the week runs, and goes with the account", async () => {
    await prisma.weeklyTaste.deleteMany({ where: { userId } });
    await takeTaste(userId, "bulk");
    await prisma.weeklyTaste.create({
      data: { userId, week: "2020-01-06", kind: "bulk", used: 1 },
    });
    await prisma.$transaction((tx) => purgeUserData(tx as unknown as typeof prisma, userId));
    expect(await prisma.weeklyTaste.count({ where: { userId } })).toBe(1);
    await prisma.user.delete({ where: { id: userId } });
    expect(await prisma.weeklyTaste.count({ where: { userId } })).toBe(0);
  });
});
