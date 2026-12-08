import crypto from "node:crypto";
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn(async () => {}) }));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));

// Paddle's API, for the cancel of a subscription whose account is gone.
const cancelPaddleSubscription = vi.hoisted(() => vi.fn());
vi.mock("../billing/paddle.js", async (importActual) => ({
  ...(await importActual<typeof import("../billing/paddle.js")>()),
  cancelPaddleSubscription,
}));
const getPaddleTeamSubscription = vi.hoisted(() => vi.fn());
vi.mock("../billing/paddle-team.js", async (importActual) => ({
  ...(await importActual<typeof import("../billing/paddle-team.js")>()),
  getPaddleTeamSubscription,
}));

let processedEvent: { id: string } | null = null;
const userUpdates: Array<{ where: unknown; data: Record<string, unknown> }> = [];
let userById: Record<string, unknown> | null = {
  id: "11111111-1111-4111-8111-111111111111",
  plan: "FREE",
};
let userByCustomer: Record<string, unknown> | null = null;
const notifications: Array<{ title: string }> = [];
const userDetaches: Array<{ where: unknown; data: Record<string, unknown> }> = [];

vi.mock("../db.js", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => userById),
      findFirst: vi.fn(async () => userByCustomer),
      update: vi.fn(async (args: { where: unknown; data: Record<string, unknown> }) => {
        userUpdates.push(args);
        return {};
      }),
      updateMany: vi.fn(async (args: { where: unknown; data: Record<string, unknown> }) => {
        userDetaches.push(args);
        return { count: 0 };
      }),
    },
    notification: {
      create: vi.fn(async (args: { data: { title: string } }) => {
        notifications.push({ title: args.data.title });
        return { id: "n1", createdAt: new Date() };
      }),
    },
    // No organization holds a subscription here: every event is a Pro one.
    organization: { findUnique: vi.fn(async () => null) },
    webhookEvent: {
      findUnique: vi.fn(async () => processedEvent),
      create: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});

const SECRET = "pdl_ntfset_test";
const USER_ID = "11111111-1111-4111-8111-111111111111";

function sign(rawBody: string): string {
  const ts = Math.floor(Date.now() / 1000);
  const h1 = crypto.createHmac("sha256", SECRET).update(`${ts}:${rawBody}`).digest("hex");
  return `ts=${ts};h1=${h1}`;
}

async function buildApp() {
  const { webhookRoutes } = await import("../routes/webhook.js");
  const { registerJsonBodyParser } = await import("../json-body-parser.js");
  const app = Fastify();
  // The production parser (index.ts): signature verification must see the
  // exact bytes Paddle signed in its rawBody.
  registerJsonBodyParser(app);
  await app.register(webhookRoutes, { prefix: "/api/webhook" });
  return app;
}

function subscriptionEvent(
  overrides: Partial<Record<string, unknown>> = {},
  occurredAt = "2026-08-22T12:00:00Z",
): string {
  return JSON.stringify({
    event_id: "evt_paddle_1",
    event_type: "subscription.activated",
    occurred_at: occurredAt,
    data: {
      id: "sub_1",
      status: "active",
      customer_id: "ctm_1",
      custom_data: { userId: USER_ID },
      ...overrides,
    },
  });
}

async function post(app: Awaited<ReturnType<typeof buildApp>>, body: string, sig?: string) {
  return app.inject({
    method: "POST",
    url: "/api/webhook/paddle",
    headers: { "content-type": "application/json", "paddle-signature": sig ?? sign(body) },
    body,
  });
}

afterEach(() => {
  processedEvent = null;
  userUpdates.length = 0;
  userDetaches.length = 0;
  notifications.length = 0;
  userById = { id: USER_ID, plan: "FREE" };
  userByCustomer = null;
  delete process.env.PADDLE_WEBHOOK_SECRET;
});

describe("POST /api/webhook/paddle", () => {
  it("returns 500 when the webhook secret is not configured", async () => {
    const app = await buildApp();
    const body = subscriptionEvent();
    const res = await post(app, body);
    expect(res.statusCode).toBe(500);
    await app.close();
  });

  it("rejects an invalid signature with 401 and grants nothing", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    const body = subscriptionEvent();
    const res = await post(app, body, "ts=1;h1=deadbeef");
    expect(res.statusCode).toBe(401);
    expect(userUpdates).toHaveLength(0);
    await app.close();
  });

  it("grants PRO and stores the Paddle customer id on an active subscription", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    expect(res.statusCode).toBe(200);
    expect(userUpdates).toHaveLength(1);
    expect(userUpdates[0].data).toMatchObject({ plan: "PRO", paddleCustomerId: "ctm_1" });
    await app.close();
  });

  it("grants PRO for a trialing subscription (card-required trial)", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    const res = await post(app, subscriptionEvent({ status: "trialing" }));
    expect(res.statusCode).toBe(200);
    expect(userUpdates[0]?.data).toMatchObject({ plan: "PRO" });
    await app.close();
  });

  it("revokes to FREE and notifies on a canceled subscription", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    userById = { id: USER_ID, plan: "PRO" };
    const app = await buildApp();
    const res = await post(
      app,
      JSON.stringify({
        event_id: "evt_paddle_2",
        event_type: "subscription.canceled",
        data: {
          id: "sub_1",
          status: "canceled",
          customer_id: "ctm_1",
          custom_data: { userId: USER_ID },
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(userUpdates[0]?.data).toMatchObject({ plan: "FREE" });
    expect(notifications.some((n) => /cancel/i.test(n.title))).toBe(true);
    await app.close();
  });

  it("revokes on past_due and sends a payment-issue notification (mirrors Stripe)", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    userById = { id: USER_ID, plan: "PRO" };
    const app = await buildApp();
    const res = await post(
      app,
      JSON.stringify({
        event_id: "evt_paddle_3",
        event_type: "subscription.updated",
        data: {
          id: "sub_1",
          status: "past_due",
          customer_id: "ctm_1",
          custom_data: { userId: USER_ID },
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(userUpdates[0]?.data).toMatchObject({ plan: "FREE" });
    expect(notifications.some((n) => /payment/i.test(n.title))).toBe(true);
    await app.close();
  });

  it("falls back to the stored paddleCustomerId when custom_data is missing", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    userById = null;
    userByCustomer = { id: USER_ID, plan: "FREE" };
    const app = await buildApp();
    const res = await post(app, subscriptionEvent({ custom_data: null }));
    expect(res.statusCode).toBe(200);
    expect(userUpdates[0]?.data).toMatchObject({ plan: "PRO" });
    await app.close();
  });

  it("acknowledges an unmapped subscription event without granting anything", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    userById = null;
    userByCustomer = null;
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    // 200 (Paddle should not retry — the event is surfaced via captureError
    // for a human instead), and no plan was touched.
    expect(res.statusCode).toBe(200);
    expect(userUpdates).toHaveLength(0);
    await app.close();
  });

  it("skips an already-processed event (idempotency via WebhookEvent)", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    processedEvent = { id: "evt_paddle_1" };
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    expect(res.statusCode).toBe(200);
    expect(userUpdates).toHaveLength(0);
    await app.close();
  });

  it("rejects a malformed event body with 400", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    const body = JSON.stringify({ event_type: "subscription.activated" });
    const res = await post(app, body);
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("persists subscription id, status, and renewal date on an active subscription", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    const res = await post(app, subscriptionEvent({ next_billed_at: "2026-09-21T00:00:00Z" }));
    expect(res.statusCode).toBe(200);
    expect(userUpdates[0]?.data).toMatchObject({
      plan: "PRO",
      paddleSubscriptionId: "sub_1",
      subscriptionStatus: "active",
      subscriptionRenewsAt: new Date("2026-09-21T00:00:00Z"),
      subscriptionCancelAt: null,
    });
    await app.close();
  });

  it("keeps PRO and records the end date when a cancel is scheduled (period-end cancel)", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    userById = { id: USER_ID, plan: "PRO" };
    const app = await buildApp();
    const res = await post(
      app,
      JSON.stringify({
        event_id: "evt_paddle_5",
        event_type: "subscription.updated",
        data: {
          id: "sub_1",
          status: "active",
          customer_id: "ctm_1",
          custom_data: { userId: USER_ID },
          next_billed_at: null,
          scheduled_change: { action: "cancel", effective_at: "2026-09-21T00:00:00Z" },
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(userUpdates[0]?.data).toMatchObject({
      plan: "PRO",
      subscriptionCancelAt: new Date("2026-09-21T00:00:00Z"),
      subscriptionRenewsAt: null,
    });
    await app.close();
  });

  it("clears the subscription id and dates when the subscription reaches canceled", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    userById = { id: USER_ID, plan: "PRO" };
    const app = await buildApp();
    const res = await post(
      app,
      JSON.stringify({
        event_id: "evt_paddle_6",
        event_type: "subscription.canceled",
        data: {
          id: "sub_1",
          status: "canceled",
          customer_id: "ctm_1",
          custom_data: { userId: USER_ID },
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(userUpdates[0]?.data).toMatchObject({
      plan: "FREE",
      paddleSubscriptionId: null,
      subscriptionStatus: "canceled",
      subscriptionRenewsAt: null,
      subscriptionCancelAt: null,
    });
    await app.close();
  });

  it("detaches the subscription and customer ids from any other account first", async () => {
    // Both columns are @unique. Without this detach a subscription that moved
    // between accounts makes the update throw P2002, the event is never marked
    // processed, and Paddle retries the same failing event forever.
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    expect(res.statusCode).toBe(200);
    expect(userDetaches).toHaveLength(1);
    expect(userDetaches[0].where).toMatchObject({
      id: { not: USER_ID },
      OR: [{ paddleSubscriptionId: "sub_1" }, { paddleCustomerId: "ctm_1" }],
    });
    expect(userDetaches[0].data).toEqual({ paddleSubscriptionId: null, paddleCustomerId: null });
    await app.close();
  });

  it("records the event timestamp so later events can be ordered", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    await post(app, subscriptionEvent({}, "2026-08-22T12:00:00Z"));
    expect(userUpdates[0]?.data).toMatchObject({
      subscriptionEventAt: new Date("2026-08-22T12:00:00Z"),
    });
    await app.close();
  });

  it("ignores stale subscription DETAIL from an out-of-order event, but still syncs plan", async () => {
    // Paddle does not guarantee delivery order. A retried "cancel scheduled"
    // event landing after the newer "cancel removed" one must not resurrect
    // the cancellation in the UI. Entitlement (plan) stays unconditional.
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    userById = {
      id: USER_ID,
      plan: "PRO",
      subscriptionEventAt: new Date("2026-08-22T12:00:00Z"),
    };
    const app = await buildApp();
    const res = await post(
      app,
      subscriptionEvent(
        { scheduled_change: { action: "cancel", effective_at: "2026-09-21T00:00:00Z" } },
        "2026-08-22T11:00:00Z",
      ),
    );
    expect(res.statusCode).toBe(200);
    expect(userUpdates).toHaveLength(1);
    expect(userUpdates[0].data).toMatchObject({ plan: "PRO" });
    expect(userUpdates[0].data).not.toHaveProperty("subscriptionCancelAt");
    expect(userUpdates[0].data).not.toHaveProperty("subscriptionEventAt");
    await app.close();
  });

  it("checks an edited team seat price against $30 a month, without touching plans", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    process.env.PADDLE_TEAM_PRICE_ID_MONTHLY = "pri_team_month";
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const app = await buildApp();
    const res = await post(
      app,
      JSON.stringify({
        event_id: "evt_team_price",
        event_type: "price.updated",
        data: {
          id: "pri_team_month",
          status: "active",
          unit_price: { amount: "3500", currency_code: "USD" },
          billing_cycle: { interval: "month", frequency: 1 },
        },
      }),
    );
    expect(res.statusCode).toBe(200);
    expect(userUpdates).toHaveLength(0);
    expect(errors.mock.calls.map((c) => String(c[0])).join("\n")).toMatch(
      /team month price pri_team_month was edited and does not match \$30\.00 per seat per month/,
    );
    errors.mockRestore();
    delete process.env.PADDLE_TEAM_PRICE_ID_MONTHLY;
    await app.close();
  });

  it("acknowledges unhandled event types without touching plans", async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    const app = await buildApp();
    const body = JSON.stringify({
      event_id: "evt_paddle_4",
      event_type: "product.updated",
      data: { id: "pro_1" },
    });
    const res = await post(app, body);
    expect(res.statusCode).toBe(200);
    expect(userUpdates).toHaveLength(0);
    await app.close();
  });
});

describe("POST /api/webhook/paddle — subscription of a deleted account", () => {
  // The user paid, then deleted the account before Paddle's events landed.
  let webhookEventCreate: ReturnType<typeof vi.fn>;
  let quiet: Array<ReturnType<typeof vi.spyOn>> = [];
  beforeEach(async () => {
    process.env.PADDLE_WEBHOOK_SECRET = SECRET;
    process.env.PADDLE_CANCEL_ORPHANS_ENABLED = "true";
    userById = null;
    userByCustomer = null;
    cancelPaddleSubscription.mockReset().mockResolvedValue({ effectiveAt: null });
    getPaddleTeamSubscription.mockReset().mockResolvedValue({
      status: "active",
      scheduledChange: null,
      cancelEffectiveAt: null,
      items: [],
    });
    const { prisma } = await import("../db.js");
    webhookEventCreate = prisma.webhookEvent.create as unknown as ReturnType<typeof vi.fn>;
    webhookEventCreate.mockClear();
    quiet = [
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
    ];
  });
  afterEach(() => {
    delete process.env.PADDLE_CANCEL_ORPHANS_ENABLED;
    for (const spy of quiet) spy.mockRestore();
  });

  it("only reports it, and marks the event processed, while PADDLE_CANCEL_ORPHANS_ENABLED is off", async () => {
    delete process.env.PADDLE_CANCEL_ORPHANS_ENABLED;
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    expect(res.statusCode).toBe(200);
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
    expect(webhookEventCreate).toHaveBeenCalledWith({ data: { id: "evt_paddle_1" } });
    await app.close();
  });

  it("cancels the subscription at once and marks the event processed", async () => {
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    expect(res.statusCode).toBe(200);
    expect(cancelPaddleSubscription).toHaveBeenCalledWith("sub_1", {
      effectiveFrom: "immediately",
      timeoutMs: expect.any(Number),
    });
    expect(userUpdates).toHaveLength(0);
    expect(webhookEventCreate).toHaveBeenCalledWith({ data: { id: "evt_paddle_1" } });
    await app.close();
  });

  it("only reports an unmapped event that carries no custom_data", async () => {
    const app = await buildApp();
    const res = await post(app, subscriptionEvent({ custom_data: null }));
    expect(res.statusCode).toBe(200);
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
    expect(webhookEventCreate).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("does not cancel when the account exists", async () => {
    userById = { id: USER_ID, plan: "FREE" };
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    expect(res.statusCode).toBe(200);
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
    await app.close();
  });

  it("does not cancel a subscription that is already canceled", async () => {
    const app = await buildApp();
    const res = await post(app, subscriptionEvent({ status: "canceled" }));
    expect(res.statusCode).toBe(200);
    expect(cancelPaddleSubscription).not.toHaveBeenCalled();
    await app.close();
  });

  it("answers 503 and leaves the event unprocessed when Paddle cannot be reached", async () => {
    // Paddle delivers the event again and the cancel runs again.
    cancelPaddleSubscription.mockRejectedValueOnce(new Error("timeout"));
    getPaddleTeamSubscription.mockRejectedValueOnce(new Error("fetch failed"));
    const app = await buildApp();
    const body = subscriptionEvent();
    const first = await post(app, body);
    expect(first.statusCode).toBe(503);
    expect(first.body).not.toMatch(/timeout|fetch failed/);
    expect(webhookEventCreate).not.toHaveBeenCalled();

    const redelivered = await post(app, body);
    expect(redelivered.statusCode).toBe(200);
    expect(cancelPaddleSubscription).toHaveBeenCalledTimes(2);
    expect(webhookEventCreate).toHaveBeenCalledWith({ data: { id: "evt_paddle_1" } });
    await app.close();
  });

  it("acknowledges a refusal a redelivery would not change", async () => {
    const { PaddleApiError } = await import("../billing/paddle.js");
    cancelPaddleSubscription.mockRejectedValueOnce(new PaddleApiError(400, null, "refused"));
    const app = await buildApp();
    const res = await post(app, subscriptionEvent());
    expect(res.statusCode).toBe(200);
    expect(webhookEventCreate).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("answers 200 to each of the events one checkout sends", async () => {
    const { PaddleApiError } = await import("../billing/paddle.js");
    cancelPaddleSubscription
      .mockResolvedValueOnce({ effectiveAt: null })
      .mockRejectedValueOnce(new PaddleApiError(400, null, "refused"));
    getPaddleTeamSubscription.mockResolvedValue({
      status: "canceled",
      scheduledChange: null,
      cancelEffectiveAt: null,
      items: [],
    });
    const app = await buildApp();
    const types = ["subscription.created", "subscription.activated", "subscription.updated"];
    for (const [i, type] of types.entries()) {
      const body = JSON.stringify({
        ...JSON.parse(subscriptionEvent()),
        event_id: `evt_checkout_${i}`,
        event_type: type,
      });
      expect((await post(app, body)).statusCode).toBe(200);
    }
    expect(webhookEventCreate).toHaveBeenCalledTimes(3);
    expect(userUpdates).toHaveLength(0);
    await app.close();
  });
});
