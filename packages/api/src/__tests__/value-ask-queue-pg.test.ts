/**
 * The value question from the arrival of a mail to Home, on a real Postgres, with a
 * made-up model (mail/value-ask-queue.ts): one question per mail, the answer corrects
 * what the rules kept, and no code or mail text goes to the model's provider, a log or
 * the remembered answer.
 *
 * Skipped unless KLORN_TEST_PG_URL points at a database with every migration applied.
 */

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const PG_URL = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});
vi.mock("../llm/llm-credentials.js", () => ({ getUserLlmCredentials: async () => ({}) }));
vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn() }));
/** Users past their share of the minute. */
const busy = vi.hoisted(() => new Set<string>());
vi.mock("../billing/quota-limiter.js", async (original) => {
  const real = await original<typeof import("../billing/quota-limiter.js")>();
  return {
    ...real,
    getUserUsage: (userId: string) => {
      const usage = real.getUserUsage(userId);
      return busy.has(userId) ? { ...usage, rpmUsed: usage.rpmCap } : usage;
    },
  };
});

import { estimatePrebillCents } from "../billing/llm-usage.js";
import { getUserUsage } from "../billing/quota-limiter.js";
import { prisma } from "../db.js";
import { whenIdle } from "../handover/running-work.js";
import { persistGmailEmail } from "../judge/email-firewall.js";
import type { GmailRawEmail } from "../mail/gmail-fetch.js";
import { openBills } from "../mail/kept-bills.js";
import { closeCoupon, openCoupons } from "../mail/kept-coupons.js";
import { VALUE_ASK_EVENT } from "../mail/told-totals.js";
import { valueAskModel } from "../mail/value-ask.js";
import {
  forgetValueAsks,
  MAX_WAITING_PER_USER,
  OUTAGE_REST_MS,
  queueValueAsk,
  resetValueAsks,
  VALUE_ASK_DAILY_CENTS,
  valueAsksDone,
} from "../mail/value-ask-queue.js";

const DAY = 86_400_000;
const NOW = Date.now();
const CODE = "TIDE-7K2M-4418";

describe.skipIf(!PG_URL)("the value question", () => {
  let user = "";
  let uid = 0;
  const asked: string[] = [];
  const logs: unknown[][] = [];
  let answer: (prompt: string) => unknown = () => ({ gift: null, bill: null });

  const options: Record<string, unknown>[] = [];
  const model = async (
    params: { messages: { content: unknown }[] },
    given: Record<string, unknown>,
  ) => {
    options.push(given);
    const prompt = String(params.messages[1].content);
    asked.push(prompt);
    return { choices: [{ message: { content: JSON.stringify(answer(prompt)) } }] };
  };

  async function arrive(
    mail: Partial<GmailRawEmail> & { body: string; subject: string },
    days = 0,
  ) {
    uid += 1;
    const { emailId } = await persistGmailEmail(user, {
      gmailId: `g-${user}-${uid}`,
      threadId: `t-${uid}`,
      from: "Tidewater <hello@tidewater.example>",
      to: "me@example.test",
      cc: null,
      snippet: mail.body.slice(0, 80),
      htmlBody: "",
      labels: ["INBOX"],
      isRead: false,
      receivedAt: new Date(NOW - days * DAY),
      attachments: [],
      dmarcPass: true,
      ...mail,
    } as unknown as GmailRawEmail);
    // The keepers and the question start detached.
    expect(await whenIdle("background", 20_000)).toBe(true);
    await valueAsksDone();
    return emailId;
  }
  const answers = () =>
    prisma.analyticsEvent.findMany({ where: { userId: user, event: VALUE_ASK_EVENT } });

  /** A gift in words no rule knows. */
  const wash = {
    subject: "About Tuesday",
    body: `The dryer let you down twice. Bring the duvet back and we will wash it, nothing to pay: say ${CODE} at the counter, any day up to 28 February 2031.`,
  };
  const washed = {
    gift: {
      kind: "coupon",
      words: "wash it, nothing to pay",
      worth: null,
      until: "up to 28 February 2031",
      code: 1,
    },
    bill: null,
  };

  beforeAll(() => {
    if (!PG_URL) return;
    for (const level of ["log", "info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void logs.push(args));
    }
  });
  beforeEach(async () => {
    if (!PG_URL) return;
    for (const flag of ["COUPON_KEEP", "BILL_COMPARE", "VALUE_MODEL_READ"]) {
      vi.stubEnv(`${flag}_ENABLED`, "on");
    }
    user = randomUUID();
    await prisma.user.create({ data: { id: user, email: `${user}@example.test` } });
    asked.length = 0;
    answer = () => ({ gift: null, bill: null });
    resetValueAsks(model as never, 5);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    if (PG_URL) await prisma.user.deleteMany({ where: { id: user } });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await prisma.$disconnect();
  });

  it("finds a gift no rule knows, asking once and sending no code", async () => {
    answer = () => washed;
    const emailId = await arrive(wash);
    expect(await openCoupons(user)).toMatchObject([
      { emailId, kind: "coupon", code: CODE, lastDay: "2031-02-28", percent: null, amount: null },
    ]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("[CODE 1]");
    const rows = await answers();
    expect(rows).toHaveLength(1);
    const told = JSON.stringify([asked, logs, rows]);
    expect(told).not.toContain(CODE);
    expect(JSON.stringify(rows)).not.toMatch(/wash|February|Tidewater/i);
  });

  it("takes away what the rules kept and the model does not bear out, but not what is done", async () => {
    const mail = {
      subject: "Sorry about your order",
      body: "We're sorry for the delay. Please use code SORRY-15-AB for 15% off your next order. It is valid until January 31, 2031.",
    };
    const dayKey = new Date().toISOString().slice(0, 10);
    await prisma.llmCostLedger.create({ data: { userId: user, dayKey, cents: 100_000 } });
    await arrive(mail);
    // Allowance used up: the rules' answer stands, and nothing was asked.
    const [kept] = await openCoupons(user);
    expect(kept).toMatchObject({ percent: 15, code: "SORRY-15-AB" });
    expect(asked).toHaveLength(0);
    await closeCoupon(user, kept.id);
    await prisma.llmCostLedger.deleteMany({ where: { userId: user } });
    await arrive(mail);
    expect(asked).toHaveLength(1);
    expect(await openCoupons(user)).toEqual([]);
    expect(await prisma.keptCoupon.count({ where: { userId: user } })).toBe(1);
  });

  it("asks nothing with the switch off, for a mail without a word of it, or an unproven sender", async () => {
    answer = () => washed;
    await arrive({ subject: "Lunch", body: "See you at noon by the river." });
    await arrive({ ...wash, dmarcPass: null } as never);
    vi.stubEnv("VALUE_MODEL_READ_ENABLED", "off");
    await arrive(wash);
    expect(asked).toEqual([]);
    expect(await openCoupons(user)).toEqual([]);
  });

  it("keeps nothing of a suspected fraud, also when the suspicion comes later", async () => {
    answer = () => washed;
    const emailId = await arrive(wash);
    expect(await openCoupons(user)).toHaveLength(1);
    const mark = (sourceId: string) =>
      prisma.attentionItem.updateMany({
        where: { userId: user, sourceId },
        data: { v3Decision: { reasons: [{ fact: "risk", params: { risk: "phishing_suspect" } }] } },
      });
    expect((await mark(emailId)).count).toBe(1);
    expect(await openCoupons(user)).toEqual([]);

    // Known before the answer is used: not even written.
    await prisma.keptCoupon.deleteMany({ where: { userId: user } });
    const mail = await prisma.emailMessage.findUniqueOrThrow({ where: { id: emailId } });
    asked.length = 0;
    const again = { ...mail, html: null, hasListUnsubscribe: false };
    expect(queueValueAsk(user, again)).toBe(true);
    await valueAsksDone();
    expect(asked).toEqual([]);
    expect(await prisma.keptCoupon.count({ where: { userId: user } })).toBe(0);
  });

  it("counts into the user's own daily allowance, and a spent one is no failure", async () => {
    answer = () => {
      throw Object.assign(new Error("spent"), { name: "DailyCostCapExceededError" });
    };
    options.length = 0;
    for (let i = 0; i < 3; i++) await arrive(wash);
    // Asked for each time: no pause, and no mail marked as asked.
    expect(asked).toHaveLength(3);
    expect(await answers()).toEqual([]);
    for (const given of options) {
      expect(given).toMatchObject({ userId: user, priority: "background", noWait: true });
      expect(given).not.toHaveProperty("ownDailyLimit");
      expect(given).not.toHaveProperty("reserved");
    }
  });

  it("asks only once the mail has its lane, and once more never", async () => {
    let lanes = -1;
    answer = () => {
      throw new Error("down");
    };
    const real = answer;
    answer = (prompt) => {
      void prisma.attentionItem.count({ where: { userId: user } }).then((n) => {
        lanes = n;
      });
      return real(prompt);
    };
    await arrive(wash);
    await vi.waitFor(() => expect(lanes).toBe(1));
    expect(asked).toHaveLength(1);
    expect(await answers()).toMatchObject([{ meta: { gift: "unusable", bill: "unusable" } }]);
    expect(await openCoupons(user)).toEqual([]);
  });

  const bill = (total: string, extra = "") => ({
    subject: "January at the studio",
    body: `Room B-3\nRoom 30.00\nHeating 12.00\n${extra}It comes to $${total}. Please settle within a week.`,
  });
  const totalIn = (prompt: string) => ({
    gift: null,
    bill: { total: /comes to (\$[\d.]+)/.exec(prompt)?.[1] ?? "" },
  });

  it("reads a bill no rule reads, and asks about the earlier ones once each", async () => {
    vi.stubEnv("VALUE_MODEL_READ_ENABLED", "off");
    await arrive({ ...bill("201.00"), subject: "Studio invoice" }, 62);
    await arrive({ ...bill("198.50"), subject: "Studio invoice" }, 31);
    vi.stubEnv("VALUE_MODEL_READ_ENABLED", "on");
    expect(await openBills(user)).toEqual([]);
    answer = totalIn;
    const emailId = await arrive({ ...bill("312.40"), subject: "Studio invoice" });
    expect(await openBills(user)).toMatchObject([
      { emailId, currency: "USD", amount: 312.4, previous: 198.5 },
    ]);
    expect(asked).toHaveLength(3);
    // Next month's asks about itself alone. No amount is in what is remembered.
    await arrive({ ...bill("313.00"), subject: "Studio invoice" });
    expect(asked).toHaveLength(4);
    const told = (await answers()).map((row) => {
      const { emailId: _id, ...said } = row.meta as Record<string, unknown>;
      return said;
    });
    expect(JSON.stringify(told)).not.toMatch(/198|201|312/);
    // With the switch off again the answers are not used.
    vi.stubEnv("VALUE_MODEL_READ_ENABLED", "off");
    const mail = await prisma.emailMessage.findUniqueOrThrow({ where: { id: emailId } });
    const { mailNotesFor } = await import("../mail/mail-notes.js");
    expect((await mailNotesFor(user, mail)).bill).toBeNull();
  });

  it("reads the total from the mail's own markup without asking, also once the HTML is gone", async () => {
    vi.stubEnv("VALUE_MODEL_READ_ENABLED", "off");
    const marked = (total: string, days = 0) => {
      const data = {
        "@context": "http://schema.org",
        "@type": "Invoice",
        totalPaymentDue: { "@type": "PriceSpecification", price: `$${total}` },
      };
      const htmlBody = `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
      return arrive({ ...bill(total), subject: "Studio invoice", htmlBody }, days);
    };
    await marked("201.00", 62);
    await marked("198.50", 31);
    await prisma.emailMessage.updateMany({ where: { userId: user }, data: { htmlBody: null } });
    const emailId = await marked("312.40");
    expect(await openBills(user)).toMatchObject([{ emailId, amount: 312.4, previous: 198.5 }]);
    expect(asked).toEqual([]);
  });

  it("gives no line when the model names another amount than the mail's total", async () => {
    const named = (amount: string, days: number) =>
      arrive(
        { subject: "Your phone bill", body: `Plan $40.00\nTotal due: $${amount}\nThank you.` },
        days,
      );
    answer = () => ({ gift: null, bill: { total: "$40.00" } });
    await named("60.00", 62);
    await named("61.00", 31);
    await named("99.00", 0);
    // $40.00 stands in the mail but is outdone by the total: no use, the rules stand.
    expect(await openBills(user)).toMatchObject([{ amount: 99, previous: 61 }]);
    answer = () => ({ gift: null, bill: null });
    await named("140.00", 0);
    expect((await openBills(user)).map((one) => one.amount)).toEqual([99]);
  });

  it("stops for a user whose data is wiped, and pauses after two failures", async () => {
    answer = () => {
      forgetValueAsks(user);
      return washed;
    };
    await arrive(wash);
    expect(await openCoupons(user)).toEqual([]);
    expect(await answers()).toEqual([]);

    answer = () => {
      throw new Error(`the provider quotes ${CODE}`);
    };
    asked.length = 0;
    for (let i = 0; i < 4; i++) await arrive(wash);
    expect(asked).toHaveLength(2);
    expect(JSON.stringify(logs)).not.toContain(CODE);
  });

  describe("between users", () => {
    const more: string[] = [];
    const mails = new Map<string, number>();
    async function another(): Promise<string> {
      const id = randomUUID();
      more.push(id);
      await prisma.user.create({ data: { id, email: `${id}@example.test` } });
      return id;
    }
    /** Straight into the line: nothing else of an arrival is needed here. */
    const hand = (userId: string): boolean => {
      const n = (mails.get(userId) ?? 0) + 1;
      mails.set(userId, n);
      return queueValueAsk(userId, {
        id: `${userId}-${n}`,
        from: "Tidewater <hello@tidewater.example>",
        fromAddress: "hello@tidewater.example",
        subject: `About ${userId}`,
        snippet: null,
        body: wash.body,
        html: null,
        labels: ["INBOX"],
        receivedAt: new Date(),
        linkedInboxAccountId: null,
        dmarcPass: true,
      });
    };
    const askedFor = (userId: string) => asked.filter((one) => one.includes(userId)).length;

    afterEach(async () => {
      busy.clear();
      if (PG_URL) await prisma.user.deleteMany({ where: { id: { in: more.splice(0) } } });
    });

    it("one user fills only their own share of the line", async () => {
      const other = await another();
      busy.add(user);
      const taken = Array.from({ length: MAX_WAITING_PER_USER + 5 }, () => hand(user));
      expect(taken.filter(Boolean).length).toBeLessThanOrEqual(MAX_WAITING_PER_USER + 1);
      expect(hand(other)).toBe(true);
      forgetValueAsks(user);
      await valueAsksDone();
    });

    it("a busy user's mail goes to the end, and is asked about once they are free", async () => {
      const other = await another();
      busy.add(user);
      hand(user);
      hand(other);
      await vi.waitFor(() => expect(askedFor(other)).toBe(1));
      expect(askedFor(user)).toBe(0);
      busy.clear();
      await valueAsksDone();
      expect(askedFor(user)).toBe(1);
    });

    it("failed calls of one user leave the others' mails in line", async () => {
      const other = await another();
      answer = (prompt) => {
        if (prompt.includes(user)) throw new Error("no");
        return { gift: null, bill: null };
      };
      for (let i = 0; i < 4; i++) hand(user);
      for (let i = 0; i < 3; i++) hand(other);
      await valueAsksDone();
      expect(askedFor(user)).toBe(2);
      expect(askedFor(other)).toBe(3);
      expect(hand(user)).toBe(false);
      expect(hand(other)).toBe(true);
      await valueAsksDone();
    });

    it("a provider that is down makes all wait, and empties nothing", async () => {
      const others = [await another(), await another(), await another()];
      let down = true;
      answer = () => {
        if (down) throw new Error("no");
        return { gift: null, bill: null };
      };
      resetValueAsks(model as never, 20);
      for (const id of others) hand(id);
      hand(user);
      await vi.waitFor(() => expect(asked).toHaveLength(3));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(askedFor(user)).toBe(0);
      down = false;
      const now = Date.now;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + OUTAGE_REST_MS);
      await vi.waitFor(() => expect(askedFor(user)).toBe(1));
      await valueAsksDone();
      clock.mockRestore();
    });
  });

  it("stops at its own small share of the day, also after a restart", async () => {
    const calls = Math.floor(VALUE_ASK_DAILY_CENTS / estimatePrebillCents(valueAskModel()));
    expect(calls).toBeGreaterThan(5);
    expect(calls).toBeLessThan(60);
    expect(VALUE_ASK_DAILY_CENTS).toBeLessThanOrEqual(getUserUsage(user).backgroundDailyCap);
    await prisma.analyticsEvent.createMany({
      data: Array.from({ length: calls - 2 }, (_, i) => ({
        userId: user,
        event: VALUE_ASK_EVENT,
        meta: { emailId: `before-${i}` },
      })),
    });
    for (let i = 0; i < 4; i++) await arrive(wash);
    expect(asked).toHaveLength(2);
    // The process starts anew: what was asked today still counts.
    resetValueAsks(model as never, 5);
    await arrive(wash);
    expect(asked).toHaveLength(2);
  });
});
