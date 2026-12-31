/**
 * What the coupon and bill rules cost on one mail: every new mail runs them. The bar
 * is 5 ms on a developer machine (measured: ordinary mail 0.1 to 2 ms, the worst
 * hostile body 2.7 ms). The test allows 20 so a busy CI runner does not fail it; a
 * pattern that backtracks takes hundreds.
 */

import { describe, expect, it } from "vitest";
import { billText, readBill, statedReason } from "../mail/bill-facts.js";
import { placeOfTotal } from "../mail/bill-total.js";
import { readCoupon } from "../mail/coupon-facts.js";
import { maskMail, parseValueAnswer, valueHints } from "../mail/value-ask.js";
import { FINAL, HELD, LAST, TUNED } from "./fixtures/coupon-mails.js";

const LIMIT_MS = 20;
const HOSTILE = [
  ..."0,. \t$-9a您减折",
  "1,111",
  "$1 ",
  "A1-",
  "ABCD ",
  "coupon ",
  "code: ",
  "Use ABCD for ",
  "we've added ",
  "your next ",
  "thank you for ",
  "discount ",
  "20% off ",
  "until ",
  "Jan 3 ",
  "2027. ",
  "30 days ",
  "쿠폰 ",
  "쿠폰번호 ",
  "할인 ",
  "1월 ",
  "드립니다 ",
  "발급",
  "为您",
  "优惠",
  "gift card ",
  "amount due ",
  "total ",
  "청구금액 ",
  "납부",
  "고객번호 1-",
  "account number ",
  "usage increased ",
  "your bill ",
  "本期",
  "应缴",
  "户号",
  "paid ",
];

/** The best of five runs: what the work takes, not what the machine was doing. */
function cost(work: () => void): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 5; i += 1) {
    const started = performance.now();
    work();
    best = Math.min(best, performance.now() - started);
  }
  return best;
}
const all = (subject: string, body: string) => () => {
  readCoupon({ subject, body, labels: [], list: false, receivedDay: "2026-12-30" });
  readBill({ subject, body });
  statedReason(body);
};

/** What VALUE_MODEL_READ_ENABLED adds before and after its one call. */
const asked = (subject: string, body: string) => () => {
  const mail = { from: "a@shop.example", subject, body, labels: [] };
  valueHints(mail);
  const masked = maskMail(mail);
  parseValueAnswer('{"gift":null,"bill":{"total":"$1,234.50"}}', masked, "2026-12-30");
  placeOfTotal(billText(mail), { amount: 1234.5, currency: "USD" });
};

describe("the cost of one mail", () => {
  it("200 ordinary mails", () => {
    const prose = "Hello, this is about the meeting on Tuesday and the plan for spring.\n".repeat(
      60,
    );
    const mails = [...TUNED, ...HELD, ...LAST, ...FINAL].slice(0, 100);
    const costs = mails.flatMap(({ subject, body }) =>
      [body, prose + body].map((text) => cost(all(subject, text))),
    );
    expect(costs.length).toBeGreaterThanOrEqual(180);
    expect(Math.max(...costs)).toBeLessThan(LIMIT_MS);
  });

  it("a mail full of codes, each another", () => {
    const line = (i: number) =>
      `Your coupon code ${(i * 7919).toString(36).toUpperCase()}-A${i} is`;
    for (const separator of [" ", "\n"]) {
      const body = Array.from({ length: 1_500 }, (_, i) => line(i)).join(separator);
      expect(cost(all("Thanks for your order: a coupon", body))).toBeLessThan(LIMIT_MS);
      expect(cost(asked("Thanks for your order: a coupon", body))).toBeLessThan(LIMIT_MS);
    }
  });

  it.each(HOSTILE)("%j repeated, with and without line breaks", (piece) => {
    for (const unit of [piece, `${piece}\n`]) {
      const body = unit.repeat(20_000).slice(0, 50_000);
      for (const subject of ["Thanks for your order: a coupon", "Your electricity bill"]) {
        for (const lead of ["", "coupon code we've added "]) {
          expect(cost(all(subject, lead + body))).toBeLessThan(LIMIT_MS);
          expect(cost(asked(subject, lead + body))).toBeLessThan(LIMIT_MS);
        }
      }
    }
  });
});
