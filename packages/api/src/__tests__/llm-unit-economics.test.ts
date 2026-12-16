import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildUnitEconomicsReport,
  type FeaturePlanRow,
  netOfPaymentFee,
  type PlanDayRow,
  type PlanWindowRow,
  priceToCents,
  type UnitEconomicsInput,
} from "../billing/llm-unit-economics.js";

// The query module imports db.js; only its SQL constants are read here.
const { FEATURE_EXPR, PLAN_EXPR, USER_CALL_FILTER, completeUtcDays } = await import(
  "../billing/llm-unit-economics-query.js"
);

const here = dirname(fileURLToPath(import.meta.url));
const SQL_FILE = join(here, "..", "..", "scripts", "sql", "llm-unit-economics.sql");

/** $ → micro-cents. */
const micro = (usd: number) => Math.round(usd * 1_000_000);

function featurePlan(
  feature: string,
  plan: string,
  userDays: number,
  costUsd: number,
  p90Usd = costUsd / userDays,
): FeaturePlanRow {
  const mean = costUsd / userDays;
  return {
    feature,
    plan,
    userDays,
    users: userDays,
    calls: userDays * 3,
    costMicroCents: micro(costUsd),
    p50MicroCents: micro(mean),
    p90MicroCents: micro(p90Usd),
    maxMicroCents: micro(p90Usd * 2),
  };
}

function planDay(plan: string, userDays: number, costUsd: number, p90Usd: number): PlanDayRow {
  return {
    plan,
    userDays,
    users: userDays,
    calls: userDays * 5,
    costMicroCents: micro(costUsd),
    p50MicroCents: micro(costUsd / userDays),
    p90MicroCents: micro(p90Usd),
    maxMicroCents: micro(p90Usd * 2),
  };
}

function planWindow(plan: string, users: number, costUsd: number, p90Usd: number): PlanWindowRow {
  return {
    plan,
    users,
    costMicroCents: micro(costUsd),
    p50MicroCents: micro(costUsd / users),
    p90MicroCents: micro(p90Usd),
    maxMicroCents: micro(p90Usd * 2),
  };
}

function input(overrides: Partial<UnitEconomicsInput> = {}): UnitEconomicsInput {
  return {
    window: { days: 7, since: "2026-12-09T00:00:00.000Z", until: "2026-12-16T00:00:00.000Z" },
    featurePlans: [
      featurePlan("mail/email-summarize", "FREE", 100, 2), // $0.02 per user-day
      featurePlan("judge", "FREE", 100, 3), // $0.03
      featurePlan("judge", "PRO", 10, 1), // $0.10 — over a 5¢ line
      featurePlan("chat/agent", "PRO", 5, 2), // $0.40
    ],
    planDays: [planDay("FREE", 100, 5, 0.08), planDay("PRO", 10, 3, 0.5)],
    planWindows: [planWindow("FREE", 40, 5, 0.3), planWindow("PRO", 4, 3, 1.5)],
    featureUnits: [
      {
        feature: "judge",
        calls: 1000,
        pricedCalls: 900,
        pricedCostMicroCents: micro(4.5),
        klornCostMicroCents: micro(4),
      },
      {
        feature: "chat/agent",
        calls: 20,
        pricedCalls: 20,
        pricedCostMicroCents: micro(2),
        klornCostMicroCents: micro(2),
      },
    ],
    alertCentsPerUserDay: 5,
    ...overrides,
  };
}

describe("price arithmetic", () => {
  it("parses the advertised price and nets Paddle's 5% + $0.50 (pricing-tiers.md: $27.99)", () => {
    expect(priceToCents("$29.99")).toBe(2999);
    expect(priceToCents("$30")).toBe(3000);
    expect(netOfPaymentFee(2999)).toBe(2799);
  });

  it("fails loudly on a price it cannot read", () => {
    expect(() => priceToCents("29.99 USD")).toThrow(/unrecognized price/);
  });
});

describe("buildUnitEconomicsReport", () => {
  it("costs each feature per user-day by plan, with its share of an active user-day", () => {
    const report = buildUnitEconomicsReport(input());
    const judge = report.features.find((f) => f.feature === "judge");
    expect(judge?.usdPerCall).toBe(0.005); // $4.50 / 900 priced calls
    expect(judge?.klornUsd).toBe(4);
    expect(judge?.byPlan.FREE).toMatchObject({ meanUsd: 0.03, shareOfActiveUserDayUsd: 0.03 });
    // $1 over 10 PRO user-days that used the judge; 10 active PRO user-days in all.
    expect(judge?.byPlan.PRO).toMatchObject({ meanUsd: 0.1, shareOfActiveUserDayUsd: 0.1 });
    // chat: $2 over 5 user-days that used it, but a share of all 10 PRO user-days.
    const chat = report.features.find((f) => f.feature === "chat/agent");
    expect(chat?.byPlan.PRO).toMatchObject({ meanUsd: 0.4, shareOfActiveUserDayUsd: 0.2 });
  });

  it("keeps a feature that only has per-plan rows (no unit row)", () => {
    const report = buildUnitEconomicsReport(input());
    const summarize = report.features.find((f) => f.feature === "mail/email-summarize");
    expect(summarize).toMatchObject({ calls: 0, usdPerCall: 0, klornUsd: 0 });
    expect(summarize?.byPlan.FREE.meanUsd).toBe(0.02);
  });

  it("orders features by what Klorn paid", () => {
    const report = buildUnitEconomicsReport(input());
    expect(report.features.map((f) => f.feature)).toEqual([
      "judge",
      "chat/agent",
      "mail/email-summarize",
    ]);
  });

  it("gives each plan its user-day spread and a month at that rate", () => {
    const { plans } = buildUnitEconomicsReport(input());
    expect(plans.FREE).toMatchObject({ meanUsd: 0.05, p90Usd: 0.08, monthEveryDayUsd: 1.5 });
    expect(plans.PRO).toMatchObject({ meanUsd: 0.3, p90Usd: 0.5, monthEveryDayUsd: 9 });
    // Observed: each PRO user's 7-day spend scaled to 30 days ($3 / 4 users × 30/7).
    expect(plans.PRO.monthObserved?.meanUsd).toBeCloseTo((3 / 4) * (30 / 7), 4);
    expect(plans.PRO.monthObserved?.p90Usd).toBeCloseTo(1.5 * (30 / 7), 4);
  });

  it("says whether the Pro price covers the p90 Pro user", () => {
    const { proMargin, pricing } = buildUnitEconomicsReport(input());
    expect(pricing).toEqual({
      proListMonthlyUsd: 29.99,
      proNetMonthlyUsd: 27.99,
      paymentFee: "5% + $0.50",
    });
    expect(proMargin).toMatchObject({
      listMonthlyUsd: 29.99,
      netMonthlyUsd: 27.99,
      breakevenUsdPerDay: 0.933,
      everyDay: { meanUsd: 18.99, p90Usd: 12.99, maxUsd: -2.01 },
      coversP90: true,
    });
  });

  it("flags features over the line, per plan, and a Pro margin that goes negative", () => {
    const covered = buildUnitEconomicsReport(input());
    expect(covered.alerts).toEqual([
      {
        kind: "feature-user-day",
        feature: "judge",
        plan: "PRO",
        meanUsdPerUserDay: 0.1,
        thresholdUsd: 0.05,
      },
      {
        kind: "feature-user-day",
        feature: "chat/agent",
        plan: "PRO",
        meanUsdPerUserDay: 0.4,
        thresholdUsd: 0.05,
      },
    ]);

    // A p90 Pro user-day of $1 is $30 a month: over the $27.99 net.
    const losing = buildUnitEconomicsReport(
      input({ planDays: [planDay("PRO", 10, 3, 1)], alertCentsPerUserDay: 0 }),
    );
    expect(losing.proMargin?.coversP90).toBe(false);
    expect(losing.alerts).toEqual([
      { kind: "pro-margin", p90MonthlyCostUsd: 30, netMonthlyUsd: 27.99 },
    ]);
  });

  it("raises no feature alert when the line is 0 or below", () => {
    const report = buildUnitEconomicsReport(input({ alertCentsPerUserDay: 0 }));
    expect(report.alertThresholdUsdPerUserDay).toBe(0);
    expect(report.features.every((f) => Object.values(f.byPlan).every((c) => !c.overAlert))).toBe(
      true,
    );
    expect(report.alerts).toEqual([]);
  });

  it("has no Pro margin without paying Pro usage; trials do not count as Pro", () => {
    const report = buildUnitEconomicsReport(
      input({
        featurePlans: [featurePlan("judge", "PRO_TRIAL", 4, 0.4)],
        planDays: [planDay("PRO_TRIAL", 4, 0.4, 0.2)],
        planWindows: [],
      }),
    );
    expect(report.proMargin).toBeNull();
    expect(report.plans.PRO_TRIAL.monthObserved).toBeNull();
    expect(report.pricing.proNetMonthlyUsd).toBe(27.99);
  });

  it("is all zeros, not NaN, on an empty window", () => {
    const report = buildUnitEconomicsReport(
      input({ featurePlans: [], planDays: [], planWindows: [], featureUnits: [] }),
    );
    expect(report).toMatchObject({ features: [], plans: {}, proMargin: null, alerts: [] });
  });

  it("never carries a user id: every key is a feature, plan or figure", () => {
    const json = JSON.stringify(buildUnitEconomicsReport(input()));
    expect(json).not.toMatch(/"(userId|uid|email)"/i);
  });
});

describe("completeUtcDays", () => {
  it("ends at today's UTC midnight and leaves today out", () => {
    const { since, until } = completeUtcDays(7, new Date("2026-12-16T15:30:00.000Z"));
    expect(until.toISOString()).toBe("2026-12-16T00:00:00.000Z");
    expect(since.toISOString()).toBe("2026-12-09T00:00:00.000Z");
  });
});

describe("scripts/sql/llm-unit-economics.sql", () => {
  const sql = readFileSync(SQL_FILE, "utf8");
  const code = sql.replace(/--.*$/gm, "");

  it("uses the same plan, feature and call filter as the API", () => {
    expect(sql).toContain(PLAN_EXPR);
    expect(sql).toContain(FEATURE_EXPR);
    expect(sql).toContain(USER_CALL_FILTER);
  });

  it("runs read-only and rolls back", () => {
    expect(code.trimStart().startsWith("BEGIN TRANSACTION READ ONLY;")).toBe(true);
    expect(code.trimEnd().endsWith("ROLLBACK;")).toBe(true);
    expect(code).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CREATE|ALTER|DROP|GRANT|COPY)\b/i,
    );
  });

  it("returns no user identifier or mail text", () => {
    // The user id is only grouped, counted or filtered on; it is never a
    // projected column of a result set, and no mail or identity column is read.
    expect(code).not.toMatch(/"(email|name|subject|body|snippet|content)"/i);
    const finalSelects = code.split(/;\s*/).map((stmt) => stmt.slice(stmt.lastIndexOf("\nSELECT")));
    for (const select of finalSelects) {
      const columns = select.slice(0, select.search(/\nFROM\b/));
      expect(columns).not.toMatch(/(?:SELECT|,)\s*(?:\w+\.)?(?:"userId"|uid)\b/);
    }
  });
});
