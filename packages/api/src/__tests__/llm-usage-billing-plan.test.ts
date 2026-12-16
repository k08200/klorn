import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The billing plan snapshot on LlmUsageLog (billing-plan.ts) and the daily
// unit-cost alert (llm-unit-cost-alert.ts), both behind
// LLM_UNIT_ECONOMICS_ENABLED.

const db = vi.hoisted(() => ({
  created: [] as Array<Record<string, unknown>>,
  users: new Map<string, { plan: string; role: string; subscriptionStatus: string | null }>(),
  userReads: 0,
  userReadFails: false,
  notifications: [] as Array<Record<string, unknown>>,
  admins: [{ id: "admin-1" }],
}));

vi.mock("../db.js", () => ({
  prisma: {
    llmUsageLog: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        db.created.push(args.data);
        return args.data;
      }),
    },
    user: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        db.userReads += 1;
        if (db.userReadFails) throw new Error("db down");
        return db.users.get(where.id) ?? null;
      }),
      findMany: vi.fn(async () => db.admins),
    },
    notification: {
      create: vi.fn(async (args: { data: Record<string, unknown> }) => {
        const dup = db.notifications.some(
          (n) => n.userId === args.data.userId && n.dedupeKey === args.data.dedupeKey,
        );
        if (dup) throw Object.assign(new Error("unique"), { code: "P2002" });
        db.notifications.push(args.data);
        return args.data;
      }),
    },
  },
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const report = vi.hoisted(() => ({ next: null as unknown, calls: [] as number[] }));
vi.mock("../billing/llm-unit-economics-query.js", () => ({
  loadUnitEconomicsReport: vi.fn(async (days: number) => {
    report.calls.push(days);
    return report.next;
  }),
}));

import { billingPlanOf, resetBillingPlanCache } from "../billing/billing-plan.js";
import { runUnitCostAlertCheck, unitCostAlertMessage } from "../billing/llm-unit-cost-alert.js";
import type { UnitEconomicsReport } from "../billing/llm-unit-economics.js";
import { recordLlmUsage } from "../billing/llm-usage.js";

const CALL = {
  provider: "gemini",
  model: "gemini-2.5-flash",
  source: "background" as const,
  estimatedCostCents: 0,
  usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 },
  feature: "judge",
};

beforeEach(() => {
  db.created.length = 0;
  db.users.clear();
  db.userReads = 0;
  db.userReadFails = false;
  db.notifications.length = 0;
  report.calls.length = 0;
  resetBillingPlanCache();
  delete process.env.LLM_UNIT_ECONOMICS_ENABLED;
});

afterEach(() => {
  delete process.env.LLM_UNIT_ECONOMICS_ENABLED;
});

describe("billingPlanOf", () => {
  it.each([
    [{ plan: "FREE", role: "USER", subscriptionStatus: null }, "FREE"],
    [{ plan: "PRO", role: "USER", subscriptionStatus: "active" }, "PRO"],
    [{ plan: "PRO", role: "USER", subscriptionStatus: "past_due" }, "PRO"],
    [{ plan: "PRO", role: "USER", subscriptionStatus: "trialing" }, "PRO_TRIAL"],
    [{ plan: "TEAM", role: "USER", subscriptionStatus: null }, "TEAM"],
    [{ plan: "ENTERPRISE", role: "USER", subscriptionStatus: null }, "ENTERPRISE"],
    [{ plan: "PRO", role: "ADMIN", subscriptionStatus: "active" }, "ADMIN"],
    [{ plan: "SOMETHING_NEW", role: "USER", subscriptionStatus: null }, "FREE"],
  ])("%o → %s", (fields, expected) => {
    expect(billingPlanOf(fields)).toBe(expected);
  });
});

describe("recordLlmUsage — billing plan snapshot", () => {
  it("writes no plan and reads no user while the flag is off", async () => {
    db.users.set("u1", { plan: "PRO", role: "USER", subscriptionStatus: "active" });
    await recordLlmUsage({ ...CALL, userId: "u1" });
    expect(db.created[0]).toMatchObject({ billingPlan: null, feature: "judge" });
    expect(db.userReads).toBe(0);
  });

  it("records the caller's plan at call time while the flag is on", async () => {
    process.env.LLM_UNIT_ECONOMICS_ENABLED = "true";
    db.users.set("u1", { plan: "PRO", role: "USER", subscriptionStatus: "trialing" });
    db.users.set("u2", { plan: "FREE", role: "USER", subscriptionStatus: null });
    await recordLlmUsage({ ...CALL, userId: "u1" });
    await recordLlmUsage({ ...CALL, userId: "u2" });
    expect(db.created.map((row) => row.billingPlan)).toEqual(["PRO_TRIAL", "FREE"]);
  });

  it("reads each user's plan once per burst (cached)", async () => {
    process.env.LLM_UNIT_ECONOMICS_ENABLED = "true";
    db.users.set("u1", { plan: "FREE", role: "USER", subscriptionStatus: null });
    for (let i = 0; i < 5; i++) await recordLlmUsage({ ...CALL, userId: "u1" });
    expect(db.created).toHaveLength(5);
    expect(db.userReads).toBe(1);
  });

  it("system calls carry no plan and read nothing", async () => {
    process.env.LLM_UNIT_ECONOMICS_ENABLED = "true";
    await recordLlmUsage({ ...CALL, userId: null });
    expect(db.created[0]).toMatchObject({ userId: null, billingPlan: null });
    expect(db.userReads).toBe(0);
  });

  it("still records the usage row when the plan lookup fails", async () => {
    process.env.LLM_UNIT_ECONOMICS_ENABLED = "true";
    db.userReadFails = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
    await recordLlmUsage({ ...CALL, userId: "u1" });
    expect(db.created).toHaveLength(1);
    expect(db.created[0]).toMatchObject({ billingPlan: null, feature: "judge" });
    errors.mockRestore();
    warns.mockRestore();
  });
});

function reportWith(alerts: UnitEconomicsReport["alerts"]): UnitEconomicsReport {
  return {
    window: { days: 1, since: "2026-12-15T00:00:00.000Z", until: "2026-12-16T00:00:00.000Z" },
    alertThresholdUsdPerUserDay: 0.05,
    features: [],
    plans: {},
    proMargin: null,
    pricing: { proListMonthlyUsd: 29.99, proNetMonthlyUsd: 27.99, paymentFee: "5% + $0.50" },
    alerts,
  };
}

const OVER = {
  kind: "feature-user-day" as const,
  feature: "chat/agent",
  plan: "FREE",
  meanUsdPerUserDay: 0.0712,
  thresholdUsd: 0.05,
};

describe("unitCostAlertMessage", () => {
  it("is null when nothing crossed the line", () => {
    expect(unitCostAlertMessage(reportWith([]))).toBeNull();
  });

  it("names the day, feature, plan and figures, and caps the list", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...OVER, feature: `f${i}` }));
    const message = unitCostAlertMessage(
      reportWith([...many, { kind: "pro-margin", p90MonthlyCostUsd: 31.5, netMonthlyUsd: 27.99 }]),
    );
    expect(message).toContain("2026-12-15 (UTC)");
    expect(message).toContain("f0 (FREE): $0.0712 per user-day, line $0.0500.");
    expect(message).not.toContain("f5 (FREE)");
    expect(message).toContain("…and 3 more");
  });
});

describe("runUnitCostAlertCheck", () => {
  it("does nothing while the flag is off", async () => {
    expect(await runUnitCostAlertCheck()).toBe("off");
    expect(report.calls).toEqual([]);
  });

  it("reads yesterday and stays quiet under the line", async () => {
    process.env.LLM_UNIT_ECONOMICS_ENABLED = "true";
    report.next = reportWith([]);
    expect(await runUnitCostAlertCheck()).toBe("quiet");
    expect(report.calls).toEqual([1]);
    expect(db.notifications).toEqual([]);
  });

  it("notifies every admin once per day", async () => {
    process.env.LLM_UNIT_ECONOMICS_ENABLED = "true";
    report.next = reportWith([OVER]);
    const warns = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await runUnitCostAlertCheck()).toBe("alerted");
    expect(await runUnitCostAlertCheck()).toBe("already-sent");
    warns.mockRestore();
    expect(db.notifications).toHaveLength(1);
    expect(db.notifications[0]).toMatchObject({
      userId: "admin-1",
      type: "ops",
      dedupeKey: "llm-unit-cost:2026-12-15",
      title: "AI cost per user-day over the line",
    });
  });
});
