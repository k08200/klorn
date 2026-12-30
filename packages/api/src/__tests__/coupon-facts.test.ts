/** The coupon rules (mail/coupon-facts.ts) on made-up mail: what is kept, and what never is. */

import { describe, expect, it } from "vitest";
import { type CouponFacts, readCoupon } from "../mail/coupon-facts.js";
import { couponRemindAt } from "../mail/kept-coupons.js";
import {
  type CouponCase,
  FINAL,
  FRESH,
  HELD,
  LAST,
  RECEIPT,
  RECEIVED_DAY,
  TUNED,
} from "./fixtures/coupon-mails.js";

const read = (mail: CouponCase): CouponFacts | null =>
  readCoupon({
    subject: mail.subject,
    body: mail.body,
    labels: mail.labels ?? [],
    list: mail.list ?? false,
    receivedDay: RECEIVED_DAY,
  });

/** Only the parts the case names. */
function seen(mail: CouponCase, facts: CouponFacts | null) {
  if (!mail.want || !facts) return facts;
  const value = facts.value ? [facts.value.amount, facts.value.currency] : undefined;
  const all = {
    percent: facts.percent ?? undefined,
    value,
    code: facts.code,
    lastDay: facts.lastDay,
  };
  return Object.fromEntries(
    Object.keys(mail.want).map((key) => [key, all[key as keyof typeof all]]),
  );
}

const cases = [...TUNED, ...HELD, ...FRESH, ...LAST, ...FINAL, ...RECEIPT];
const theirs = cases.filter((mail) => mail.want !== null);
const others = cases.filter((mail) => mail.want === null);

describe("a coupon of the reader's own", () => {
  it.each(theirs.map((mail) => [mail.name, mail] as const))("keeps: %s", (_name, mail) => {
    expect(seen(mail, read(mail))).toEqual(mail.want);
  });
});

describe("a mail that only looks like it", () => {
  it.each(others.map((mail) => [mail.name, mail] as const))("leaves: %s", (_name, mail) => {
    expect(read(mail)).toBeNull();
  });
});

describe("the reader of any mail", () => {
  it("stays quick on a hostile body", () => {
    const pieces = [
      "coupon code: ",
      "A1-",
      "$1,111",
      "we've added ",
      "您",
      "쿠폰 ",
      "1월 ",
      "20% ",
      " ",
    ];
    for (const piece of pieces) {
      const started = process.cpuUsage();
      read({ name: "", subject: "coupon", body: `coupon ${piece.repeat(12_000)}`, want: null });
      const { user, system } = process.cpuUsage(started);
      expect((user + system) / 1000, JSON.stringify(piece)).toBeLessThan(400);
    }
  });

  it("reads nothing from spam or a sign-in code", () => {
    const [mail] = theirs;
    expect(read({ ...mail, labels: ["SPAM"] })).toBeNull();
    expect(read({ ...mail, subject: "Your verification code" })).toBeNull();
  });
});

describe("couponRemindAt", () => {
  const now = new Date("2026-12-30T03:00:00Z");
  const at = (lastDay: string | null) => couponRemindAt(lastDay, "Asia/Seoul", now)?.toISOString();
  it("three days before, then the day before, then that morning, then not at all", () => {
    expect(at("2027-01-31")).toBe("2027-01-28T01:00:00.000Z");
    expect(at("2027-01-01")).toBe("2026-12-31T01:00:00.000Z");
    expect(at("2026-12-31")).toBe("2026-12-31T01:00:00.000Z");
    expect(at("2026-12-30")).toBeUndefined();
    expect(at(null)).toBeUndefined();
  });
});
