/**
 * Extra usage on a real Postgres (billing/extra-usage.ts, cost-guard.ts): what is
 * credited, what is taken from it, and what it leaves alone.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { createHmac, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  Object.assign(process.env, {
    PAYWALL_ENABLED: "true",
    PLANS_V2_ENABLED: "true",
    EXTRA_USAGE_ENABLED: "true",
    SORTING_SHARE_PERCENT: "20",
    PADDLE_API_KEY: "made-up",
    PADDLE_WEBHOOK_SECRET: "made-up",
    PADDLE_PRO_PRICE_ID: "pri_pro_made_up",
    PADDLE_EXTRA_USAGE_PRICE_ID: "pri_extra_made_up",
  });
  return value;
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { readAiShare } from "../billing/ai-share.js";
import * as guard from "../billing/cost-guard.js";
import { creditExtraUsage } from "../billing/extra-usage.js";
import { PLAN_WEEKLY_CENTS } from "../config.js";
import { prisma } from "../db.js";
import { captureError } from "../sentry.js";

const PRICE = "pri_extra_made_up";
const describePg = url ? describe : describe.skip;

describePg("extra usage", () => {
  const WEEK = PLAN_WEEKLY_CENTS.PRO;
  const ORDINARY = WEEK * 0.8;
  const made: string[] = [];

  async function account(plan: string, extraUsageCents = 0) {
    const user = await prisma.user.create({
      data: { email: `${randomUUID()}@example.com`, plan, extraUsageCents },
    });
    made.push(user.id);
    return user.id;
  }
  const balance = async (id: string) =>
    (await prisma.user.findUniqueOrThrow({ where: { id } })).extraUsageCents;
  const paid = (userId: string, over = {}) => ({
    id: `txn_${randomUUID()}`,
    custom_data: { userId, kind: "extra_usage" },
    items: [{ price: { id: PRICE }, quantity: 1 }],
    ...over,
  });
  const spend = (id: string, cents: number, reserved = false) =>
    guard.recordCostUsage(id, cents, "made-up-model", { reserved });

  beforeEach(() => vi.mocked(captureError).mockClear());
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: made } } });
    await prisma.$disconnect();
  });

  it("credits 5 USD of AI once, however often Paddle says so", async () => {
    const id = await account("PRO");
    const event = paid(id);
    await Promise.all([creditExtraUsage(event), creditExtraUsage(event)]);
    await creditExtraUsage(event);
    expect(await balance(id)).toBe(500);
    await creditExtraUsage(paid(id, { items: [{ price: { id: PRICE }, quantity: 2 }] }));
    expect(await balance(id)).toBe(1500);
  });

  it("ignores a subscription's payment and reports money it cannot credit", async () => {
    const id = await account("PRO");
    await creditExtraUsage({
      id: "txn_sub",
      custom_data: { userId: id },
      items: [{ price: { id: "pri_pro_made_up" } }],
    });
    expect(captureError).not.toHaveBeenCalled();
    await creditExtraUsage(paid(id, { items: [{ price: { id: "pri_other" } }] }));
    await creditExtraUsage(paid(randomUUID()));
    expect(captureError).toHaveBeenCalledTimes(2);
    expect(await balance(id)).toBe(0);
  });

  it("is credited by Paddle's webhook, once", async () => {
    const id = await account("PRO");
    const { webhookRoutes } = await import("../routes/webhook.js");
    const { registerJsonBodyParser } = await import("../json-body-parser.js");
    const app = Fastify();
    registerJsonBodyParser(app);
    await app.register(webhookRoutes, { prefix: "/api/webhook" });
    const body = JSON.stringify({
      event_id: `evt_${randomUUID()}`,
      event_type: "transaction.completed",
      data: paid(id),
    });
    const at = Math.floor(Date.now() / 1000);
    const h1 = createHmac("sha256", "made-up").update(`${at}:${body}`).digest("hex");
    for (let i = 0; i < 2; i++) {
      const res = await app.inject({
        method: "POST",
        url: "/api/webhook/paddle",
        headers: { "content-type": "application/json", "paddle-signature": `ts=${at};h1=${h1}` },
        body,
      });
      expect(res.statusCode).toBe(200);
    }
    await app.close();
    expect(await balance(id)).toBe(500);
    expect((await prisma.user.findUniqueOrThrow({ where: { id } })).plan).toBe("PRO");
  });

  it("is used only past the week's amount, and sorting keeps its share", async () => {
    const id = await account("PRO", 500);
    await spend(id, ORDINARY);
    expect(await balance(id)).toBe(500);
    await spend(id, 300);
    expect(await balance(id)).toBe(200);
    expect((await guard.checkCostGate(id)).allowed).toBe(true);
    const last = await spend(id, 250);
    expect(await balance(id)).toBe(0);
    expect(last?.overCap).toBe(true);
    expect((await guard.checkCostGate(id)).allowed).toBe(false);
  });

  it("lifts the daily brake while something is left", async () => {
    const without = await account("PRO");
    const having = await account("PRO", 500);
    for (const id of [without, having]) await spend(id, ORDINARY - 10);
    expect(await guard.checkCostGate(without)).toMatchObject({ allowed: false, period: "day" });
    expect((await guard.checkCostGate(having)).allowed).toBe(true);
    expect(await balance(having)).toBe(500);
  });

  it("never takes a cent twice when calls end together", async () => {
    const id = await account("PRO", 500);
    await spend(id, ORDINARY);
    await Promise.all(Array.from({ length: 10 }, () => spend(id, 20)));
    const left = await balance(id);
    const [row] = await prisma.llmCostLedger.findMany({ where: { userId: id } });
    expect(left).toBeGreaterThanOrEqual(300);
    expect(row.extraCents).toBe(500 - left);
  });

  it("waits while the account is on Free", async () => {
    const id = await account("FREE", 500);
    await prisma.user.update({ where: { id }, data: { proTrialEndsAt: new Date(0) } });
    await spend(id, PLAN_WEEKLY_CENTS.FREE);
    expect((await guard.checkCostGate(id)).allowed).toBe(false);
    expect(await balance(id)).toBe(500);
  });

  it("is told as a share of the account's own week, and sold to paid plans only", async () => {
    const share = async (plan: string, cents = 0) =>
      (await readAiShare(await account(plan, cents), {}))?.extra;
    expect(await share("PRO", 100)).toEqual({ leftPercent: 50, packPercent: 250, onSale: true });
    expect(await share("MAX")).toEqual({ leftPercent: 0, packPercent: 83, onSale: true });
    expect(await share("FREE")).toBeNull();
  });
});
