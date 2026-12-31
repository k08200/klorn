/** Pro to Max and back on Paddle (billing/change-plan.ts). Paddle is never reached. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", () => ({ prisma: {}, db: {} }));

const calls: Array<{ method: string; path: string; body: unknown }> = [];
let live: Record<string, unknown> = {};
let answer: unknown = {};

async function load(env: Record<string, string> = {}) {
  vi.resetModules();
  const all = {
    PAYWALL_ENABLED: "true",
    PLANS_V2_ENABLED: "true",
    PADDLE_API_KEY: "key",
    PADDLE_ENV: "sandbox",
    PADDLE_PRO_PRICE_ID: "pri_pro",
    PADDLE_PRO_PRICE_IDS_OLD: "pri_old",
    PADDLE_MAX_PRICE_ID: "pri_max",
    ...env,
  };
  for (const [name, value] of Object.entries(all)) vi.stubEnv(name, value);
  return import("../billing/change-plan.js");
}

const user = { id: "u1", paddleSubscriptionId: "sub_1" as string | null };
const subscription = (priceId: string, over: Record<string, unknown> = {}) => ({
  status: "active",
  scheduled_change: null,
  items: [{ price: { id: priceId }, quantity: 1 }],
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({
      method: init.method ?? "GET",
      path: new URL(url).pathname,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    return Response.json(init.method === "GET" ? { data: live } : answer);
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("planChange", () => {
  it.each([
    ["pri_pro", "MAX", "pri_max"],
    ["pri_old", "MAX", "pri_max"],
    ["pri_max", "PRO", "pri_pro"],
  ] as const)("from %s to %s bills the difference at once, or changes nothing", async (from, to, price) => {
    const { planChange } = await load();
    live = subscription(from);
    expect(await planChange(user, to)).toEqual({
      subscriptionId: "sub_1",
      body: {
        items: [{ price_id: price, quantity: 1 }],
        proration_billing_mode: "prorated_immediately",
        on_payment_failure: "prevent_change",
      },
    });
  });

  it("bills nothing during a trial with a card", async () => {
    const { planChange } = await load();
    live = subscription("pri_pro", { status: "trialing" });
    expect(await planChange(user, "MAX")).toMatchObject({
      body: { proration_billing_mode: "do_not_bill" },
    });
  });

  it.each([
    ["PAYMENT_DUE", subscription("pri_pro", { status: "past_due" })],
    ["PAYMENT_DUE", subscription("pri_pro", { status: "paused" })],
    ["NO_SUBSCRIPTION", subscription("pri_pro", { status: "canceled" })],
    ["CANCEL_SCHEDULED", subscription("pri_pro", { scheduled_change: { action: "cancel" } })],
    ["SAME_PLAN", subscription("pri_max")],
    ["UNKNOWN_PRICE", subscription("pri_else")],
    ["UNKNOWN_PRICE", subscription("pri_pro", { items: [] })],
  ])("refuses with %s and sends no change", async (code, state) => {
    const m = await load();
    live = state;
    expect(await m.planChange(user, "MAX")).toBe(code);
    expect(calls.map((c) => c.method)).toEqual(["GET"]);
    expect(m.CHANGE_REFUSALS[code as keyof typeof m.CHANGE_REFUSALS]).toMatch(/\.$/);
  });

  it("asks Paddle nothing while the plans are closed, unpriced, or nothing was bought", async () => {
    expect(await (await load({ PLANS_V2_ENABLED: "false" })).planChange(user, "MAX")).toBe(
      "NOT_AVAILABLE",
    );
    expect(await (await load({ PADDLE_MAX_PRICE_ID: "" })).planChange(user, "MAX")).toBe(
      "NOT_AVAILABLE",
    );
    const none = { ...user, paddleSubscriptionId: null };
    expect(await (await load()).planChange(none, "MAX")).toBe("NO_SUBSCRIPTION");
    expect(calls).toEqual([]);
  });
});

describe("preview and change", () => {
  const change = { subscriptionId: "sub_1", body: { items: [] } };

  it("reads what is due now, what comes monthly and when", async () => {
    const { previewPlanChange } = await load();
    answer = {
      data: {
        currency_code: "USD",
        next_billed_at: "2027-01-31T00:00:00Z",
        update_summary: { result: { action: "charge", amount: "1500", currency_code: "USD" } },
        recurring_transaction_details: { totals: { total: "4999" } },
      },
    };
    expect(await previewPlanChange(change)).toEqual({
      dueNow: 1500,
      thenMonthly: 4999,
      currency: "USD",
      nextBilledAt: "2027-01-31T00:00:00Z",
    });
    expect(calls).toEqual([
      { method: "PATCH", path: "/subscriptions/sub_1/preview", body: { items: [] } },
    ]);
  });

  it("shows a credit as a negative figure, and an unknown answer as nothing", async () => {
    const { readPreview } = await load();
    const credit = { data: { update_summary: { result: { action: "credit", amount: "900" } } } };
    expect(readPreview(credit).dueNow).toBe(-900);
    for (const odd of [null, {}, { data: { update_summary: { result: { amount: "x" } } } }]) {
      expect(readPreview(odd)).toEqual({
        dueNow: null,
        thenMonthly: null,
        currency: null,
        nextBilledAt: null,
      });
    }
  });

  it("returns the plan Paddle bills after the change, never the one that was asked for", async () => {
    const { applyPlanChange } = await load();
    answer = { data: subscription("pri_max") };
    expect(await applyPlanChange(change)).toBe("MAX");
    answer = { data: {} };
    expect(await applyPlanChange(change)).toBeNull();
  });
});

describe("canChangePlan", () => {
  it("offers the change only for a live subscription that will renew", async () => {
    const { canChangePlan } = await load();
    const row = {
      id: "u1",
      paddleSubscriptionId: "sub_1",
      subscriptionStatus: "active",
      subscriptionCancelAt: null,
    };
    expect(canChangePlan(row)).toBe(true);
    expect(canChangePlan({ ...row, paddleSubscriptionId: null })).toBe(false);
    expect(canChangePlan({ ...row, subscriptionStatus: "past_due" })).toBe(false);
    expect(canChangePlan({ ...row, subscriptionCancelAt: new Date() })).toBe(false);
  });
});
