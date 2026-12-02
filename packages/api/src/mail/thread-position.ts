/**
 * Is a stored mail the first message of its conversation, as far as Klorn
 * knows? An unattended reply to a first message must not thank the sender for
 * a "reply" or refer to earlier mail (unattended-reply-check.ts).
 *
 * "As far as Klorn knows": Klorn stores only recent mail, so an older part of
 * the conversation may be missing. true means nothing earlier is stored, false
 * means something is (mail in the thread, or a send by the user or Klorn), and
 * null means it cannot tell (no conversation id, or the mail is gone). Read
 * only; failures propagate to the caller, which reports them.
 *
 * Scoped to the connection the mail came through: Gmail thread ids are per
 * account, so another inbox's thread with the same id says nothing about this
 * one. A mailbox connected twice can hold earlier mail under its other
 * connection; then "first" is wrongly true, which only makes the check stricter
 * (a reference to an earlier message is held). Mail stored at the same instant
 * counts as earlier.
 */

import { prisma } from "../db.js";
import type { FirstInThread } from "./unattended-reply-check.js";

export async function firstInThread(userId: string, emailRowId: string): Promise<FirstInThread> {
  const row = await prisma.emailMessage.findFirst({
    where: { id: emailRowId, userId },
    select: { threadId: true, receivedAt: true, linkedInboxAccountId: true },
  });
  const threadId = row?.threadId?.trim();
  if (!row || !threadId) return null;
  const [earlierMail, earlierSends] = await Promise.all([
    prisma.emailMessage.count({
      where: {
        userId,
        threadId,
        linkedInboxAccountId: row.linkedInboxAccountId,
        id: { not: emailRowId },
        receivedAt: { lte: row.receivedAt },
      },
    }),
    prisma.sentMessage.count({
      where: {
        userId,
        threadId,
        inbox: row.linkedInboxAccountId ?? "primary",
        sentAt: { lte: row.receivedAt },
      },
    }),
  ]);
  return earlierMail + earlierSends === 0;
}
