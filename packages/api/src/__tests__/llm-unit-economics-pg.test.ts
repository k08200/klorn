import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of the LLM unit-economics SQL: the API's aggregate
// queries (llm-unit-economics-query.ts) and the read-only file the founder
// runs by hand (scripts/sql/llm-unit-economics.sql). Skipped unless
// KLORN_TEST_PG_URL points at a database with every migration applied.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { loadUnitEconomicsReport } from "../billing/llm-unit-economics-query.js";
import { prisma } from "../db.js";

const describePg = url ? describe : describe.skip;
const here = dirname(fileURLToPath(import.meta.url));
const SQL_FILE = join(here, "..", "..", "scripts", "sql", "llm-unit-economics.sql");

// A window in 2001: no other test writes usage rows there, so the totals
// below are this file's rows alone. The report covers 2001-01-01..07.
const NOW = new Date("2001-01-08T09:00:00.000Z");
const day = (d: number, hour = 12) => new Date(Date.UTC(2001, 0, d, hour));
const createdUsers: string[] = [];
const tag = randomUUID().slice(0, 8);
const F_JUDGE = `test-${tag}/judge`;
const F_CHAT = `test-${tag}/chat`;

async function user(
  plan: "FREE" | "PRO",
  extra: { role?: "ADMIN"; subscriptionStatus?: string } = {},
): Promise<string> {
  const u = await prisma.user.create({
    data: { email: `unit-econ-${randomUUID()}@test.local`, name: "t", plan, ...extra },
  });
  createdUsers.push(u.id);
  return u.id;
}

/** One usage row; cost in dollars. */
async function call(
  userId: string | null,
  feature: string | null,
  usd: number,
  createdAt: Date,
  extra: { billingPlan?: string; ownedByUser?: boolean; usageMissing?: boolean } = {},
) {
  await prisma.llmUsageLog.create({
    data: {
      userId,
      provider: "gemini",
      model: "gemini-2.5-flash",
      feature,
      costMicroCents: Math.round(usd * 1_000_000),
      createdAt,
      ...extra,
    },
  });
}

describePg("LLM unit economics against Postgres", () => {
  beforeAll(async () => {
    const free1 = await user("FREE");
    const free2 = await user("FREE");
    const pro = await user("PRO", { subscriptionStatus: "active" });
    const trial = await user("PRO", { subscriptionStatus: "trialing" });
    const admin = await user("FREE", { role: "ADMIN" });
    const upgraded = await user("PRO", { subscriptionStatus: "active" });

    // FREE: free1 two days, free2 one day.
    await call(free1, F_JUDGE, 0.01, day(1));
    await call(free1, F_JUDGE, 0.01, day(1, 13)); // same user-day: $0.02
    await call(free1, F_JUDGE, 0.04, day(2));
    await call(free2, F_JUDGE, 0.03, day(2));
    await call(free2, F_CHAT, 0.05, day(2)); // free2 on day 2: $0.08 in all
    // PRO: one paying user, three days of chat at $0.50.
    for (const d of [3, 4, 5]) await call(pro, F_CHAT, 0.5, day(d));
    await call(trial, F_CHAT, 0.2, day(3)); // PRO_TRIAL, not PRO
    await call(admin, F_CHAT, 9, day(3)); // ADMIN, not FREE
    // Pro today, but the snapshot says this call was made on Free.
    await call(upgraded, F_JUDGE, 0.06, day(4), { billingPlan: "FREE" });
    // Left out of every per-user figure:
    await call(pro, F_CHAT, 7, day(4), { ownedByUser: true }); // user's own key
    await call(pro, F_CHAT, 0, day(4), { usageMissing: true }); // cost unknown
    await call(null, F_JUDGE, 0.2, day(5)); // system call
    await call(free1, F_JUDGE, 5, day(8)); // after the window
    await call(free1, F_JUDGE, 5, new Date(Date.UTC(2000, 11, 31, 23, 59))); // before it
  });

  afterAll(async () => {
    await prisma.llmUsageLog.deleteMany({ where: { feature: { startsWith: `test-${tag}/` } } });
    await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
    await prisma.$disconnect();
  });

  it("splits cost per user-day by the plan at call time", async () => {
    const report = await loadUnitEconomicsReport(7, NOW);
    expect(report.window).toEqual({
      days: 7,
      since: "2001-01-01T00:00:00.000Z",
      until: "2001-01-08T00:00:00.000Z",
    });
    // FREE user-days: free1 d1 $0.02, free1 d2 $0.04, free2 d2 $0.08, upgraded d4 $0.06.
    expect(report.plans.FREE).toMatchObject({
      userDays: 4,
      users: 3,
      calls: 6,
      meanUsd: 0.05,
      p50Usd: 0.04,
      p90Usd: 0.08,
      maxUsd: 0.08,
    });
    expect(report.plans.PRO).toMatchObject({ userDays: 3, users: 1, meanUsd: 0.5, maxUsd: 0.5 });
    expect(report.plans.PRO_TRIAL).toMatchObject({ userDays: 1, meanUsd: 0.2 });
    expect(report.plans.ADMIN).toMatchObject({ userDays: 1, meanUsd: 9 });
  });

  it("costs each feature per plan user-day and per call", async () => {
    const report = await loadUnitEconomicsReport(7, NOW);
    const judge = report.features.find((f) => f.feature === F_JUDGE);
    const chat = report.features.find((f) => f.feature === F_CHAT);
    // Judge on FREE: user-days $0.02, $0.04, $0.03, $0.06 → mean $0.0375.
    expect(judge?.byPlan.FREE).toMatchObject({ userDays: 4, users: 3, meanUsd: 0.0375 });
    expect(judge?.byPlan.FREE.shareOfActiveUserDayUsd).toBe(0.0375); // $0.15 / 4 FREE user-days
    // Chat on FREE: one user-day of $0.05, a share of all 4 FREE user-days.
    expect(chat?.byPlan.FREE).toMatchObject({ userDays: 1, meanUsd: 0.05 });
    expect(chat?.byPlan.FREE.shareOfActiveUserDayUsd).toBe(0.0125);
    // Unit cost counts every priced call in the window, the system call too.
    expect(judge?.calls).toBe(6);
    expect(judge?.usdPerCall).toBe(0.0583); // $0.35 / 6
    // Klorn paid for chat: everything but the user's own key.
    expect(chat?.klornUsd).toBe(10.75);
    expect(chat?.calls).toBe(8);
  });

  it("works out the Pro margin from paying Pro users only", async () => {
    const report = await loadUnitEconomicsReport(7, NOW);
    expect(report.proMargin).toMatchObject({
      netMonthlyUsd: 27.99,
      everyDay: { meanUsd: 12.99, p90Usd: 12.99, maxUsd: 12.99 }, // $0.50 × 30 = $15
      coversP90: true,
    });
    // Observed: $1.50 in 7 days → $6.43 a month.
    expect(report.proMargin?.observed?.meanUsd).toBeCloseTo(27.99 - 1.5 * (30 / 7), 3);
  });

  it("returns aggregates only: no user id anywhere in the report", async () => {
    const json = JSON.stringify(await loadUnitEconomicsReport(7, NOW));
    for (const id of createdUsers) expect(json).not.toContain(id);
    expect(json).not.toContain("@test.local");
  });

  it("runs the hand-run SQL file read-only, as a role without BYPASSRLS, and sees the rows", async () => {
    const statements = readFileSync(SQL_FILE, "utf8")
      .replace(/--.*$/gm, "")
      .split(/;\s*/)
      .map((s) => s.trim())
      .filter((s) => s !== "" && !/^(BEGIN|ROLLBACK)\b/i.test(s));
    expect(statements.length).toBe(6); // two SET LOCAL + four reports
    // A plain read-only role, the kind an operator would run this with: row
    // security applies to it, so the file's own bypass setting must work.
    await prisma.$executeRawUnsafe(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'klorn_econ_reader') THEN
        CREATE ROLE klorn_econ_reader NOLOGIN NOBYPASSRLS;
      END IF;
    END $$`);
    await prisma.$executeRawUnsafe('GRANT SELECT ON "LlmUsageLog", "User" TO klorn_econ_reader');
    // Yesterday, so the file's own now()-relative windows include it.
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const free = await user("FREE");
    await call(free, F_JUDGE, 0.07, yesterday);
    const results = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      await tx.$executeRawUnsafe("SET LOCAL ROLE klorn_econ_reader");
      const out: unknown[][] = [];
      for (const stmt of statements) {
        if (/^SET\b/i.test(stmt)) await tx.$executeRawUnsafe(stmt);
        else out.push(await tx.$queryRawUnsafe<unknown[]>(stmt));
      }
      return out;
    });
    const [featurePlan, plan, proMargin, featureUnit] = results as Array<
      Array<Record<string, unknown>>
    >;
    const mine = featurePlan.filter((r) => r.feature === F_JUDGE && r.plan === "FREE");
    expect(mine.map((r) => Number(r.window_days)).sort((a, b) => a - b)).toEqual([7, 30]);
    expect(Number(mine[0].calls)).toBeGreaterThanOrEqual(1);
    expect(plan.some((r) => r.plan === "FREE")).toBe(true);
    expect(Array.isArray(proMargin)).toBe(true);
    expect(featureUnit.some((r) => r.feature === F_JUDGE)).toBe(true);
    for (const rows of results as Array<Array<Record<string, unknown>>>) {
      for (const row of rows) {
        expect(Object.keys(row)).not.toContain("uid");
        expect(Object.keys(row)).not.toContain("userId");
      }
    }
  });
});
