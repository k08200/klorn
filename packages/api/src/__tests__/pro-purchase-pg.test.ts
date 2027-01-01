/**
 * The whole way of one Pro purchase against a real Postgres, with a made-up
 * Paddle: checkout, payment, a scheduled cancel, a refund, the end; the former
 * price; and a price Klorn does not sell.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { createHmac, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.PAYWALL_ENABLED = "true";
  return value;
});
const captureError = vi.hoisted(() => vi.fn());
vi.mock("../sentry.js", async (original) => ({
  ...(await original<typeof import("../sentry.js")>()),
  captureError,
}));
vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn(async () => {}) }));
vi.mock("../mail/email.js", async (original) => ({
  ...(await original<typeof import("../mail/email.js")>()),
  sendProLifecycleEmail: async () => "sent",
}));

import { registerDevice, signToken } from "../auth.js";
import { prisma } from "../db.js";
import { registerJsonBodyParser } from "../json-body-parser.js";
import { billingRoutes } from "../routes/billing.js";
import { webhookRoutes } from "../routes/webhook.js";

const SECRET = "made-up-webhook-secret";
const RUN = randomUUID().slice(0, 8);
const NEW = `pri_new_${RUN}`;
const OLD = `pri_old_${RUN}`;
const app = Fastify();
const users: string[] = [];
const events: string[] = [];

const price = (cents: number) => ({
  unit_price: { amount: String(cents), currency_code: "USD" },
  billing_cycle: { interval: "month", frequency: 1 },
  trial_period: null,
  tax_mode: "internal",
  status: "active",
});
let paddle: () => { status: number; body: unknown };

async function buyer() {
  const user = await prisma.user.create({
    data: { email: `${randomUUID()}@buyer.example`, emailVerified: true },
  });
  users.push(user.id);
  const token = signToken({ userId: user.id, email: user.email });
  await registerDevice(user.id, token, {});
  return { id: user.id, sub: `sub_${user.id}`, auth: { authorization: `Bearer ${token}` } };
}
type Buyer = Awaited<ReturnType<typeof buyer>>;

const checkout = (who: Buyer, priceCents?: number) =>
  app.inject({
    method: "POST",
    url: "/api/billing/checkout",
    headers: who.auth,
    payload: { plan: "PRO", priceCents },
  });
const status = async (who: Buyer) =>
  (await app.inject({ url: "/api/billing/status", headers: who.auth })).json();

async function paddleSays(type: string, data: Record<string, unknown>) {
  const id = `evt_${randomUUID()}`;
  events.push(id);
  const body = JSON.stringify({
    event_id: id,
    event_type: type,
    occurred_at: new Date().toISOString(),
    data,
  });
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", SECRET).update(`${ts}:${body}`).digest("hex");
  const res = await app.inject({
    method: "POST",
    url: "/api/webhook/paddle",
    headers: { "content-type": "application/json", "paddle-signature": `ts=${ts};h1=${h1}` },
    body,
  });
  expect(res.statusCode).toBe(200);
}
const subscription = (who: Buyer, priceId: string, more: Record<string, unknown> = {}) => ({
  id: who.sub,
  status: "active",
  customer_id: `ctm_${who.id}`,
  custom_data: { userId: who.id },
  items: [{ price: { id: priceId }, quantity: 1 }],
  next_billed_at: "2027-02-01T00:00:00Z",
  ...more,
});
const plan = async (who: Buyer) =>
  (await prisma.user.findUniqueOrThrow({ where: { id: who.id } })).plan;

const pg = url ? it : it.skip;

beforeAll(async () => {
  registerJsonBodyParser(app);
  await app.register(billingRoutes, { prefix: "/api/billing" });
  await app.register(webhookRoutes, { prefix: "/api/webhook" });
});
beforeEach(() => {
  captureError.mockClear();
  vi.stubEnv("PADDLE_API_KEY", "made-up-key");
  vi.stubEnv("PADDLE_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("PADDLE_PRO_PRICE_ID", NEW);
  vi.stubEnv("PADDLE_PRO_PRICE_IDS_OLD", OLD);
  paddle = () => ({
    status: 201,
    body: { data: { items: [{ price: price(1999) }], checkout: { url: "https://x.test/pay" } } },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      const { status: code, body } = paddle();
      return new Response(JSON.stringify(body), { status: code });
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(async () => {
  if (url) {
    await prisma.webhookEvent.deleteMany({
      where: { id: { in: [...events, ...users.map((id) => `welcome:sub_${id}`)] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: users } } });
  }
  await app.close();
  await prisma.$disconnect();
});

pg("goes from Free to Pro, keeps Pro through a cancel and a refund, and ends as Free", async () => {
  const who = await buyer();
  const opened = await checkout(who, 1999);
  expect(opened.statusCode).toBe(200);
  expect(opened.json()).toEqual({ url: "https://x.test/pay", priceCents: 1999 });
  expect(await plan(who)).toBe("FREE");

  await paddleSays("subscription.activated", subscription(who, NEW));
  expect(await status(who)).toMatchObject({
    plan: "PRO",
    subscriptionStatus: "active",
    renewsAt: "2027-02-01T00:00:00.000Z",
    cancelAt: null,
    aiAllowance: null,
  });
  // Paid once: no second checkout.
  expect((await checkout(who, 1999)).json().code).toBe("ALREADY_SUBSCRIBED");

  const end = "2027-02-01T00:00:00Z";
  await paddleSays(
    "subscription.updated",
    subscription(who, NEW, {
      next_billed_at: null,
      scheduled_change: { action: "cancel", effective_at: end },
    }),
  );
  expect(await status(who)).toMatchObject({
    plan: "PRO",
    renewsAt: null,
    cancelAt: "2027-02-01T00:00:00.000Z",
  });

  // A refund alone is about money, not about the plan: the cancel ends that.
  await paddleSays("adjustment.created", {
    id: `adj_${who.id}`,
    status: "approved",
    customer_id: `ctm_${who.id}`,
    subscription_id: who.sub,
  });
  expect(await plan(who)).toBe("PRO");

  await paddleSays("subscription.canceled", subscription(who, NEW, { status: "canceled" }));
  expect(await status(who)).toMatchObject({ plan: "FREE", subscriptionStatus: "canceled" });
  expect((await checkout(who, 1999)).statusCode).toBe(200);
  expect(captureError).not.toHaveBeenCalled();
});

pg("keeps whoever pays the former price on Pro, also when that id is forgotten", async () => {
  const who = await buyer();
  await paddleSays("subscription.activated", subscription(who, OLD));
  expect(await plan(who)).toBe("PRO");
  vi.stubEnv("PADDLE_PRO_PRICE_IDS_OLD", "");
  await paddleSays("subscription.updated", subscription(who, OLD));
  expect(await plan(who)).toBe("PRO");
  expect(captureError).not.toHaveBeenCalled();
  await paddleSays("subscription.canceled", subscription(who, OLD, { status: "canceled" }));
  expect(await plan(who)).toBe("FREE");
});

pg("neither gives nor takes Pro for a price Klorn does not sell, and reports it", async () => {
  const free = await buyer();
  await paddleSays("subscription.activated", subscription(free, "pri_other"));
  expect(await plan(free)).toBe("FREE");
  const pro = await buyer();
  await paddleSays("subscription.activated", subscription(pro, NEW));
  await paddleSays("subscription.canceled", {
    ...subscription(pro, "pri_other", { status: "canceled" }),
    id: `sub_other_${pro.id}`,
  });
  expect(await plan(pro)).toBe("PRO");
  expect(captureError).toHaveBeenCalledTimes(2);
});

pg("sells nothing while page, server and Paddle do not name the same price", async () => {
  const who = await buyer();
  const later = { code: "CHECKOUT_NOT_READY" };
  // The former page with the new server, which promised seven free days.
  expect((await checkout(who)).json()).toMatchObject(later);
  expect((await checkout(who, 2999)).json()).toMatchObject(later);
  expect(fetch).not.toHaveBeenCalled();
  // The new page and server with the former price id, archived or not.
  paddle = () => ({
    status: 201,
    body: { data: { items: [{ price: price(2999) }], checkout: { url: "https://x.test/pay" } } },
  });
  expect((await checkout(who, 1999)).json()).toMatchObject(later);
  paddle = () => ({ status: 400, body: { error: { code: "transaction_price_not_active" } } });
  const archived = await checkout(who, 1999);
  expect(archived.statusCode).toBe(503);
  expect(archived.json()).toMatchObject(later);
});
