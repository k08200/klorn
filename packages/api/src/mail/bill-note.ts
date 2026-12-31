/**
 * Is this bill clearly higher than the user's own earlier ones from the same
 * sender? Read when the mail is opened, from the mails themselves; no model is asked
 * here. What a model or the mail's markup said of a total before (told-totals.ts) is
 * looked up and must agree with the words.
 *
 * Cost: nothing for a mail that is no bill, but one look-up by primary key while
 * VALUE_MODEL_READ_ENABLED is open. For a bill, two reads on the
 * (userId, fromAddress, receivedAt) index: subjects of at most EARLIER_SCAN mails,
 * then the start of at most EARLIER_BODIES bodies.
 *
 * Only mail proven by DMARC, on both sides: a false bill must not borrow the
 * weight of real ones. Mail without a verdict (IMAP, Outlook) gets no line.
 */

import type { HigherBill } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { valueAskOpenTo } from "../config.js";
import { prisma } from "../db.js";
import {
  BILL_BODY_CHARS,
  type BillFacts,
  type BillMail,
  compareBill,
  type DatedBill,
  isBillSubject,
  readBill,
  statedReason,
} from "./bill-facts.js";
import { NOTHING_TOLD, type Told, toldTotal, toldTotals } from "./told-totals.js";

const DAY_MS = 86_400_000;
/** Three bills, two months apart at most, with room for a late one. */
const LOOK_BACK_DAYS = 215;
export const EARLIER_SCAN = 200;
export const EARLIER_BODIES = 10;
/** No bill of a person's: a slip, or a trick. KeptBill holds no more either. */
const MAX_BILL_AMOUNT = 100_000_000_000;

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

export interface EarlierMail {
  id: string;
  from: string;
  subject: string;
  body: string | null;
  receivedAt: Date;
  told: Told;
}

/** The sender's mails before this one that may be bills, newest first, with the start of their text. */
export async function earlierBillMails(userId: string, mail: OpenBill): Promise<EarlierMail[]> {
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
  // A subject that is no bill's by its words may be one the model was told to read.
  const told = await toldTotals(
    userId,
    rows.map(({ id }) => id),
  );
  const toldOf = (id: string) => told.get(id) ?? NOTHING_TOLD;
  const bills = rows
    .filter(({ id, subject }) => !toldOf(id).noBill && (isBillSubject(subject) || toldOf(id).place))
    .slice(0, EARLIER_BODIES);
  if (bills.length === 0) return [];
  // The start of each body only: a page of whole ones can be megabytes.
  const heads = await prisma.$queryRaw<{ id: string; head: string | null }[]>`
    SELECT "id", left(coalesce("body", "snippet"), ${BILL_BODY_CHARS}::int) AS "head"
    FROM "EmailMessage"
    WHERE "userId" = ${userId} AND "id" IN (${Prisma.join(bills.map((row) => row.id))})`;
  const headOf = new Map(heads.map((row) => [row.id, row.head]));
  return bills.map((row) => ({ ...row, body: headOf.get(row.id) ?? null, told: toldOf(row.id) }));
}

/** A bill read with what was told of it; null when it is none, or its amount is in doubt. */
export function readToldBill(mail: BillMail, told: Told): BillFacts | null {
  const { total, refused } = toldTotal(mail, told);
  const bill = refused ? null : readBill(mail, total);
  return bill && bill.amount <= MAX_BILL_AMOUNT ? bill : null;
}

export async function higherBill(userId: string, mail: OpenBill): Promise<HigherBill | null> {
  if (mail.dmarcPass !== true || !mail.fromAddress) return null;
  if (!isBillSubject(mail.subject) && !valueAskOpenTo(userId)) return null;
  const body = mail.body ?? mail.snippet;
  const told = (await toldTotals(userId, [mail.id])).get(mail.id) ?? NOTHING_TOLD;
  const facts = readToldBill({ from: mail.from, subject: mail.subject, body }, told);
  if (!facts) return null;
  const unread: Date[] = [];
  const earlier = (await earlierBillMails(userId, mail)).flatMap((row): DatedBill[] => {
    const read = readToldBill(row, row.told);
    if (!read) unread.push(row.receivedAt);
    return read ? [{ ...read, receivedAt: row.receivedAt }] : [];
  });
  const compared = compareBill({ ...facts, receivedAt: mail.receivedAt }, earlier, unread);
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
