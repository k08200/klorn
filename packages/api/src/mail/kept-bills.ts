/**
 * A bill clearly higher than usual, told on Home: decided once, when the mail
 * arrives, by the same comparison the open mail shows (bill-note.ts). It asks for a
 * look and sends no notification of its own.
 *
 * Cost: no query for a mail whose subject is no bill's.
 */

import type { KeptBillWire } from "@klorn/contract";
import { billCompareOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { isBillSubject } from "./bill-facts.js";
import { higherBill, type OpenBill } from "./bill-note.js";
import { displayNameOf } from "./email-address.js";
import { senderBlockFor } from "./sender-block-enforce.js";

const DAY_MS = 86_400_000;
export const BILL_SHOWN_DAYS = 14;
const MAX_SHOWN = 20;

/** Keep the bill a new mail holds when it is clearly higher. Never rejects. */
export async function keepBillFrom(
  userId: string,
  mail: OpenBill,
  now = new Date(),
): Promise<boolean> {
  if (!billCompareOpenTo(userId) || mail.dmarcPass !== true || !mail.fromAddress) return false;
  if (!isBillSubject(mail.subject)) return false;
  // Older mail of a first sync is history, not news.
  if (now.getTime() - mail.receivedAt.getTime() > BILL_SHOWN_DAYS * DAY_MS) return false;
  try {
    const bill = await higherBill(userId, mail);
    if (!bill) return false;
    if (await senderBlockFor(userId, mail.fromAddress, mail.linkedInboxAccountId)) return false;
    await prisma.keptBill.upsert({
      where: { userId_emailId: { userId, emailId: mail.id } },
      create: {
        userId,
        emailId: mail.id,
        sender: (displayNameOf(mail.from) || mail.fromAddress).slice(0, 200),
        currency: bill.currency,
        amount: bill.amount,
        previous: bill.earlier[0].amount,
        lastMonth: bill.lastMonth,
      },
      update: {},
    });
    return true;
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
  return rows.map((row) => ({
    id: row.id,
    emailId: row.emailId,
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
