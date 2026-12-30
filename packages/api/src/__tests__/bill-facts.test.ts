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

describe("the reader of any mail", () => {
  it("stays quick on a hostile body", () => {
    const pieces = [
      "amount due ",
      "청구금액 : ",
      "1,111",
      "고객번호 : 1-",
      "$1 ",
      "총 ",
      "usage ",
      " ",
    ];
    for (const piece of pieces) {
      const body = piece.repeat(16_000);
      const started = process.cpuUsage();
      readBill({ subject: "Your electricity bill", body });
      statedReason(body);
      const { user, system } = process.cpuUsage(started);
      expect((user + system) / 1000, JSON.stringify(piece)).toBeLessThan(400);
    }
  });
});
