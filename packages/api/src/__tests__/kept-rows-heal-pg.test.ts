/**
 * What a release that does not know the kept coupons and bills leaves behind
 * (mail/kept-rows-heal.ts), on a real Postgres: mails deleted or reported and
 * workspaces reset while it ran, with the rows still there.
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

import { prisma } from "../db.js";
import { healKeptRows } from "../mail/kept-rows-heal.js";
import {
  startModelReadRetention,
  stopModelReadRetention,
} from "../mail/quote-request-read-retention.js";

const HOUR_MS = 3_600_000;
const DONE_AT = new Date("2026-12-30T05:00:00Z");
const MARK = /^fp:[0-9a-f]{32}$/;

describe.skipIf(!PG_URL)("kept rows after a way back to the release before", () => {
  const users: string[] = [];
  let user = "";

  const person = async () => {
    const id = randomUUID();
    users.push(id);
    await prisma.user.create({ data: { id, email: `${id}@example.test` } });
    return id;
  };
  beforeEach(async () => {
    if (PG_URL) user = await person();
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: users } } });
    await prisma.$disconnect();
  });

  /** A coupon and a bill of one mail that is not in Klorn any more. */
  const keepBoth = async (over: { closedAt?: Date; createdAt?: Date } = {}, userId = user) => {
    const emailId = randomUUID();
    const from = { address: "help@northwind.example", sender: "Northwind" };
    const base = { userId, emailId, ...from, ...over };
    const code = { kind: "coupon", percent: 15, code: "SORRY15", lastDay: "2031-01-31" };
    await prisma.keptCoupon.create({ data: { ...base, ...code } });
    const amounts = { currency: "USD", amount: 90, previous: 40, lastMonth: true };
    await prisma.keptBill.create({ data: { ...base, ...amounts } });
    return emailId;
  };
  const mailHere = (id: string) =>
    prisma.emailMessage.create({
      data: {
        id,
        userId: user,
        gmailId: `g-${id}`,
        from: "Northwind <help@northwind.example>",
        to: "me@example.test",
        subject: "x",
        labels: ["INBOX"],
        receivedAt: new Date(),
      },
    });
  /** The mail's line in the ledger, as every release writes it. */
  const ledger = (emailId: string, action: string, source = "UI", status = "DONE") =>
    prisma.mailActionBatch.create({
      data: {
        userId: user,
        action,
        source,
        status: "DONE",
        requested: 1,
        undoExpiresAt: new Date(),
        items: {
          create: { userId: user, emailId, providerMessageId: "g", provider: "GOOGLE", status },
        },
      },
    });
  /** What the single delete leaves, and the single archive just the same. */
  const stamp = (emailId: string, over: Record<string, unknown> = { archivedAt: new Date() }) =>
    prisma.decisionLabel.create({
      data: {
        userId: user,
        source: "EMAIL",
        sourceId: emailId,
        shownTier: "QUEUE",
        features: {},
        ...over,
      },
    });
  const left = async (emailId: string) => {
    const where = { emailId };
    const coupon = await prisma.keptCoupon.findFirst({ where });
    const bill = await prisma.keptBill.findFirst({ where });
    return [coupon && [coupon.code, coupon.sender], bill && [Number(bill.amount), bill.sender]];
  };
  const WHOLE = [
    ["SORRY15", "Northwind"],
    [90, "Northwind"],
  ];
  const GONE = [null, null];
  const EMPTIED = [
    [expect.stringMatching(MARK), ""],
    [0, ""],
  ];

  it.each([
    ["trash", "UI", "DONE", GONE, EMPTIED],
    ["spam", "TELEGRAM", "DONE", GONE, EMPTIED],
    ["trash", "BLOCK", "DONE", GONE, EMPTIED],
    ["trash", "UI", "UNDO_FAILED", GONE, EMPTIED],
    ["trash", "UI", "UNDONE", WHOLE, WHOLE],
    ["trash", "UI", "FAILED", WHOLE, WHOLE],
    ["trash", "AUTOMATION", "DONE", WHOLE, WHOLE],
    ["archive", "UI", "DONE", WHOLE, WHOLE],
  ])("%s by %s, %s", async (action, source, status, open, done) => {
    const ids = [await keepBoth(), await keepBoth({ closedAt: DONE_AT })];
    for (const id of ids) await ledger(id, action, source, status);
    // The second time nothing is left to do.
    for (let run = 0; run < 2; run++) {
      await healKeptRows();
      expect([await left(ids[0]), await left(ids[1])]).toEqual([open, done]);
    }
  });

  it("a mail that is here keeps its rows, and a missing mail alone proves nothing", async () => {
    const here = await keepBoth();
    await mailHere(here);
    await ledger(here, "trash");
    const missing = [await keepBoth(), await keepBoth({ closedAt: DONE_AT })];
    await healKeptRows();
    for (const id of [here, ...missing]) expect(await left(id)).toEqual(WHOLE);
  });

  it("another user's line in the ledger proves nothing", async () => {
    const mine = user;
    const id = await keepBoth();
    user = await person();
    await ledger(id, "trash");
    await healKeptRows();
    expect(await prisma.keptCoupon.count({ where: { userId: mine } })).toBe(1);
  });

  it("a single delete or archive: what is done is emptied, what is open stays", async () => {
    const open = await keepBoth();
    const done = await keepBoth({ closedAt: DONE_AT });
    const elsewhere = await keepBoth({ closedAt: DONE_AT });
    const archived = await keepBoth({ closedAt: DONE_AT });
    for (const id of [open, done, archived]) await stamp(id);
    // Moved in Gmail itself; and an archive the ledger names.
    await stamp(elsewhere, { providerArchivedAt: new Date() });
    await ledger(archived, "archive");
    await healKeptRows();
    expect(await left(open)).toEqual(WHOLE);
    expect(await left(done)).toEqual(EMPTIED);
    expect(await left(elsewhere)).toEqual(WHOLE);
    expect(await left(archived)).toEqual(WHOLE);
  });

  it("a reset takes every row from before it, and none from after it or of others", async () => {
    const purgedAt = new Date(Date.now() - HOUR_MS);
    const before = { createdAt: new Date(purgedAt.getTime() - HOUR_MS) };
    const old = [await keepBoth(before), await keepBoth({ ...before, closedAt: DONE_AT })];
    await mailHere(old[0]);
    const since = await keepBoth();
    const other = await keepBoth(before, await person());
    const pending = await person();
    const waiting = await keepBoth(before, pending);
    // The fence refuses inserts once a wipe is on record, so it comes last.
    const wiped = { requestedAt: purgedAt, purgedAt, fenceUntil: purgedAt };
    await prisma.dataWipe.create({ data: { userId: user, ...wiped } });
    // Still to be purged: privacy/data-wipe-sweep.ts does it.
    await prisma.dataWipe.create({ data: { userId: pending, requestedAt: purgedAt } });
    await healKeptRows();
    for (const id of old) expect(await left(id)).toEqual(GONE);
    for (const id of [since, other, waiting]) expect(await left(id)).toEqual(WHOLE);
  });

  it("goes through more rows than one page holds", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await keepBoth(i % 2 ? { closedAt: DONE_AT } : {}));
    for (const id of ids.slice(1)) await ledger(id, "spam");
    await healKeptRows(2);
    expect(await left(ids[0])).toEqual(WHOLE);
    for (const [i, id] of ids.entries())
      if (i > 0) expect(await left(id)).toEqual(i % 2 ? EMPTIED : GONE);
  });

  it("runs by itself in the daily clean-up, some minutes after the start", async () => {
    const id = await keepBoth();
    await ledger(id, "trash");
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    try {
      startModelReadRetention();
      vi.advanceTimersByTime(60_000);
      expect(await left(id)).toEqual(WHOLE);
      vi.advanceTimersByTime(15 * 60_000);
    } finally {
      stopModelReadRetention();
      vi.useRealTimers();
    }
    await vi.waitFor(async () => expect(await left(id)).toEqual(GONE), 10_000);
  });
});
