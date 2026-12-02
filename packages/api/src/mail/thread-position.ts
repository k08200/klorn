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
 */

import { prisma } from "../db.js";
import type { FirstInThread } from "./unattended-reply-check.js";

export async function firstInThread(userId: string, emailRowId: string): Promise<FirstInThread> {
  const row = await prisma.emailMessage.findFirst({
    where: { id: emailRowId, userId },
    select: { threadId: true, receivedAt: true },
  });
  const threadId = row?.threadId?.trim();
  if (!row || !threadId) return null;
  const [earlierMail, earlierSends] = await Promise.all([
    prisma.emailMessage.count({
      where: { userId, threadId, id: { not: emailRowId }, receivedAt: { lt: row.receivedAt } },
    }),
    prisma.sentMessage.count({ where: { userId, threadId, sentAt: { lt: row.receivedAt } } }),
  ]);
  return earlierMail + earlierSends === 0;
}
