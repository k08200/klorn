import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of an account's own AI limit: the change and its audit row
// land together, and the database refuses what the gate would read as "no
// limit". Skipped unless KLORN_TEST_PG_URL points at a migrated database.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.AI_WEEKLY_LIMIT_ENABLED = "true";
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { setAccountAiLimit } from "../billing/account-ai-limit.js";
import { utcDayKey, weekStart } from "../billing/ai-week.js";
import { checkCostGate } from "../billing/cost-guard.js";
import { prisma } from "../db.js";

const ID = "u-ai-limit-pg";
const actor = { userId: "admin-1", kind: "KLORN_ADMIN" as const };

(url ? describe : describe.skip)("an account's own AI limit on Postgres", () => {
  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { id: ID } });
    await prisma.user.create({ data: { id: ID, email: "ai-limit-pg@example.com" } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: ID } });
    await prisma.$disconnect();
  });

  it("records who set it, from what to what, and nothing for no change", async () => {
    expect(await setAccountAiLimit({ userId: ID, limitCents: 50, actor })).toBe(true);
    expect(await setAccountAiLimit({ userId: ID, limitCents: 50, actor })).toBe(true);
    expect(await setAccountAiLimit({ userId: ID, limitCents: null, actor })).toBe(true);
    const rows = await prisma.aiLimitAudit.findMany({
      where: { userId: ID },
      orderBy: { createdAt: "asc" },
      select: { actorUserId: true, actorKind: true, fromCents: true, toCents: true },
    });
    const by = { actorUserId: "admin-1", actorKind: "KLORN_ADMIN" };
    expect(rows).toEqual([
      { ...by, fromCents: null, toCents: 50 },
      { ...by, fromCents: 50, toCents: null },
    ]);
  });

  it("answers false for an account that is not there", async () => {
    expect(await setAccountAiLimit({ userId: "nobody", limitCents: 5, actor })).toBe(false);
  });

  it.each([0, -1, 100_001])("refuses %i in the code and in the database", async (cents) => {
    await expect(setAccountAiLimit({ userId: ID, limitCents: cents, actor })).rejects.toThrow(
      RangeError,
    );
    await expect(
      prisma.user.update({ where: { id: ID }, data: { aiWeeklyLimitCents: cents } }),
    ).rejects.toThrow();
  });

  it("holds the account at it over the days of the week", async () => {
    await setAccountAiLimit({ userId: ID, limitCents: 50, actor });
    const monday = weekStart(new Date());
    const sunday = new Date(monday.getTime() - 1);
    await prisma.llmCostLedger.createMany({
      data: [
        { userId: ID, dayKey: utcDayKey(sunday), cents: 90 },
        { userId: ID, dayKey: utcDayKey(monday), cents: 49 },
      ],
    });
    expect((await checkCostGate(ID)).allowed).toBe(true);
    await prisma.llmCostLedger.updateMany({ where: { userId: ID }, data: { cents: 50 } });
    expect(await checkCostGate(ID)).toMatchObject({ allowed: false, usedCents: 50 });
  });
});
