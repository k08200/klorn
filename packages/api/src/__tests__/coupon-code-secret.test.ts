/**
 * A coupon's code is money: it is kept in its own column and shown to its owner,
 * and appears in no log line, no Sentry report and no notification, also when the
 * database fails with an error that quotes the row.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const CODE = "SORRY15SECRET";
const sentry = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ status: "sent" })));
const db = vi.hoisted(() => ({
  automationConfig: { findUnique: vi.fn(async () => null) },
  senderBlock: { findMany: vi.fn(async () => []) },
  attentionItem: { findMany: vi.fn(async () => []) },
  attentionFacts: { findMany: vi.fn(async () => []) },
  sentMessage: { findMany: vi.fn(async () => []), findFirst: vi.fn(async () => null) },
  emailMessage: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  notification: { create: vi.fn(async (_args: unknown) => ({ id: "n1" })) },
  keptCoupon: {
    findMany: vi.fn(async (): Promise<unknown[]> => []),
    upsert: vi.fn(async (_args: unknown) => ({})),
    updateMany: vi.fn(async (_args: unknown) => ({ count: 1 })),
  },
}));
vi.mock("../db.js", () => ({ prisma: db, db }));
vi.mock("../sentry.js", () => ({ captureError: sentry }));
vi.mock("../notify/push.js", () => ({ sendPushNotification: push }));

import { keepCouponFrom, sweepCouponReminders } from "../mail/kept-coupons.js";

const NOW = new Date("2026-12-30T03:00:00Z");
const mail = {
  from: "Northwind <help@northwind.example>",
  subject: "Order #48213 arrived late",
  body: `We're sorry for the delay. Please use code ${CODE} for 15% off your next order. It is valid until January 31, 2027.`,
  labels: [],
  accountId: null,
  receivedAt: NOW,
  dmarcPass: true,
};
const row = {
  id: "c1",
  userId: "u1",
  emailId: "m1",
  address: "help@northwind.example",
  linkedInboxAccountId: null,
  sender: "Northwind",
  kind: "coupon",
  percent: 15,
  amount: null,
  currency: null,
  code: CODE,
  lastDay: "2027-01-31",
};
const quoting = () => new Error(`Invalid upsert() invocation: { data: { code: "${CODE}" } }`);

describe("a coupon's code", () => {
  const logs: unknown[][] = [];
  beforeEach(() => {
    vi.stubEnv("COUPON_KEEP_ENABLED", "on");
    logs.length = 0;
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args));
    }
    for (const mock of [sentry, push, db.notification.create]) mock.mockClear();
  });
  /** Errors do not serialize by themselves: their text and their cause count too. */
  const told = (value: unknown): string =>
    JSON.stringify(value, (_key, part) =>
      part instanceof Error ? { text: `${part.message} ${part.stack}`, cause: part.cause } : part,
    ) ?? "";
  const said = () =>
    told([logs, sentry.mock.calls, push.mock.calls, db.notification.create.mock.calls]);

  it("is stored, and only there", async () => {
    expect(await keepCouponFrom("u1", "m1", mail, NOW)).toBe(true);
    expect(told(db.keptCoupon.upsert.mock.calls)).toContain(CODE);
    expect(said()).not.toContain(CODE);
  });

  it("is not in what is reported when keeping it fails", async () => {
    db.keptCoupon.upsert.mockRejectedValueOnce(quoting());
    expect(await keepCouponFrom("u1", "m1", mail, NOW)).toBe(false);
    expect(sentry).toHaveBeenCalled();
    expect(said()).not.toContain(CODE);
  });

  it("is not in the reminder, nor in what is reported when that fails", async () => {
    const due = new Date("2027-01-28T01:00:00Z");
    db.keptCoupon.findMany.mockResolvedValueOnce([row]);
    expect(await sweepCouponReminders(due)).toBe(1);
    expect(push).toHaveBeenCalledTimes(1);
    db.keptCoupon.findMany.mockResolvedValueOnce([row]);
    db.notification.create.mockRejectedValueOnce(quoting());
    expect(await sweepCouponReminders(due)).toBe(0);
    expect(said()).not.toContain(CODE);
  });
});
