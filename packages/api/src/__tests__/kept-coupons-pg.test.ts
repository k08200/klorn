/**
 * Kept coupons (mail/kept-coupons.ts) on a real Postgres: what is kept and what is
 * not, whose it is, one reminder, and nothing left after a data wipe.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const push = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ status: "sent" })));
vi.mock("../notify/push.js", () => ({ sendPushNotification: push }));

import { prisma } from "../db.js";
import {
  type ArrivedCouponMail,
  closeCoupon,
  keepCouponFrom,
  MAX_OPEN_COUPONS,
  openCoupons,
  shopCoupon,
  sweepCouponReminders,
} from "../mail/kept-coupons.js";
import { purgeUserData } from "../purge-user-data.js";

const NOW = new Date("2026-12-30T03:00:00Z");
const mail = (over: Partial<ArrivedCouponMail> = {}): ArrivedCouponMail => ({
  from: "Northwind Support <help@northwind.example>",
  subject: "Order #48213 arrived late",
  body: "We're sorry for the delay. Please use code SORRY15 for 15% off your next order. It is valid until January 31, 2027.",
  labels: ["INBOX"],
  accountId: null,
  receivedAt: NOW,
  hasListUnsubscribe: false,
  dmarcPass: true,
  ...over,
});

describe.skipIf(!PG_URL)("kept coupons", () => {
  const users: string[] = [];
  async function user(): Promise<string> {
    const id = randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    return id;
  }

  beforeEach(() => {
    vi.stubEnv("COUPON_KEEP_ENABLED", "on");
    push.mockClear();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  it("keeps it once, whatever repeats it, and shows it to its owner only", async () => {
    const [mine, other] = [await user(), await user()];
    expect(await keepCouponFrom(mine, "m1", mail(), NOW)).toBe(true);
    expect(await keepCouponFrom(mine, "m1", mail(), NOW)).toBe(false);
    // The shop writes about the same code again.
    expect(await keepCouponFrom(mine, "m2", mail({ subject: "A reminder" }), NOW)).toBe(false);
    const [coupon, ...rest] = await openCoupons(mine, NOW);
    expect(rest).toEqual([]);
    expect(coupon).toMatchObject({
      emailId: "m1",
      sender: "Northwind Support",
      kind: "coupon",
      percent: 15,
      amount: null,
      code: "SORRY15",
      lastDay: "2027-01-31",
    });
    expect(await openCoupons(other, NOW)).toEqual([]);
    expect(await closeCoupon(other, coupon.id, NOW)).toBe(false);
    expect(await closeCoupon(mine, coupon.id, NOW)).toBe(true);
    expect(await openCoupons(mine, NOW)).toEqual([]);
  });

  it.each([
    ["the sender is not proven", mail({ dmarcPass: false })],
    ["the user sent it", mail({ labels: ["SENT"] })],
    [
      "its last day has passed",
      mail({
        receivedAt: new Date("2026-02-01T00:00:00Z"),
        body: mail().body?.replace("2027", "2026") ?? "",
      }),
    ],
  ])("keeps nothing when %s", async (_name, arrived) => {
    const id = await user();
    expect(await keepCouponFrom(id, "m1", arrived, NOW)).toBe(false);
    expect(await prisma.keptCoupon.count({ where: { userId: id } })).toBe(0);
  });

  it("keeps nothing from a blocked sender, while closed, or past the limit", async () => {
    const id = await user();
    await prisma.senderBlock.create({
      data: {
        userId: id,
        scope: "DOMAIN",
        value: "northwind.example",
        mode: "SPAM",
        source: "USER",
      },
    });
    expect(await keepCouponFrom(id, "m1", mail(), NOW)).toBe(false);
    const full = await user();
    await prisma.keptCoupon.createMany({
      data: Array.from({ length: MAX_OPEN_COUPONS }, (_, i) => ({
        userId: full,
        emailId: `x${i}`,
        address: "a@b.example",
        sender: "A",
        kind: "coupon",
        code: `CODE${i}`,
      })),
    });
    expect(await keepCouponFrom(full, "m1", mail(), NOW)).toBe(false);
    vi.stubEnv("COUPON_KEEP_ENABLED", "off");
    expect(await keepCouponFrom(await user(), "m1", mail(), NOW)).toBe(false);
  });

  it("reminds once, in the morning three days before, and not after it is done", async () => {
    const [waiting, done] = [await user(), await user()];
    await keepCouponFrom(waiting, "m1", mail(), NOW);
    await keepCouponFrom(done, "m1", mail(), NOW);
    const [closed] = await openCoupons(done, NOW);
    await closeCoupon(done, closed.id, NOW);
    const mine = () => push.mock.calls.filter(([id]) => id === waiting || id === done);

    // 10:00 in Seoul on 28 January.
    await sweepCouponReminders(new Date("2027-01-28T00:59:00Z"));
    expect(mine()).toEqual([]);
    const due = new Date("2027-01-28T01:00:00Z");
    await Promise.all([sweepCouponReminders(due), sweepCouponReminders(due)]);
    await sweepCouponReminders(new Date("2027-01-29T01:00:00Z"));
    expect(mine()).toHaveLength(1);
    expect(mine()[0]?.[1]).toMatchObject({
      title: "A coupon ends soon",
      body: "Northwind Support · 15% off · until January 31",
      url: "/today",
    });
    expect(await prisma.notification.count({ where: { userId: waiting } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: done } })).toBe(0);
  });

  it("says nothing when the server slept past the last day", async () => {
    const id = await user();
    await keepCouponFrom(id, "m1", mail(), NOW);
    await sweepCouponReminders(new Date("2027-02-02T01:00:00Z"));
    expect(push.mock.calls.filter(([to]) => to === id)).toEqual([]);
  });

  it("without a last day: no reminder, and shown on the shop's next order mail", async () => {
    const id = await user();
    const body = "Thank you. 5 boxes, $205, paid by card. Use SPRING for 10% off next time.";
    const receipt = mail({
      from: "Paperline <receipts@paperline.example>",
      subject: "Receipt for order 5512",
      body,
    });
    expect(await keepCouponFrom(id, "m1", receipt, NOW)).toBe(true);
    expect(await prisma.keptCoupon.findFirst({ where: { userId: id } })).toMatchObject({
      lastDay: null,
      remindAt: null,
    });
    const opened = (over: object = {}) =>
      shopCoupon(id, {
        id: "m2",
        fromAddress: "orders@mail.paperline.example",
        subject: "Your order 5601",
        body: "Thank you for your order.",
        dmarcPass: true,
        ...over,
      });
    expect(await opened()).toMatchObject({ code: "SPRING", percent: 10 });
    expect(await opened({ id: "m1" })).toBeNull();
    expect(await opened({ fromAddress: "orders@other.example" })).toBeNull();
    expect(await opened({ dmarcPass: null })).toBeNull();
    expect(await opened({ subject: "Our holidays", body: "We are closed on Monday." })).toBeNull();
  });

  it("a data wipe takes them", async () => {
    const id = await user();
    await keepCouponFrom(id, "m1", mail(), NOW);
    await prisma.$transaction((tx) => purgeUserData(tx as never, id));
    expect(await prisma.keptCoupon.count({ where: { userId: id } })).toBe(0);
  });
});
