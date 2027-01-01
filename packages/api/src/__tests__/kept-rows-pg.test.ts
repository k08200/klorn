/**
 * How long a kept coupon or bill lives (mail/kept-rows.ts, kept-coupons.ts), on a real
 * Postgres: past its last day, done with, its mail marked as fraud or deleted, its sender
 * blocked.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import Fastify from "fastify";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderStep, RunOutcome, RunTarget } from "../mail/mail-action-runners.js";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
const m = vi.hoisted(() => ({
  push: vi.fn(async (..._args: unknown[]) => ({ status: "sent" })),
  trash: vi.fn(async (): Promise<unknown> => ({ success: true })),
  untrash: vi.fn(async (): Promise<unknown> => ({ success: true })),
  fetchMail: vi.fn(),
}));
vi.mock("../notify/push.js", () => ({ sendPushNotification: m.push }));
vi.mock("../mail/mail-action-runners.js", async (original) => ({
  ...(await original<typeof import("../mail/mail-action-runners.js")>()),
  runProviderStep: async (_user: string, _step: ProviderStep, targets: RunTarget[]) =>
    new Map(targets.map((one): [string, RunOutcome] => [one.emailId, { ok: true }])),
}));
vi.mock("../mail/providers/dispatch.js", async (original) => ({
  ...(await original<typeof import("../mail/providers/dispatch.js")>()),
  mailActionsFor: async () => ({ provider: "GOOGLE", trash: m.trash, untrash: m.untrash }),
}));
vi.mock("../mail/gmail-fetch.js", async (original) => ({
  ...(await original<typeof import("../mail/gmail-fetch.js")>()),
  fetchGmailEmailById: m.fetchMail,
}));
let caller = "";
vi.mock("../auth.js", async (original) => ({
  ...(await original<typeof import("../auth.js")>()),
  requireAuth: async () => {},
  getUserId: () => caller,
}));

import { prisma } from "../db.js";
import { whenIdle } from "../handover/running-work.js";
import { closeBill, openBills } from "../mail/kept-bills.js";
import {
  type ArrivedCouponMail,
  closeCoupon,
  keepCouponFrom,
  MAX_OPEN_COUPONS,
  openCoupons,
  settleCoupon,
  shopCoupon,
  sweepCouponReminders,
} from "../mail/kept-coupons.js";
import { undoMailBatch } from "../mail/mail-action-undo.js";
import { executeMailAction } from "../mail/mail-actions.js";
import { mailNotesFor } from "../mail/mail-notes.js";

const NOW = new Date("2026-12-30T03:00:00Z");
const FROM = "Northwind Support <help@northwind.example>";
const BODY =
  "We're sorry for the delay. Please use code SORRY15 for 15% off your next order. It is valid until January 31, 2027.";
const mail = (over: Partial<ArrivedCouponMail> = {}): ArrivedCouponMail => ({
  from: FROM,
  subject: "Order #48213 arrived late",
  body: BODY,
  labels: ["INBOX"],
  accountId: null,
  receivedAt: NOW,
  hasListUnsubscribe: false,
  dmarcPass: true,
  ...over,
});

describe.skipIf(!PG_URL)("a kept row", () => {
  const users: string[] = [];
  let user = "";

  beforeEach(async () => {
    if (!PG_URL) return;
    for (const flag of ["COUPON_KEEP", "BILL_COMPARE"]) vi.stubEnv(`${flag}_ENABLED`, "on");
    vi.stubEnv("VALUE_MODEL_READ_ENABLED", "off");
    user = randomUUID();
    caller = user;
    users.push(user);
    await prisma.user.create({ data: { id: user, email: `${user}@example.test` } });
    m.push.mockClear();
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  const stored = (over: Record<string, unknown> = {}) =>
    prisma.emailMessage.create({
      data: {
        userId: user,
        gmailId: `g-${randomUUID()}`,
        from: FROM,
        fromAddress: "help@northwind.example",
        to: "me@example.test",
        subject: "Order #48213 arrived late",
        body: BODY,
        labels: ["INBOX"],
        receivedAt: NOW,
        dmarcPass: true,
        ...over,
      },
    });
  const keepBill = (emailId: string, over: Record<string, unknown> = {}) =>
    prisma.keptBill.create({
      data: {
        userId: user,
        emailId,
        address: "help@northwind.example",
        sender: "Northwind",
        currency: "USD",
        amount: 90,
        previous: 40,
        lastMonth: true,
        ...over,
      },
    });
  const kept = async () => [
    await prisma.keptCoupon.count({ where: { userId: user } }),
    await prisma.keptBill.count({ where: { userId: user } }),
  ];
  const block = (over: Record<string, unknown> = {}) =>
    prisma.senderBlock.create({
      data: {
        userId: user,
        scope: "SENDER",
        value: "help@northwind.example",
        mode: "SPAM",
        source: "USER",
        ...over,
      },
    });
  const suspect = (emailId: string) =>
    prisma.attentionItem.create({
      data: {
        userId: user,
        source: "EMAIL",
        sourceId: emailId,
        type: "REPLY_NEEDED",
        title: "x",
        v3Decision: { reasons: [{ fact: "risk", params: { risk: "phishing_suspect" } }] },
      },
    });

  describe("past its last day", () => {
    it("takes no place, in the limit or on Home", async () => {
      const row = (i: number, lastDay: string | null) => ({
        userId: user,
        emailId: `x${i}`,
        address: "a@b.example",
        sender: "A",
        kind: "coupon",
        code: `CODE${i}`,
        lastDay,
        createdAt: new Date(NOW.getTime() - i * 1000),
      });
      await prisma.keptCoupon.createMany({
        data: [
          ...Array.from({ length: MAX_OPEN_COUPONS }, (_, i) => row(i, "2026-12-29")),
          row(MAX_OPEN_COUPONS, null),
        ],
      });
      expect((await openCoupons(user, NOW)).map((one) => one.code)).toEqual([
        `CODE${MAX_OPEN_COUPONS}`,
      ]);
      expect(await keepCouponFrom(user, "m1", mail(), NOW)).toBe(true);
      expect(await openCoupons(user, NOW)).toHaveLength(2);
    });
  });

  describe("the user is done with", () => {
    const doneWith = async (arrived = mail()) => {
      expect(await keepCouponFrom(user, "m1", arrived, NOW)).toBe(true);
      const [one] = await openCoupons(user, NOW);
      await closeCoupon(user, one.id, NOW);
    };

    it("stays done when the shop writes again with the same code", async () => {
      await doneWith();
      const again = mail({ from: "Northwind <news@mail.northwind.example>", subject: "Reminder" });
      expect(await keepCouponFrom(user, "m2", again, NOW)).toBe(false);
      expect(await openCoupons(user, NOW)).toEqual([]);
      // Another shop's, another code, and next year's are others.
      const other = mail({ from: "Klee <hi@klee.example>" });
      expect(await keepCouponFrom(user, "m3", other, NOW)).toBe(true);
      const newCode = mail({ body: BODY.replace("SORRY15", "SORRY16") });
      expect(await keepCouponFrom(user, "m4", newCode, NOW)).toBe(true);
      const nextYear = new Date("2027-12-30T03:00:00Z");
      const later = mail({ body: BODY.replace("2027", "2028"), receivedAt: nextYear });
      expect(await keepCouponFrom(user, "m5", later, nextYear)).toBe(true);
    });

    it("without a code, by its worth and last day", async () => {
      const body =
        "We're sorry for the delay. We've added a $10 store credit to your account. It is valid until January 31, 2027.";
      await doneWith(mail({ body }));
      expect(await keepCouponFrom(user, "m2", mail({ body }), NOW)).toBe(false);
      const more = mail({ body: body.replace("$10", "$25") });
      expect(await keepCouponFrom(user, "m3", more, NOW)).toBe(true);
    });
  });

  it("goes when its mail is found marked as fraud, from every place that reads it", async () => {
    const readers: ((id: string) => Promise<unknown>)[] = [
      () => openCoupons(user, NOW),
      () => sweepCouponReminders(new Date("2027-01-28T01:00:00Z")),
      async (id) => {
        await prisma.keptCoupon.updateMany({ where: { emailId: id }, data: { lastDay: null } });
        const order = { subject: "Your order 5601", body: "Thank you for your order." };
        const from = { fromAddress: "help@northwind.example", dmarcPass: true };
        expect(await shopCoupon(user, { id: "other", ...order, ...from })).toBeNull();
      },
    ];
    for (const read of readers) {
      const { id } = await stored();
      expect(await keepCouponFrom(user, id, mail(), NOW)).toBe(true);
      await suspect(id);
      await read(id);
      expect(await prisma.keptCoupon.count({ where: { userId: user } })).toBe(0);
    }
    const { id } = await stored();
    await keepBill(id);
    await suspect(id);
    expect(await openBills(user)).toEqual([]);
    expect(await kept()).toEqual([0, 0]);
    expect(m.push.mock.calls.filter(([to]) => to === user)).toEqual([]);
  });

  it("is not shown or reminded of once its sender is blocked, and is back with the block gone", async () => {
    await keepCouponFrom(user, "m1", mail({ accountId: "work" }), NOW);
    await keepBill("m2", { linkedInboxAccountId: "work" });
    const shown = async () => [
      (await openCoupons(user, NOW)).length,
      (await openBills(user)).length,
    ];
    // A block for another connected account is not for this one.
    const elsewhere = await block({ linkedInboxAccountId: "home" });
    expect(await shown()).toEqual([1, 1]);
    await prisma.senderBlock.delete({ where: { id: elsewhere.id } });
    const { id } = await block({ scope: "DOMAIN", value: "northwind.example" });
    expect(await shown()).toEqual([0, 0]);
    await prisma.senderBlock.delete({ where: { id } });
    expect(await shown()).toEqual([1, 1]);
    await block();
    await sweepCouponReminders(new Date("2027-01-28T01:00:00Z"));
    expect(m.push.mock.calls.filter(([to]) => to === user)).toEqual([]);
    expect(await prisma.notification.count({ where: { userId: user } })).toBe(0);
  });

  it("says whether its mail is still there", async () => {
    const { id } = await stored();
    await keepCouponFrom(user, id, mail(), NOW);
    await keepBill(id);
    const here = async () =>
      [...(await openCoupons(user, NOW)), ...(await openBills(user))].map((row) => row.mailHere);
    expect(await here()).toEqual([true, true]);
    await prisma.emailMessage.delete({ where: { id } });
    expect(await here()).toEqual([false, false]);
  });

  describe("when its mail leaves Klorn", () => {
    /** The body of the kept mail, and whether the user is done with what it gave. */
    const act = async (
      action: "trash" | "spam" | "archive",
      source: "UI" | "AUTOMATION" = "UI",
      { body = BODY, done = false, now = NOW } = {},
    ) => {
      const row = await stored({ body, receivedAt: now });
      await keepCouponFrom(user, row.id, mail({ body, receivedAt: now }), now);
      const bill = await keepBill(row.id);
      if (done) await finish(bill.id, now);
      const result = await executeMailAction({
        userId: user,
        action,
        source,
        emailIds: [row.id],
        explicit: true,
      } as Parameters<typeof executeMailAction>[0]);
      expect(result.succeeded).toBe(1);
      return { row, batchId: result.batchId as string };
    };

    it.each([
      ["trash", "UI", [0, 0]],
      ["spam", "UI", [0, 0]],
      ["archive", "UI", [1, 1]],
      ["trash", "AUTOMATION", [1, 1]],
    ] as const)("%s by %s leaves %j", async (action, source, left) => {
      await act(action, source);
      expect(await kept()).toEqual(left);
    });

    const finish = async (billId: string, now = NOW) => {
      const [coupon] = await openCoupons(user, now);
      await closeCoupon(user, coupon.id, now);
      await closeBill(user, billId);
    };
    const routes = async () => {
      const app = Fastify();
      const { registerEmailMutationsRoutes } = await import("../routes/email-mutations.js");
      await app.register(registerEmailMutationsRoutes, { prefix: "/api/email" });
      return app;
    };
    /** The mail as Gmail gives it back for an undo. */
    const back = (
      row: { gmailId: string; subject: string },
      body: string,
      receivedAt = new Date(),
    ) =>
      m.fetchMail.mockResolvedValue({
        gmailId: row.gmailId,
        threadId: "t",
        from: FROM,
        to: "me@example.test",
        cc: null,
        subject: row.subject,
        snippet: body.slice(0, 80),
        body,
        htmlBody: "",
        labels: ["INBOX"],
        isRead: true,
        isStarred: false,
        receivedAt,
        attachments: [],
        dmarcPass: true,
      });

    it("the single delete takes it too; what is done stays done", async () => {
      const app = await routes();
      for (const answer of [{ success: true }, { error: "Gmail not connected" }]) {
        const { id } = await stored();
        await keepCouponFrom(user, id, mail(), NOW);
        await keepBill(id);
        m.trash.mockResolvedValueOnce(answer);
        const response = await app.inject({ method: "DELETE", url: `/api/email/${id}` });
        expect(response.statusCode).toBe(200);
        expect(await kept()).toEqual([0, 0]);
      }
      const { id } = await stored();
      await keepCouponFrom(user, id, mail(), NOW);
      const bill = await keepBill(id);
      const [coupon] = await openCoupons(user, NOW);
      await closeCoupon(user, coupon.id, NOW);
      await closeBill(user, bill.id);
      await app.inject({ method: "DELETE", url: `/api/email/${id}` });
      expect(await keepCouponFrom(user, "m2", mail(), NOW)).toBe(false);
      await app.close();
    });

    it("takes them with both switches off too: they may be from before", async () => {
      const app = await routes();
      const off = () => {
        for (const flag of ["COUPON_KEEP", "BILL_COMPARE"]) vi.stubEnv(`${flag}_ENABLED`, "off");
      };
      const act = async (id: string, action: "trash" | "spam" | "single") =>
        action === "single"
          ? app.inject({ method: "DELETE", url: `/api/email/${id}` })
          : executeMailAction({
              userId: user,
              action,
              source: "UI",
              emailIds: [id],
              explicit: true,
            });
      for (const action of ["trash", "spam", "single"] as const) {
        for (const flag of ["COUPON_KEEP", "BILL_COMPARE"]) vi.stubEnv(`${flag}_ENABLED`, "on");
        const open = await stored();
        await keepCouponFrom(user, open.id, mail(), NOW);
        await keepBill(open.id);
        off();
        await act(open.id, action);
        expect(await kept()).toEqual([0, 0]);
      }
      vi.stubEnv("COUPON_KEEP_ENABLED", "on");
      const done = await stored();
      await keepCouponFrom(user, done.id, mail(), NOW);
      await finish((await keepBill(done.id)).id);
      off();
      await act(done.id, "trash");
      expect(await prisma.keptCoupon.findMany({ where: { userId: user } })).toMatchObject([
        { code: expect.stringMatching(/^fp:/), sender: "" },
      ]);
      await app.close();
    });

    it("comes back with an undo", async () => {
      const { row, batchId } = await act("trash");
      back(row, BODY.replace("2027", "2031"));
      await undoMailBatch(user, batchId);
      expect(await whenIdle("background", 20_000)).toBe(true);
      expect(await openCoupons(user)).toMatchObject([
        { emailId: row.id, mailHere: true, code: "SORRY15" },
      ]);
    });

    describe("with the user done with it", () => {
      const CREDIT =
        "We're sorry for the delay. We've added a $10 store credit to your account. It is valid until January 31, 2027.";
      const UNDATED = CREDIT.replace(" It is valid until January 31, 2027.", "");
      const PLAIN = /SORRY15|northwind|"(10|15|40|90)"|:(10|15|40|90)[,}]/i;
      const rows = async () => ({
        coupons: await prisma.keptCoupon.findMany({ where: { userId: user } }),
        bills: await prisma.keptBill.findMany({ where: { userId: user } }),
      });
      const given = { trash: "trash", spam: "spam" } as const;

      it.each([
        ["trash", "a code", BODY],
        ["spam", "a code", BODY],
        ["trash", "no code", CREDIT],
        ["spam", "no code", UNDATED],
      ] as const)("%s leaves nothing readable of one with %s", async (action, _what, body) => {
        await act(action, "UI", { body, done: true });
        const left = await rows();
        expect(left.coupons).toMatchObject([
          {
            address: "",
            sender: "",
            kind: "",
            percent: null,
            amount: null,
            currency: null,
            remindAt: null,
            code: expect.stringMatching(/^fp:[0-9a-f]{32}$/),
            // Of a code the day stays: after it the same code is given anew.
            lastDay: body === BODY ? "2027-01-31" : null,
          },
        ]);
        expect(left.bills).toMatchObject([{ address: null, sender: "", currency: "" }]);
        expect(JSON.stringify(left)).not.toMatch(PLAIN);
      });

      it("the single delete leaves nothing readable either, and archiving leaves all", async () => {
        const app = await routes();
        const row = await stored();
        await keepCouponFrom(user, row.id, mail(), NOW);
        await finish((await keepBill(row.id)).id);
        await app.inject({ method: "DELETE", url: `/api/email/${row.id}` });
        expect(JSON.stringify(await rows())).not.toMatch(PLAIN);
        await app.close();
        await prisma.keptCoupon.deleteMany({ where: { userId: user } });
        await act("archive", "UI", { done: true });
        expect((await rows()).coupons).toMatchObject([
          { code: "SORRY15", sender: "Northwind Support" },
        ]);
      });

      it("it does not come back with the shop's next mail, and another one does", async () => {
        await act("trash", "UI", { done: true });
        const again = { from: "Northwind <news@mail.northwind.example>", subject: "Reminder" };
        expect(await keepCouponFrom(user, "m2", mail(again), NOW)).toBe(false);
        const undated = BODY.replace("It is valid until January 31, 2027.", "");
        expect(await keepCouponFrom(user, "m2", mail({ body: undated }), NOW)).toBe(false);
        expect(await openCoupons(user, NOW)).toEqual([]);
        const elsewhere = mail({ from: "Klee <hi@klee.example>" });
        expect(await keepCouponFrom(user, "m3", elsewhere, NOW)).toBe(true);
        const newCode = mail({ body: BODY.replace("SORRY15", "SORRY16") });
        expect(await keepCouponFrom(user, "m4", newCode, NOW)).toBe(true);
        const nextYear = new Date("2027-12-30T03:00:00Z");
        const later = mail({ body: BODY.replace("2027", "2028"), receivedAt: nextYear });
        expect(await keepCouponFrom(user, "m5", later, nextYear)).toBe(true);
      });

      it("without a code, by its worth and last day", async () => {
        await act("spam", "UI", { body: CREDIT, done: true });
        expect(await keepCouponFrom(user, "m2", mail({ body: CREDIT }), NOW)).toBe(false);
        const more = mail({ body: CREDIT.replace("$10", "$25") });
        expect(await keepCouponFrom(user, "m3", more, NOW)).toBe(true);
        const longer = mail({ body: CREDIT.replace("January 31", "February 28") });
        expect(await keepCouponFrom(user, "m4", longer, NOW)).toBe(true);
      });

      it("without either, a mail from before it was done with; a later one is new", async () => {
        await act("trash", "UI", { body: UNDATED, done: true });
        expect(await keepCouponFrom(user, "m2", mail({ body: UNDATED }), NOW)).toBe(false);
        const later = new Date(NOW.getTime() + 86_400_000);
        const next = mail({ body: UNDATED, receivedAt: later });
        expect(await keepCouponFrom(user, "m3", next, later)).toBe(true);
      });

      it("one user's fingerprint is not another's", async () => {
        await act("trash", "UI", { done: true });
        const [first] = (await rows()).coupons;
        user = randomUUID();
        users.push(user);
        await prisma.user.create({ data: { id: user, email: `${user}@example.test` } });
        await act("trash", "UI", { done: true });
        expect((await rows()).coupons[0].code).not.toBe(first.code);
      });

      // An undo reads the mail by the real clock.
      const far = (body: string) => body.replace("2027", "2031");
      const forms = [
        ["a code", far(BODY)],
        ["no code", far(CREDIT)],
        ["neither code nor day", UNDATED],
      ];

      it.each(forms)("an undo of the action does not open one with %s", async (_what, body) => {
        const now = new Date();
        const { row, batchId } = await act("trash", "UI", { body, done: true, now });
        back(row, body, now);
        await undoMailBatch(user, batchId);
        expect(await whenIdle("background", 20_000)).toBe(true);
        expect(await prisma.emailMessage.count({ where: { id: row.id } })).toBe(1);
        expect([await openCoupons(user), await openBills(user)]).toEqual([[], []]);
        // Nor does what the model reads there, or fill it again.
        const read = { kind: "coupon", percent: 20, value: null, code: null } as const;
        const settled = { ...mail({ body, receivedAt: now }), offer: null };
        await settleCoupon(user, row.id, settled, { ...read, lastDay: "2031-02-10" }, now);
        expect(await openCoupons(user)).toEqual([]);
        expect((await rows()).coupons).toMatchObject([{ sender: "", percent: null }]);
      });

      it.each(forms)("nor does one of the single delete, with %s", async (_what, body) => {
        const now = new Date();
        const app = await routes();
        const row = await stored({ body, receivedAt: now });
        await keepCouponFrom(user, row.id, mail({ body, receivedAt: now }), now);
        await finish((await keepBill(row.id)).id, now);
        await app.inject({ method: "DELETE", url: `/api/email/${row.id}` });
        back(row, body, now);
        const url = `/api/email/${row.gmailId}/delete/undo`;
        const undone = await app.inject({ method: "POST", url, payload: {} });
        expect(undone.json()).toMatchObject({ success: true });
        expect(await whenIdle("background", 20_000)).toBe(true);
        expect(undone.json().emailId).not.toBe(row.id);
        expect(await openCoupons(user)).toEqual([]);
        await app.close();
      });
    });
  });

  it("is in the full export, and goes with the workspace reset", async () => {
    await keepCouponFrom(user, "m1", mail(), NOW);
    await keepBill("m1");
    const open = [{ by: "them", what: "the delivery day" }];
    const thread = { create: { userId: user, threadKey: "primary:t1" } };
    await prisma.mailMatter.create({
      data: {
        userId: user,
        state: "waiting",
        source: "model",
        reason: "owed",
        lastEmailId: "m1",
        lastMailAt: NOW,
        open,
        threads: thread,
      },
    });
    await prisma.mailStateLesson.create({
      data: { userId: user, address: "a@example.com", kind: "s79", state: "mine" },
    });
    const app = Fastify();
    const { registerCoreRoutes } = await import("../routes/core.js");
    registerCoreRoutes(app);
    const exported = await app.inject({ method: "GET", url: "/api/user/me/export" });
    expect(exported.json()).toMatchObject({
      keptCoupons: [{ code: "SORRY15", sender: "Northwind Support", lastDay: "2027-01-31" }],
      keptBills: [{ sender: "Northwind", amount: "90", previous: "40" }],
      mailMatters: [{ state: "waiting", open }],
      mailStateLessons: [{ kind: "s79", state: "mine" }],
    });
    const wiped = await app.inject({ method: "DELETE", url: "/api/user/me/data" });
    expect(wiped.statusCode).toBe(204);
    expect(await kept()).toEqual([0, 0]);
    const of = { where: { userId: user } };
    expect(await prisma.mailMatter.count(of)).toBe(0);
    expect(await prisma.mailMatterThread.count(of)).toBe(0);
    expect(await prisma.mailStateLesson.count(of)).toBe(0);
    await app.close();
  });

  it("the lines above an open mail obey that mail's fraud check", async () => {
    const older = await stored({ body: BODY.replace("It is valid until January 31, 2027.", "") });
    const undated = mail({ body: older.body });
    expect(await keepCouponFrom(user, older.id, undated, NOW)).toBe(true);
    const billed = (days: number, total: string) =>
      stored({
        subject: "Your phone bill",
        body: `Total due: $${total}\nThank you for your order.`,
        receivedAt: new Date(NOW.getTime() - days * 86_400_000),
      });
    await billed(61, "40.00");
    await billed(31, "41.00");
    const open = await billed(0, "95.00");
    await keepBill(open.id);
    expect(await mailNotesFor(user, open)).toMatchObject({
      bill: { amount: 95 },
      coupon: { code: "SORRY15" },
    });
    await suspect(open.id);
    expect(await mailNotesFor(user, open)).toEqual({
      emailId: open.id,
      offerCodeTidy: false,
      bill: null,
      coupon: null,
    });
    expect(await kept()).toEqual([1, 0]);
  });
});
