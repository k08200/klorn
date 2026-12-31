/**
 * Real-Postgres proof of "Clear all advertising" (mail/clear-ads.ts) through its
 * routes: what counts as advertising, what is never taken, what the user leaves
 * out, the unsubscribe, one weekly tidy-up for both on Free, and the undo. The
 * provider and the unsubscribe POST are faked.
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { createHash, randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  process.env.PAYWALL_ENABLED = "true";
  return value;
});
const fake = vi.hoisted(() => ({ steps: [] as string[], posts: [] as string[] }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../mail/mail-action-runners.js", async (original) => ({
  ...(await original<typeof import("../mail/mail-action-runners.js")>()),
  runProviderStep: async (_user: string, step: string, targets: { emailId: string }[]) => {
    fake.steps.push(step);
    return new Map(targets.map((target) => [target.emailId, { ok: true }]));
  },
}));
vi.mock("../mail/list-unsubscribe.js", async (original) => ({
  ...(await original<typeof import("../mail/list-unsubscribe.js")>()),
  executeOneClickUnsubscribe: async (target: string) => {
    fake.posts.push(target);
    return target.includes("broken") ? { ok: false, reason: "request-error" } : { ok: true };
  },
}));

import type { AdsPlan } from "@klorn/contract";
import { signToken } from "../auth.js";
import { prisma } from "../db.js";
import { emailActionRoutes } from "../routes/email-actions.js";

const describePg = url ? describe : describe.skip;
const created: string[] = [];
const tokens = new Map<string, string>();
const FACTS = {
  asks: [],
  addressedTo: "bulk",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: [],
  kind: "promotion",
  ambiguous: false,
};

async function newUser(plan: "FREE" | "PRO" = "PRO"): Promise<string> {
  const email = `ads-${randomUUID()}@test.local`;
  const user = await prisma.user.create({ data: { email, plan } });
  created.push(user.id);
  const token = signToken({ userId: user.id, email });
  tokens.set(user.id, token);
  await prisma.device.create({
    data: { userId: user.id, tokenHash: createHash("sha256").update(token).digest("hex") },
  });
  return user.id;
}

interface Over {
  subject?: string;
  labels?: string[];
  tier?: string;
  facts?: Record<string, unknown> | null;
  oneClick?: string;
  data?: Record<string, unknown>;
}

async function mail(userId: string, sender: string, over: Over = {}): Promise<string> {
  const at = new Date(Date.now() - 40 * 86_400_000);
  const { id } = await prisma.emailMessage.create({
    data: {
      userId,
      gmailId: `gm-${randomUUID()}`,
      threadId: `t-${randomUUID()}`,
      hasListHeader: true,
      from: `Shop <${sender}>`,
      fromAddress: sender,
      to: "me@test.local",
      subject: over.subject ?? "Winter sale",
      labels: over.labels ?? ["INBOX", "CATEGORY_PROMOTIONS"],
      isRead: true,
      receivedAt: at,
      ...(over.oneClick
        ? { listUnsubscribeUrl: over.oneClick, listUnsubscribeOneClick: true }
        : {}),
      ...over.data,
    },
  });
  await prisma.attentionItem.create({
    data: {
      userId,
      source: "EMAIL",
      sourceId: id,
      type: "REPLY_NEEDED",
      title: "x",
      tier: over.tier ?? "SILENT",
    },
  });
  if (over.facts !== null) {
    await prisma.attentionFacts.create({
      data: {
        userId,
        source: "EMAIL",
        sourceId: id,
        factsVersion: 1,
        factsSource: "llm",
        extractedAt: at,
        facts: { ...FACTS, ...over.facts },
        certainFields: [],
        evidenceCheck: { checked: 0, dropped: [] },
        issues: [],
        escalateReasons: [],
      },
    });
  }
  return id;
}

async function call(userId: string, method: "GET" | "POST", path: string, payload?: object) {
  const app = Fastify();
  await app.register(emailActionRoutes, { prefix: "/api/email/actions" });
  const res = await app.inject({
    method,
    url: `/api/email/actions${path}`,
    headers: { authorization: `Bearer ${tokens.get(userId)}` },
    ...(payload ? { payload } : {}),
  });
  await app.close();
  return { status: res.statusCode, body: res.json() };
}

const planFor = async (userId: string): Promise<AdsPlan> =>
  (await call(userId, "POST", "/ads/plan", {})).body.data;
const clear = (userId: string, plan: AdsPlan, choice: object = {}) =>
  call(userId, "POST", "/ads/clear", {
    planId: plan.planId,
    idsHash: plan.idsHash,
    leaveOut: [],
    unsubscribe: false,
    ...choice,
  });
const left = async (userId: string) =>
  (await prisma.emailMessage.findMany({ where: { userId } })).map((row) => row.id).sort();

beforeEach(() => {
  fake.steps.length = 0;
  fake.posts.length = 0;
  for (const flag of [
    "PLANS_V2_ENABLED",
    "MAIL_CLEANUP_ENABLED",
    "BULK_UNSUBSCRIBE_ENABLED",
    "LIST_UNSUBSCRIBE_ALL_PROVIDERS",
  ])
    vi.stubEnv(flag, "true");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (url) await prisma.user.deleteMany({ where: { id: { in: created } } });
});

describePg("Clear all advertising on Postgres", () => {
  it("takes advertising of any age, read or not, and nothing else", async () => {
    const userId = await newUser();
    await mail(userId, "deals@a.example");
    await mail(userId, "ad@b.example", { subject: "(광고) 겨울 세일", labels: ["INBOX"] });
    await mail(userId, "nofacts@c.example", { facts: null });
    const coupon = await mail(userId, "coupon@shop.example");
    const bill = await mail(userId, "bill@shop.example");
    const answered = await mail(userId, "known@shop.example");
    const wroteTo = await mail(userId, "wrote@shop.example");
    const stays = [
      coupon,
      bill,
      answered,
      wroteTo,
      await mail(userId, "known@shop.example", { data: { repliedAt: new Date() } }),
      await mail(userId, "deals@d.example", { tier: "QUEUE" }),
      await mail(userId, "deals@e.example", { data: { isStarred: true } }),
      await mail(userId, "deals@f.example", { subject: "Your order has shipped" }),
      await mail(userId, "deals@g.example", { subject: "Your verification code is 123456" }),
      await mail(userId, "deals@h.example", { subject: "Your invoice for December" }),
      await mail(userId, "deals@i.example", { facts: { kind: "newsletter" } }),
      await mail(userId, "person@j.example", { facts: { addressedTo: "me_direct" } }),
      await mail(userId, "deals@k.example", { labels: ["CATEGORY_PROMOTIONS", "SPAM"] }),
      await mail(userId, "list@l.example", { labels: ["INBOX"], facts: null }),
    ].sort();
    await prisma.keptCoupon.create({
      data: {
        userId,
        emailId: coupon,
        address: "coupon@shop.example",
        sender: "S",
        kind: "coupon",
      },
    });
    await prisma.keptBill.create({
      data: {
        userId,
        emailId: bill,
        sender: "S",
        currency: "USD",
        amount: 9,
        previous: 5,
        lastMonth: true,
      },
    });
    await prisma.sentMessage.create({
      data: {
        userId,
        inbox: "primary",
        gmailId: `sent-${randomUUID()}`,
        to: "Wrote <wrote@shop.example>",
        subject: "Hi",
        sentAt: new Date(),
      },
    });

    const found = await call(userId, "GET", "/ads");
    expect(found.body.data).toEqual({ count: 3, senders: 3, more: false });
    const plan = await planFor(userId);
    expect(plan.senders.map((one) => one.address).sort()).toEqual([
      "ad@b.example",
      "deals@a.example",
      "nofacts@c.example",
    ]);
    const done = await clear(userId, plan);
    expect(done).toMatchObject({ status: 200, body: { data: { status: "DONE", succeeded: 3 } } });
    expect(fake.steps).toEqual(["archive"]);
    expect(await left(userId)).toEqual(stays);
    expect((await call(userId, "GET", "/ads")).body.data.count).toBe(0);

    // The archive is an ordinary batch: listed, and undoable.
    const undo = await call(userId, "POST", `/${done.body.data.batchId}/undo`);
    expect(undo.body).toMatchObject({ success: true, data: { restored: 3 } });
  });

  it("leaves out the senders taken out, and what changed since the user looked", async () => {
    const userId = await newUser();
    const kept = await mail(userId, "keep@a.example");
    const starred = await mail(userId, "deals@b.example");
    await mail(userId, "deals@b.example");
    const plan = await planFor(userId);
    const late = await mail(userId, "deals@b.example");
    await prisma.emailMessage.update({ where: { id: starred }, data: { isStarred: true } });
    const done = await clear(userId, plan, { leaveOut: ["keep@a.example"] });
    expect(done.body.data.succeeded).toBe(1);
    expect(await left(userId)).toEqual([kept, starred, late].sort());
  });

  it("unsubscribes only when asked, only by one click, and only once", async () => {
    const userId = await newUser();
    await mail(userId, "one@a.example", { oneClick: "https://a.example/u" });
    await mail(userId, "broken@b.example", { oneClick: "https://broken.example/u" });
    await mail(userId, "mailto@c.example", {
      data: { listUnsubscribeMailto: "mailto:off@c.example" },
    });
    const plan = await planFor(userId);
    expect(plan.senders.filter((one) => one.unsubscribable)).toHaveLength(2);
    const done = await clear(userId, plan, { unsubscribe: true });
    expect(done.body.data).toMatchObject({ succeeded: 3, unsubscribed: 1, unsubscribeFailed: 1 });
    expect(fake.posts.sort()).toEqual(["https://a.example/u", "https://broken.example/u"]);
    expect((await clear(userId, plan, { unsubscribe: true })).body.code).toBe("PLAN_USED");
    expect(fake.posts).toHaveLength(2);

    const second = await newUser();
    await mail(second, "one@a.example", { oneClick: "https://a.example/u" });
    await clear(second, await planFor(second));
    expect(fake.posts).toHaveLength(2);
  });

  it("is one weekly tidy-up on Free, the unsubscribe included, and says so when it is used", async () => {
    const userId = await newUser("FREE");
    for (let i = 0; i < 12; i += 1) {
      await mail(userId, `deals@s${i}.example`, { oneClick: `https://s${i}.example/u` });
    }
    const done = await clear(userId, await planFor(userId), { unsubscribe: true });
    expect(done.body.data).toMatchObject({ succeeded: 12, unsubscribed: 12 });
    expect(await prisma.weeklyTaste.findMany({ where: { userId } })).toMatchObject([
      { kind: "bulk", used: 1 },
    ]);
    for (let i = 0; i < 12; i += 1) await mail(userId, `deals@s${i}.example`);
    const refused = await clear(userId, await planFor(userId));
    expect(refused).toMatchObject({ status: 403, body: { code: "WEEKLY_TASTE_USED" } });
    expect(await left(userId)).toHaveLength(12);
  });

  it("belongs to its user, and is not there while the new plans are off", async () => {
    const owner = await newUser();
    await mail(owner, "deals@a.example");
    const plan = await planFor(owner);
    const other = await newUser();
    expect((await clear(other, plan)).status).toBe(404);
    expect((await call(other, "GET", "/ads?account=nope")).status).toBe(404);
    vi.stubEnv("PLANS_V2_ENABLED", "false");
    expect((await call(owner, "GET", "/ads")).status).toBe(404);
    expect((await clear(owner, plan)).status).toBe(404);
    expect(await left(owner)).toHaveLength(1);
  });

  it("never runs a plan that is not about advertising", async () => {
    const userId = await newUser();
    await mail(userId, "deals@a.example");
    const other = await call(userId, "POST", "/plan", {
      action: "archive",
      selector: { from: "deals@a.example" },
    });
    const { planId, idsHash } = other.body.data;
    expect((await clear(userId, { ...other.body.data, planId, idsHash })).status).toBe(404);
  });
});
