/**
 * The coupon and bill rules on mail written by others who had not read them
 * (eval/*-blind-1.json; scored blind once on 2026-12-30: coupons 7 of 50, bills 11 of
 * 30). They have been worked on since, so this holds what was won and proves nothing
 * about new mail; that takes a new blind set (scripts/score-coupon-bill.ts).
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareBill, type DatedBill, readBill } from "../mail/bill-facts.js";
import { readCoupon } from "../mail/coupon-facts.js";
import { localDateKey } from "../time-zone.js";

interface CouponItem {
  id: string;
  subject: string;
  body: string;
  labels: string[];
  listUnsubscribe: boolean;
  receivedAt: string;
  gives: boolean;
  code?: string | null;
  expires?: string | null;
}
interface BillItem {
  id: string;
  higher: boolean;
  last: number;
  previous: number[];
  mails: { from: string; subject: string; body: string; receivedAt: string }[];
}
const load = <T>(name: string): T[] =>
  JSON.parse(readFileSync(new URL(`../../eval/${name}-blind-1.json`, import.meta.url), "utf8"))
    .items;

describe("mail others wrote", () => {
  it("coupons: every gift with its code and last day, and no look-alike", () => {
    const wrong = load<CouponItem>("coupon").flatMap((mail) => {
      const facts = readCoupon({
        subject: mail.subject,
        body: mail.body,
        labels: mail.labels,
        list: mail.listUnsubscribe,
        receivedDay: localDateKey(new Date(mail.receivedAt), "Asia/Seoul"),
      });
      if (!mail.gives) return facts ? [`${mail.id} kept`] : [];
      if (!facts) return [`${mail.id} missed`];
      return facts.code === (mail.code ?? null) && facts.lastDay === (mail.expires ?? null)
        ? []
        : [`${mail.id} ${facts.code} ${facts.lastDay}`];
    });
    expect(wrong).toEqual([]);
  });

  it("bills: a line with the right numbers on every higher one, none on the others", () => {
    const wrong = load<BillItem>("bill").flatMap((group) => {
      const bills = group.mails.flatMap((mail): DatedBill[] => {
        const facts = readBill(mail);
        return facts ? [{ ...facts, receivedAt: new Date(mail.receivedAt) }] : [];
      });
      const lines = bills.flatMap((bill) => compareBill(bill, bills) ?? []);
      if (!group.higher) return lines.length > 0 ? [`${group.id} line`] : [];
      const [line] = lines;
      const before = [...group.previous].reverse().slice(0, line?.earlier.length ?? 0);
      const right =
        lines.length === 1 &&
        line.amount === group.last &&
        line.earlier.every((row, i) => row.amount === before[i]);
      return right ? [] : [`${group.id} ${JSON.stringify(lines)}`];
    });
    expect(wrong).toEqual([]);
  });
});
