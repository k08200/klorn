/** The bill rules (mail/bill-facts.ts) on made-up bills: when a line appears, and what it says. */

import { describe, expect, it } from "vitest";
import { compareBill, type DatedBill, readBill, statedReason } from "../mail/bill-facts.js";
import { type BillCase, FINAL, HARD, HELD, PAID, TUNED } from "./fixtures/bill-mails.js";

const NOW = new Date("2026-12-30T03:00:00Z");
const at = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const fill = (text: string, amount: string) => text.replaceAll("{x}", amount);

function line(mail: BillCase) {
  const body = fill(mail.body, mail.amount) + (mail.extra ?? "");
  const facts = readBill({ from: mail.from, subject: mail.subject, body });
  if (!facts) return null;
  const others = mail.before.flatMap((row): DatedBill[] => {
    const earlier = readBill({
      from: mail.from,
      subject: row.subject ?? mail.subject,
      body: fill(row.body ?? mail.body, row.amount),
    });
    return earlier ? [{ ...earlier, receivedAt: at(row.days) }] : [];
  });
  const compared = compareBill({ ...facts, receivedAt: NOW }, others);
  return (
    compared && {
      more: compared.more,
      earlier: compared.earlier.map((row) => row.amount),
      reason: statedReason(body),
      lastMonth: compared.lastMonth,
    }
  );
}

const cases = [...TUNED, ...HELD, ...HARD, ...FINAL, ...PAID];
const higher = cases.filter((mail) => mail.want !== null);
const others = cases.filter((mail) => mail.want === null);

describe("a bill clearly higher than the user's own", () => {
  it.each(higher.map((mail) => [mail.name, mail] as const))("says so: %s", (_name, mail) => {
    expect(line(mail)).toMatchObject(mail.want ?? {});
  });
});

describe("any other mail", () => {
  it.each(others.map((mail) => [mail.name, mail] as const))("no line: %s", (_name, mail) => {
    expect(line(mail)).toBeNull();
  });
});

describe("whose bill it is, and whether it is paid", () => {
  const told = { amount: 191.53, currency: "CNY", recurring: true };
  const read = (body: string, total: typeof told | null = null) =>
    readBill({ subject: "11月电费通知单", body }, total);

  it("goes by the customer number, not by the card it is paid with", () => {
    const body = "户号 33 0106 2847\n应缴电费 186.15元\n将从尾号7715的银行卡扣款";
    expect(read(body)?.account).toBe("3301062847");
    expect(read("应缴电费 186.15元\n尾号7715")?.account).toBe("7715");
    expect(read(`${body}\n户号 44 0106 2847`)).toBeNull();
  });

  it("is not paid because another month's was", () => {
    expect(read("应缴电费 191.53元\n10月电费179.15元已扣款成功", told)?.paid).toBe(false);
    expect(read("11月电费191.53元已扣款成功")?.paid).toBe(true);
    expect(read("应缴电费 191.53元\n12月10日已扣款成功")?.paid).toBe(true);
  });
});
