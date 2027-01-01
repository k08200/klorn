/** Buying Max and changing between the plans over the routes, with a made-up Paddle. */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
vi.mock("../auth.js", () => ({
  requireAuth: async () => {},
  getUserId: () => "u1",
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", () => {
  const prisma = {
    user: {
      findUnique: async () => ({ ...state.user }),
      update: async (args: { data: Record<string, unknown> }) =>
        Object.assign(state.user, args.data),
    },
    message: { count: async () => 0 },
    tokenUsage: { aggregate: async () => ({ _sum: {} }) },
    weeklyTaste: { findMany: async () => [] },
    llmCostLedger: { findMany: async () => [], findUnique: async () => null },
  };
  return { prisma, db: prisma };
});

const calls: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = [];
let livePrice = "pri_pro";
let refuse = false;
let maxAmount = "4999";

async function request(method: "GET" | "POST", url: string, payload?: unknown) {
  vi.resetModules();
  const { billingRoutes } = await import("../routes/billing.js");
  const app = Fastify();
  await app.register(billingRoutes, { prefix: "/api/billing" });
  const res = await app.inject({
    method,
    url: `/api/billing${url}`,
    ...(payload ? { payload: payload as object } : {}),
  });
  await app.close();
  return res;
}

beforeEach(() => {
  calls.length = 0;
  livePrice = "pri_pro";
  refuse = false;
  maxAmount = "4999";
  state.user = {
    id: "u1",
    email: "a@example.com",
    plan: "FREE",
    role: "USER",
    paddleSubscriptionId: null,
    subscriptionStatus: null,
    subscriptionCancelAt: null,
  };
  for (const [name, value] of Object.entries({
    PAYWALL_ENABLED: "true",
    PLANS_V2_ENABLED: "true",
    PADDLE_API_KEY: "key",
    PADDLE_ENV: "sandbox",
    PADDLE_PRO_PRICE_ID: "pri_pro",
    PADDLE_MAX_PRICE_ID: "pri_max",
  })) {
    vi.stubEnv(name, value);
  }
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { pathname } = new URL(url);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method, path: pathname, body });
    if (pathname === "/prices/pri_max") {
      return Response.json({
        data: {
          unit_price: { amount: maxAmount, currency_code: "USD" },
          billing_cycle: { interval: "month", frequency: 1 },
        },
      });
    }
    if (pathname === "/transactions") {
      const id = body.items[0].price_id;
      const price = {
        id,
        status: "active",
        unit_price: {
          amount: { pri_max: maxAmount, pri_extra: "1000" }[id as string] ?? "1999",
          currency_code: "USD",
        },
        billing_cycle: id === "pri_extra" ? null : { interval: "month", frequency: 1 },
        trial_period: null,
      };
      return Response.json({
        data: { items: [{ price }], checkout: { url: "https://pay.example.test" } },
      });
    }
    if (method === "PATCH" && refuse) {
      return Response.json({ error: { code: "payment_declined" } }, { status: 400 });
    }
    if (method === "PATCH" && !pathname.endsWith("/preview")) livePrice = body.items[0].price_id;
    return Response.json({
      data: {
        status: "active",
        scheduled_change: null,
        items: [{ price: { id: livePrice }, quantity: 1 }],
      },
    });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const subscribed = (plan: string) =>
  Object.assign(state.user, {
    plan,
    paddleSubscriptionId: "sub_1",
    subscriptionStatus: "active",
  });

describe("checkout", () => {
  it.each([
    ["PRO", "pri_pro", 1999],
    ["MAX", "pri_max", 4999],
  ])("sells %s at its own price", async (plan, price, priceCents) => {
    const res = await request("POST", "/checkout", { plan, priceCents });
    expect(res.json()).toEqual({ url: "https://pay.example.test", priceCents });
    expect(calls.find((c) => c.path === "/transactions")?.body).toMatchObject({
      items: [{ price_id: price, quantity: 1 }],
    });
  });

  it("opens no checkout for a price Paddle charges differently from the plan", async () => {
    maxAmount = "4499";
    const res = await request("POST", "/checkout", { plan: "MAX", priceCents: 4499 });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("CHECKOUT_NOT_READY");
  });

  it.each([
    [{ PLANS_V2_ENABLED: "false" }],
    [{ PADDLE_MAX_PRICE_ID: "" }],
  ])("does not sell Max with %o", async (env) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    expect((await request("POST", "/checkout", { plan: "MAX" })).statusCode).toBe(400);
    expect((await request("GET", "/status")).json()).toMatchObject({
      maxCheckoutAvailable: false,
      canChangePlan: false,
    });
    expect(calls).toEqual([]);
  });

  it("never charges another Max price than the page showed", async () => {
    expect((await request("GET", "/status")).json()).toMatchObject({ maxPriceCents: 4999 });
    const buy = () => request("POST", "/checkout", { plan: "MAX", priceCents: 4999 });
    expect((await buy()).json()).toEqual({ url: "https://pay.example.test", priceCents: 4999 });
    maxAmount = "5999";
    calls.length = 0;
    const late = await buy();
    expect(late.statusCode).toBe(409);
    expect(late.json().code).toBe("PRICE_CHANGED");
    expect(calls.some((c) => c.path === "/transactions")).toBe(false);
  });

  it("never opens a second subscription for a Max account", async () => {
    subscribed("MAX");
    const res = await request("POST", "/checkout", { plan: "PRO" });
    expect(res.statusCode).toBe(409);
    expect(calls).toEqual([]);
  });
});

describe("change-plan", () => {
  it("shows the change first and changes nothing", async () => {
    subscribed("PRO");
    const res = await request("POST", "/change-plan", { plan: "MAX", preview: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("dueNow");
    expect(calls.map((c) => c.path)).toEqual([
      "/subscriptions/sub_1",
      "/subscriptions/sub_1/preview",
    ]);
    expect(state.user.plan).toBe("PRO");
  });

  it("changes the plan at Paddle and here", async () => {
    subscribed("PRO");
    expect((await request("GET", "/status")).json()).toMatchObject({ canChangePlan: true });
    expect((await request("POST", "/change-plan", { plan: "MAX" })).json()).toEqual({
      plan: "MAX",
    });
    expect(state.user.plan).toBe("MAX");
    const again = await request("POST", "/change-plan", { plan: "MAX" });
    expect(again.statusCode).toBe(409);
    expect(again.json().code).toBe("SAME_PLAN");
  });

  it("keeps the plan when the card is refused", async () => {
    subscribed("PRO");
    refuse = true;
    const res = await request("POST", "/change-plan", { plan: "MAX" });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(state.user.plan).toBe("PRO");
  });

  it("refuses a plan that is given, not bought, and any other plan name", async () => {
    state.user.plan = "PRO";
    expect((await request("POST", "/change-plan", { plan: "MAX" })).json().code).toBe(
      "NO_SUBSCRIPTION",
    );
    expect((await request("POST", "/change-plan", { plan: "ENTERPRISE" })).statusCode).toBe(400);
  });
});

describe("extra usage", () => {
  const buy = () => request("POST", "/extra-usage", {});
  beforeEach(() => {
    vi.stubEnv("EXTRA_USAGE_ENABLED", "true");
    vi.stubEnv("PADDLE_EXTRA_USAGE_PRICE_ID", "pri_extra");
  });

  it("is sold to an account with a paid plan of its own", async () => {
    state.user.plan = "MAX";
    expect((await buy()).json()).toEqual({ url: "https://pay.example.test" });
    expect(calls[0].body).toEqual({
      items: [{ price_id: "pri_extra", quantity: 1 }],
      custom_data: { userId: "u1", kind: "extra_usage" },
    });
  });

  it.each([
    ["Free", {}, "FREE"],
    ["the switch off", { EXTRA_USAGE_ENABLED: "false" }, "PRO"],
    ["the new plans off", { PLANS_V2_ENABLED: "false" }, "PRO"],
    ["no price", { PADDLE_EXTRA_USAGE_PRICE_ID: "" }, "PRO"],
  ])("is refused with %s", async (_why, env, plan) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    state.user.plan = plan;
    expect((await buy()).statusCode).toBe(409);
    expect(calls).toEqual([]);
  });
});
