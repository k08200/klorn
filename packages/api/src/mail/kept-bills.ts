/**
 * A bill clearly higher than usual, told on Home: decided once, when the mail
 * arrives, by the same comparison the open mail shows (bill-note.ts). It asks for a
 * look and sends no notification of its own.
 *
 * With VALUE_MODEL_READ_ENABLED it is decided once more after the model has read the
 * mail (value-ask-queue.ts): a bill the words missed is kept then, and one the model
 * does not bear out goes.
 *
 * Cost: no query for a mail whose subject is no bill's.
 */

import type { KeptBillWire } from "@klorn/contract";
import { billCompareOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { workStartedAt } from "../work-context.js";
import { isBillSubject } from "./bill-facts.js";
import { higherBill, type OpenBill } from "./bill-note.js";
import { displayNameOf } from "./email-address.js";
import { showable } from "./kept-rows.js";
import { readMarkup } from "./mail-markup.js";
import { senderBlockFor } from "./sender-block-enforce.js";
import { isSuspectedFraud } from "./suspected-fraud.js";
import { keepMarkupTotal } from "./told-totals.js";

const DAY_MS = 86_400_000;
export const BILL_SHOWN_DAYS = 14;
const MAX_SHOWN = 20;

/** Older mail of a first sync is history, not news. */
export function isBillNews(mail: Pick<OpenBill, "receivedAt">, now = new Date()): boolean {
  return now.getTime() - mail.receivedAt.getTime() <= BILL_SHOWN_DAYS * DAY_MS;
}

/** Keep the bill a mail holds when it is clearly higher, take it away when it is not. */
async function decide(userId: string, mail: OpenBill): Promise<boolean> {
  const bill = await higherBill(userId, mail);
  const address = mail.fromAddress ?? "";
  if (
    !bill ||
    (await senderBlockFor(userId, address, mail.linkedInboxAccountId)) ||
    (await isSuspectedFraud(userId, mail))
  ) {
    await prisma.keptBill.deleteMany({ where: { userId, emailId: mail.id, closedAt: null } });
    return false;
  }
  const numbers = {
    currency: bill.currency,
    amount: bill.amount,
    previous: bill.earlier[0].amount,
    lastMonth: bill.lastMonth,
  };
  await prisma.keptBill.upsert({
    where: { userId_emailId: { userId, emailId: mail.id } },
    create: {
      userId,
      emailId: mail.id,
      address,
      linkedInboxAccountId: mail.linkedInboxAccountId,
      sender: (displayNameOf(mail.from) || address).slice(0, 200),
      ...numbers,
    },
    update: numbers,
  });
  return true;
}

/** Decide once more, now that the model has read the mail. Rejects when the database does. */
export async function settleBill(userId: string, mail: OpenBill): Promise<boolean> {
  if (!billCompareOpenTo(userId) || mail.dmarcPass !== true || !mail.fromAddress) return false;
  return isBillNews(mail) ? decide(userId, mail) : false;
}

/** Keep the bill a new mail holds when it is clearly higher. Never rejects. */
export async function keepBillFrom(
  userId: string,
  mail: OpenBill & { html?: string | null },
  now = new Date(),
): Promise<boolean> {
  if (!billCompareOpenTo(userId) || mail.dmarcPass !== true || !mail.fromAddress) return false;
  if (!isBillSubject(mail.subject)) return false;
  try {
    // Also of an older mail: next month's bill is compared with it.
    const { total } = readMarkup(mail.html);
    if (total) await keepMarkupTotal(userId, mail, total, workStartedAt());
    return isBillNews(mail, now) ? await decide(userId, mail) : false;
  } catch (err) {
    logDbFailure("[BILL] keep failed", err, { ids: { userId, emailId: mail.id } });
    captureDbFailure("[BILL] keep failed", err, {
      tags: { scope: "bill.keep" },
      extra: { userId, emailId: mail.id },
    });
    return false;
  }
}

/** The higher bills of the last two weeks the user is not done with, newest first. */
export async function openBills(userId: string, now = new Date()): Promise<KeptBillWire[]> {
  const rows = await prisma.keptBill.findMany({
    where: {
      userId,
      closedAt: null,
      createdAt: { gte: new Date(now.getTime() - BILL_SHOWN_DAYS * DAY_MS) },
    },
    orderBy: { createdAt: "desc" },
    take: MAX_SHOWN,
  });
  return (await showable(userId, rows)).map((row) => ({
    id: row.id,
    emailId: row.emailId,
    mailHere: row.mailHere,
    sender: row.sender,
    currency: row.currency,
    amount: Number(row.amount),
    previous: Number(row.previous),
    lastMonth: row.lastMonth,
  }));
}

/** false when it is not the user's, or not there. */
export async function closeBill(userId: string, id: string, now = new Date()): Promise<boolean> {
  const { count } = await prisma.keptBill.updateMany({
    where: { id, userId },
    data: { closedAt: now },
  });
  return count > 0;
}
