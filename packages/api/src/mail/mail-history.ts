/**
 * Whether Klorn can say "I found no mail between you and this address", and does.
 *
 * It can say so only where it has the mail: `SentMessage` holds what left through
 * Klorn, the latest page of each Gmail Sent folder, and the last 12 months once
 * the import has finished for an inbox (mail/sent-history-import.ts); received mail
 * goes back to when the inbox was connected. Outlook, IMAP and the Klorn address
 * have no Sent folder read. Anything less than all of that is "not known".
 */

import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { extractEmailAddress } from "./email-address.js";

const DAY_MS = 86_400_000;
/** Received mail has to reach back this far before the mail in question. */
export const RECEIVED_BACK_DAYS = 30;

export interface HistoryMail {
  id: string;
  gmailId: string;
  threadId: string | null;
  from: string;
  receivedAt: Date;
  linkedInboxAccountId: string | null;
}

/** Gmail's own ids are hexadecimal; every other provider's carry a prefix. */
export const isGmailId = (gmailId: string): boolean => /^[0-9a-f]+$/i.test(gmailId);

/** `column` holds exactly this address: alone, or in angle brackets after a name. */
const exactly = (address: string) => [
  { equals: escapeLikePattern(address), mode: "insensitive" as const },
  { contains: escapeLikePattern(`<${address}>`), mode: "insensitive" as const },
];

/** Any earlier mail with this address, either way, of any age and in any inbox; or the mail's own thread has one. */
export async function hasAnyMailWith(userId: string, mail: HistoryMail): Promise<boolean> {
  const sender = extractEmailAddress(mail.from);
  if (!sender.includes("@")) return true;
  // A Gmail thread is named after its first mail, wherever that one is.
  if (mail.threadId && isGmailId(mail.gmailId) && mail.threadId !== mail.gmailId) return true;
  const earlier = { userId, id: { not: mail.id }, receivedAt: { lte: mail.receivedAt } };
  const thread = mail.threadId;
  const found = await Promise.all([
    prisma.emailMessage.findFirst({
      where: { ...earlier, fromAddress: sender },
      select: { id: true },
    }),
    prisma.sentMessage.findFirst({
      where: { userId, OR: exactly(sender).map((to) => ({ to })) },
      select: { id: true },
    }),
    thread
      ? prisma.sentMessage.findFirst({ where: { userId, threadId: thread }, select: { id: true } })
      : null,
    // Rows from before `fromAddress` was kept.
    prisma.emailMessage.findFirst({
      where: { ...earlier, fromAddress: null, OR: exactly(sender).map((from) => ({ from })) },
      select: { id: true },
    }),
  ]);
  return found.some(Boolean);
}

/** Whether the mail Klorn holds is complete enough to miss nothing recent. */
export async function historyIsComplete(userId: string, mail: HistoryMail): Promise<boolean> {
  if (!isGmailId(mail.gmailId)) return false;
  const [primary, linked, oldest] = await Promise.all([
    prisma.userToken.findFirst({
      where: { userId, provider: "google" },
      select: { sentHistoryImportedAt: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId },
      select: { provider: true, sentHistoryImportedAt: true },
    }),
    prisma.emailMessage.findFirst({
      where: { userId, linkedInboxAccountId: mail.linkedInboxAccountId },
      orderBy: { receivedAt: "asc" },
      select: { receivedAt: true },
    }),
  ]);
  if (!primary && mail.linkedInboxAccountId === null) return false;
  if (primary && !primary.sentHistoryImportedAt) return false;
  // Mail with the sender may be in any of them.
  if (linked.some((inbox) => inbox.provider !== "GOOGLE" || !inbox.sentHistoryImportedAt)) {
    return false;
  }
  const back = mail.receivedAt.getTime() - RECEIVED_BACK_DAYS * DAY_MS;
  return oldest !== null && oldest.receivedAt.getTime() <= back;
}
