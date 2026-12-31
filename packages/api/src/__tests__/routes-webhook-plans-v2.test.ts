/**
 * The three billing webhooks with PLANS_V2_ENABLED, against one account that
 * lives in memory: what each event does to its plan. The rules themselves are in
 * plan-by-price.test.ts; this holds the routes to them.
 */

import crypto from "node:crypto";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SECRET = "made-up-secret";

const state = vi.hoisted(() => ({
  user: {} as Record<string, unknown>,
  events: new Set<string>(),
  notices: [] as Array<{ title: string; message: string }>,
  reported: [] as string[],
  welcomed: [] as string[],
  stripeEvent: {} as unknown,
}));

vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn(async () => {}) }));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));
vi.mock("../sentry.js", () => ({
  captureError: vi.fn((_err: unknown, ctx?: { tags?: { scope?: string } }) => {
    state.reported.push(ctx?.tags?.scope ?? "");
  }),
}));
vi.mock("../billing/trial-lifecycle.js", () => ({
  sendProWelcomeEmail: vi.fn(async (_u: string, _s: string, _t: unknown, plan: string) => {
    state.welcomed.push(plan);
    return "sent";
  }),
}));
vi.mock("stripe", () => ({
  default: class {
    webhooks = { constructEvent: () => state.stripeEvent };
  },
}));
vi.mock("../db.js", () => {
  const write = async (args: { data: Record<string, unknown> }) => {
    for (const [key, value] of Object.entries(args.data)) {
      if (value !== undefined) state.user[key] = value;
    }
    return state.user;
  };
  const prisma = {
    user: {
      findUnique: async () => ({ ...state.user }),
      findFirst: async () => ({ ...state.user }),
      findMany: async () => [{ ...state.user }],
      update: write,
      updateMany: async (args: {
        where: { id?: string | { in?: string[]; not?: string }; OR?: unknown };
        data: Record<string, unknown>;
      }) => {
        const id = args.where.id;
        // Detaching the ids from OTHER accounts: there are none here.
        if (typeof id === "object" && id.not) return { count: 0 };
        if (typeof id === "object" && !id.in?.includes(USER_ID)) return { count: 0 };
        if (state.user.subscriptionStatus === args.data.subscriptionStatus && args.where.OR) {
          return { count: 0 };
        }
        await write(args);
        return { count: 1 };
      },
    },
    notification: {
      create: async (args: { data: { title: string; message: string } }) => {
        state.notices.push(args.data);
        return { id: "n", createdAt: new Date() };
      },
    },
    organization: { findUnique: async () => null },
    automationConfig: { findUnique: async () => null },
    webhookEvent: {
      findUnique: async () => null,
      create: async (args: { data: { id: string } }) => {
        if (state.events.has(args.data.id))
          throw Object.assign(new Error("dup"), { code: "P2002" });
        state.events.add(args.data.id);
        return {};
      },
    },
  };
  return { prisma, db: prisma };
});

async function app() {
  vi.resetModules();
  const { webhookRoutes } = await import("../routes/webhook.js");
  const { registerJsonBodyParser } = await import("../json-body-parser.js");
  const server = Fastify();
  registerJsonBodyParser(server);
  await server.register(webhookRoutes, { prefix: "/api/webhook" });
  return server;
}

let count = 0;
async function send(path: string, body: unknown, headers: Record<string, string>) {
  const server = await app();
  const res = await server.inject({
    method: "POST",
    url: `/api/webhook/${path}`,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  await server.close();
  expect(res.statusCode).toBe(200);
}

async function paddle(
  status: string,
  price: string,
  opts: { id?: string; at?: string; status?: string } = {},
) {
  count += 1;
  const body = {
    event_id: `evt_${count}`,
    event_type: "subscription.updated",
    occurred_at: opts.at ?? new Date(Date.UTC(2027, 0, 1, 0, count)).toISOString(),
    data: {
      id: opts.id ?? "sub_1",
      status,
      customer_id: "ctm_1",
      custom_data: { userId: USER_ID },
      items: [{ price: { id: price }, quantity: 1 }],
      next_billed_at: null,
    },
  };
  const ts = Math.floor(Date.now() / 1000);
  const h1 = crypto
    .createHmac("sha256", SECRET)
    .update(`${ts}:${JSON.stringify(body)}`)
    .digest("hex");
  await send("paddle", body, { "paddle-signature": `ts=${ts};h1=${h1}` });
}

async function store(type: string, product: string | undefined) {
  count += 1;
  const event = { id: `rc_${count}`, type, app_user_id: USER_ID, product_id: product };
  await send("revenuecat", { event }, { authorization: SECRET });
}

async function stripe(type: string, object: unknown) {
  count += 1;
  state.stripeEvent = { id: `st_${count}`, type, data: { object } };
  await send("stripe", {}, { "stripe-signature": "x" });
}

beforeEach(() => {
  state.user = {
    id: USER_ID,
    plan: "FREE",
    stripeId: "cus_1",
    paddleSubscriptionId: null,
    subscriptionStatus: null,
    subscriptionEventAt: null,
  };
  state.events.clear();
  state.notices.length = 0;
  state.reported.length = 0;
  state.welcomed.length = 0;
  for (const [name, value] of Object.entries({
    PAYWALL_ENABLED: "true",
    PLANS_V2_ENABLED: "true",
    PADDLE_WEBHOOK_SECRET: SECRET,
    PADDLE_PRO_PRICE_ID: "pri_pro",
    PADDLE_PRO_PRICE_IDS_OLD: "pri_old",
    PADDLE_MAX_PRICE_ID: "pri_max",
    REVENUECAT_WEBHOOK_AUTH: SECRET,
    STRIPE_SECRET_KEY: "made-up",
    STRIPE_WEBHOOK_SECRET: SECRET,
    STRIPE_PRO_PRICE_ID: "price_pro",
    STRIPE_MAX_PRICE_ID: "price_max",
  })) {
    vi.stubEnv(name, value);
  }
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Paddle", () => {
  it.each([
    ["pri_pro", "PRO", "Klorn Pro"],
    ["pri_old", "PRO", "Klorn Pro"],
    ["pri_max", "MAX", "Klorn Max"],
  ])("%s gives %s and welcomes to it by name", async (price, plan, name) => {
    await paddle("active", price);
    expect(state.user).toMatchObject({ plan, paddleSubscriptionId: "sub_1" });
    expect(state.notices[0].title).toContain(name);
    expect(state.welcomed).toEqual([plan]);
  });

  it("follows an upgrade and a downgrade on the same subscription, without a second welcome", async () => {
    await paddle("active", "pri_pro");
    await paddle("active", "pri_max");
    expect(state.user.plan).toBe("MAX");
    await paddle("active", "pri_pro");
    expect(state.user.plan).toBe("PRO");
    expect(state.notices).toHaveLength(1);
  });

  it("does not let an older event undo an upgrade", async () => {
    await paddle("active", "pri_pro", { at: "2027-01-01T10:00:00Z" });
    await paddle("active", "pri_max", { at: "2027-01-01T12:00:00Z" });
    await paddle("active", "pri_pro", { at: "2027-01-01T11:00:00Z" });
    expect(state.user.plan).toBe("MAX");
  });

  it("an unknown price gives nothing, takes nothing, and is reported", async () => {
    await paddle("active", "pri_else");
    expect(state.user.plan).toBe("FREE");
    expect(state.notices).toEqual([]);
    state.user.plan = "MAX";
    await paddle("active", "pri_else");
    expect(state.user.plan).toBe("MAX");
    expect(state.reported).toEqual(Array(2).fill("billing.unknown-price.paddle"));
  });

  it("a failed payment takes Max away, its recovery brings Max back", async () => {
    await paddle("active", "pri_max");
    await paddle("past_due", "pri_max");
    expect(state.user).toMatchObject({ plan: "FREE", subscriptionStatus: "past_due" });
    expect(state.notices[1].message).toContain("Klorn Max");
    await paddle("active", "pri_max");
    expect(state.user.plan).toBe("MAX");
  });

  it("the end of the subscription ends the plan", async () => {
    await paddle("active", "pri_max");
    await paddle("canceled", "pri_max");
    expect(state.user).toMatchObject({ plan: "FREE", paddleSubscriptionId: null });
  });

  it("a comped Pro keeps Pro, and a newer subscription outlives the end of an old one", async () => {
    state.user.plan = "PRO";
    await paddle("canceled", "pri_pro", { id: "sub_old" });
    expect(state.user.plan).toBe("PRO");
    expect(state.notices).toEqual([]);

    await paddle("active", "pri_max", { id: "sub_new" });
    await paddle("canceled", "pri_pro", { id: "sub_old" });
    expect(state.user).toMatchObject({
      plan: "MAX",
      paddleSubscriptionId: "sub_new",
      subscriptionStatus: "active",
    });
  });
});

describe("the app stores", () => {
  it("map the product to its plan", async () => {
    await store("INITIAL_PURCHASE", "klorn_pro_monthly");
    expect(state.user.plan).toBe("PRO");
    await store("RENEWAL", "klorn_max_monthly:monthly");
    expect(state.user.plan).toBe("MAX");
  });

  it("wait for the new product to start after a change", async () => {
    await store("INITIAL_PURCHASE", "klorn_max_monthly");
    await store("PRODUCT_CHANGE", "klorn_pro_monthly");
    expect(state.user.plan).toBe("MAX");
  });

  it("end only what they sold, and nothing for an unknown product", async () => {
    await store("INITIAL_PURCHASE", "klorn_max_monthly");
    await store("EXPIRATION", "klorn_pro_monthly");
    await store("EXPIRATION", undefined);
    await store("RENEWAL", "klorn_else");
    expect(state.user.plan).toBe("MAX");
    expect(state.reported).toEqual(Array(2).fill("billing.unknown-price.revenuecat"));
    await store("EXPIRATION", "klorn_max_monthly");
    expect(state.user.plan).toBe("FREE");
  });
});

describe("Stripe", () => {
  const sub = (status: string, price: string) => ({
    customer: "cus_1",
    status,
    items: { data: [{ price: { id: price } }] },
  });

  it("maps the price, keeps the plan for an unknown one, and ends it", async () => {
    await stripe("customer.subscription.updated", sub("active", "price_max"));
    expect(state.user.plan).toBe("MAX");
    await stripe("customer.subscription.updated", sub("active", "price_else"));
    expect(state.user.plan).toBe("MAX");
    expect(state.reported).toEqual(["billing.unknown-price.stripe"]);
    await stripe("customer.subscription.deleted", { customer: "cus_1" });
    expect(state.user.plan).toBe("FREE");
  });

  it("takes from the checkout only a plan that Klorn sells", async () => {
    const done = (plan: string) => ({ customer: "cus_1", metadata: { userId: USER_ID, plan } });
    await stripe("checkout.session.completed", done("ENTERPRISE"));
    expect(state.user.plan).toBe("FREE");
    await stripe("checkout.session.completed", done("MAX"));
    expect(state.user.plan).toBe("MAX");
  });

  it("leaves an account alone that Paddle bills", async () => {
    await paddle("active", "pri_max");
    await stripe("customer.subscription.deleted", { customer: "cus_1" });
    expect(state.user.plan).toBe("MAX");
  });
});
