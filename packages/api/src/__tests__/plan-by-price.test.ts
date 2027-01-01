/**
 * Every billing event against every plan: which plan a price sells, and what an
 * event may do to an account (billing/plan-by-price.ts).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => [] as string[]);
vi.mock("../sentry.js", () => ({
  captureError: vi.fn((_err: unknown, ctx: { tags: { scope: string } }) =>
    captured.push(ctx.tags.scope),
  ),
}));
vi.mock("../db.js", () => ({ prisma: {}, db: {} }));

async function load(open: boolean) {
  vi.resetModules();
  vi.stubEnv("PAYWALL_ENABLED", "true");
  vi.stubEnv("PLANS_V2_ENABLED", open ? "true" : "false");
  vi.stubEnv("PADDLE_PRO_PRICE_ID", "pri_new");
  vi.stubEnv("PADDLE_PRO_PRICE_IDS_OLD", "pri_2999, pri_899");
  vi.stubEnv("PADDLE_MAX_PRICE_ID", "pri_max");
  vi.stubEnv("PADDLE_MAX_PRICE_IDS_OLD", "pri_4999");
  vi.stubEnv("PADDLE_EXTRA_USAGE_PRICE_ID", "pri_extra");
  vi.stubEnv("STRIPE_PRO_PRICE_ID", "price_pro");
  vi.stubEnv("STRIPE_MAX_PRICE_ID", "price_max");
  vi.stubEnv("STRIPE_TEAM_PRICE_ID", "price_team");
  return import("../billing/plan-by-price.js");
}

const user = (plan: string, subscription: string | null = null, status = "active") => ({
  id: "u1",
  plan,
  paddleSubscriptionId: subscription,
  subscriptionStatus: subscription ? status : null,
});

beforeEach(() => {
  captured.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("which plan a price sells", () => {
  it("maps Paddle prices, the former ones included", async () => {
    const m = await load(true);
    expect(["pri_new", "pri_2999", "pri_899"].map(m.planOfPaddlePrice)).toEqual([
      "PRO",
      "PRO",
      "PRO",
    ]);
    expect(["pri_max", "pri_4999"].map(m.planOfPaddlePrice)).toEqual(["MAX", "MAX"]);
    for (const id of ["pri_extra", "pri_else", "", null, undefined]) {
      expect(m.planOfPaddlePrice(id)).toBeNull();
    }
  });

  it("takes the highest known plan among a subscription's items", async () => {
    const m = await load(true);
    const items = (...ids: string[]) => ids.map((id) => ({ price: { id } }));
    expect(m.planOfPaddleItems(items("pri_new", "pri_max"))).toBe("MAX");
    expect(m.planOfPaddleItems(items("pri_else", "pri_new"))).toBe("PRO");
    expect(m.planOfPaddleItems(items("pri_else"))).toBeNull();
    expect(m.planOfPaddleItems(null)).toBeNull();
  });

  it("maps Stripe prices, and an unset setting matches nothing", async () => {
    const m = await load(true);
    expect(["price_pro", "price_max", "price_team"].map(m.planOfStripePrice)).toEqual([
      "PRO",
      "MAX",
      "TEAM",
    ]);
    expect(m.planOfStripePrice("")).toBeNull();
    expect(m.planOfStripePrice("price_x")).toBeNull();
  });

  it("maps store products, with and without Google's base plan", async () => {
    const m = await load(true);
    expect(m.planOfStoreProduct("klorn_pro_monthly")).toBe("PRO");
    expect(m.planOfStoreProduct("klorn_pro_monthly:monthly")).toBe("PRO");
    expect(m.planOfStoreProduct("klorn_max_monthly")).toBe("MAX");
    expect(m.planOfStoreProduct("klorn_other")).toBeNull();
    expect(m.planOfStoreProduct(null)).toBeNull();
  });
});

describe("a payment", () => {
  it("gives the plan that was sold", async () => {
    const { planToGrant } = await load(true);
    for (const provider of ["paddle", "stripe", "revenuecat"] as const) {
      for (const sold of ["PRO", "MAX"] as const) {
        for (const plan of ["FREE", "PRO", "MAX"]) {
          expect(planToGrant({ provider, user: user(plan), sold, price: "x" })).toBe(sold);
        }
      }
    }
    expect(captured).toEqual([]);
  });

  it("changes nothing for an unknown price, and says so", async () => {
    const { planToGrant } = await load(true);
    for (const plan of ["FREE", "PRO", "MAX"]) {
      expect(
        planToGrant({ provider: "paddle", user: user(plan), sold: null, price: "pri_else" }),
      ).toBeNull();
    }
    expect(captured).toEqual(Array(3).fill("billing.unknown-price.paddle"));
  });

  it("lets a late event restore a plan, never undo a newer change", async () => {
    const { planToGrant } = await load(true);
    const late = (plan: string) =>
      planToGrant({
        provider: "paddle",
        user: user(plan, "s"),
        sold: "PRO",
        price: "p",
        stale: true,
      });
    expect(late("FREE")).toBe("PRO");
    expect(late("MAX")).toBeNull();
  });

  it("does not let the app store lower what Paddle bills for", async () => {
    const { planToGrant } = await load(true);
    const store = (plan: string, sold: "PRO" | "MAX", status?: string) =>
      planToGrant({
        provider: "revenuecat",
        user: user(plan, "sub_1", status),
        sold,
        price: "x",
      });
    expect(store("MAX", "PRO")).toBeNull();
    expect(store("PRO", "MAX")).toBe("MAX");
    expect(store("FREE", "PRO", "canceled")).toBe("PRO");
  });

  it("stays as it was with the flag off: Pro for an unknown price, now reported", async () => {
    const { planToGrant } = await load(false);
    expect(planToGrant({ provider: "paddle", user: user("FREE"), sold: null, price: null })).toBe(
      "PRO",
    );
    expect(captured).toEqual(["billing.unknown-price.paddle"]);
  });
});

describe("an end", () => {
  it("of the subscription the account has ends the plan; any other does not", async () => {
    const { endsPlan } = await load(true);
    const paddle = (id: string | null) => ({ provider: "paddle", subscriptionId: id }) as const;
    expect(endsPlan(user("MAX", "sub_1"), paddle("sub_1"))).toBe(true);
    expect(endsPlan(user("MAX", "sub_2"), paddle("sub_1"))).toBe(false);
    // The comped Pro accounts have no subscription at all.
    expect(endsPlan(user("PRO"), paddle("sub_1"))).toBe(false);
    expect(endsPlan(user("PRO"), paddle(null))).toBe(false);
  });

  it("in the app store ends only the plan of that product", async () => {
    const { endsPlan } = await load(true);
    const store = (product: string | null) => ({ provider: "revenuecat", product }) as const;
    expect(endsPlan(user("PRO"), store("klorn_pro_monthly"))).toBe(true);
    expect(endsPlan(user("MAX"), store("klorn_pro_monthly"))).toBe(false);
    expect(endsPlan(user("PRO", "sub_1"), store("klorn_pro_monthly"))).toBe(false);
    expect(captured).toEqual([]);
    expect(endsPlan(user("PRO"), store("klorn_other"))).toBe(false);
    expect(captured).toEqual(["billing.unknown-price.revenuecat"]);
  });

  it("at Stripe leaves an account alone that Paddle bills", async () => {
    const { endsPlan } = await load(true);
    expect(endsPlan(user("PRO"), { provider: "stripe" })).toBe(true);
    expect(endsPlan(user("MAX", "sub_1"), { provider: "stripe" })).toBe(false);
  });

  it("always ends the plan with the flag off, as before", async () => {
    const { endsPlan } = await load(false);
    expect(endsPlan(user("PRO"), { provider: "paddle", subscriptionId: "sub_9" })).toBe(true);
    expect(endsPlan(user("PRO"), { provider: "revenuecat", product: null })).toBe(true);
  });
});
