/**
 * Is this bill clearly higher than the user's own earlier ones from the same
 * sender? Read when the mail is opened, from the mails themselves: nothing is
 * stored and no model is asked.
 *
 * Cost: nothing for a mail that is no bill. For a bill, two reads on the
 * (userId, fromAddress, receivedAt) index: subjects of at most EARLIER_SCAN mails,
 * then the start of at most EARLIER_BODIES bodies.
 *
 * Only mail proven by DMARC, on both sides: a false bill must not borrow the
 * weight of real ones. Mail without a verdict (IMAP, Outlook) gets no line.
 */

import type { HigherBill } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import {
  BILL_BODY_CHARS,
  compareBill,
  type DatedBill,
  isBillSubject,
  readBill,
  statedReason,
} from "./bill-facts.js";

const DAY_MS = 86_400_000;
/** Three bills, two months apart at most, with room for a late one. */
const LOOK_BACK_DAYS = 215;
export const EARLIER_SCAN = 200;
export const EARLIER_BODIES = 10;

export interface OpenBill {
  id: string;
  from: string;
  subject: string;
  snippet: string | null;
  body: string | null;
  fromAddress: string | null;
  /** Bills are compared within one connected account. */
  linkedInboxAccountId: string | null;
  dmarcPass: boolean | null;
  receivedAt: Date;
}

async function earlierBills(userId: string, mail: OpenBill): Promise<DatedBill[]> {
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      fromAddress: mail.fromAddress,
      receivedAt: {
        gte: new Date(mail.receivedAt.getTime() - LOOK_BACK_DAYS * DAY_MS),
        lt: mail.receivedAt,
      },
      linkedInboxAccountId: mail.linkedInboxAccountId,
      dmarcPass: true,
    },
    select: { id: true, from: true, subject: true, receivedAt: true },
    orderBy: { receivedAt: "desc" },
    take: EARLIER_SCAN,
  });
  const bills = rows.filter((row) => isBillSubject(row.subject)).slice(0, EARLIER_BODIES);
  if (bills.length === 0) return [];
  // The start of each body only: a page of whole ones can be megabytes.
  const heads = await prisma.$queryRaw<{ id: string; head: string | null }[]>`
    SELECT "id", left(coalesce("body", "snippet"), ${BILL_BODY_CHARS}::int) AS "head"
    FROM "EmailMessage"
    WHERE "userId" = ${userId} AND "id" IN (${Prisma.join(bills.map((row) => row.id))})`;
  const headOf = new Map(heads.map((row) => [row.id, row.head]));
  return bills.flatMap((row) => {
    const facts = readBill({
      from: row.from,
      subject: row.subject,
      body: headOf.get(row.id) ?? null,
    });
    return facts ? [{ ...facts, receivedAt: row.receivedAt }] : [];
  });
}

export async function higherBill(userId: string, mail: OpenBill): Promise<HigherBill | null> {
  if (mail.dmarcPass !== true || !mail.fromAddress) return null;
  const body = mail.body ?? mail.snippet;
  const facts = readBill({ from: mail.from, subject: mail.subject, body });
  if (!facts) return null;
  const compared = compareBill(
    { ...facts, receivedAt: mail.receivedAt },
    await earlierBills(userId, mail),
  );
  return (
    compared && {
      ...compared,
      earlier: compared.earlier.map(({ amount, receivedAt }) => ({
        amount,
        receivedAt: receivedAt.toISOString(),
      })),
      reason: statedReason(body),
    }
  );
}
