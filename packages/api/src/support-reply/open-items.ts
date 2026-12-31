/**
 * What a reply that went out does to Home, the same whether Klorn sent it alone or the owner sent
 * the one that lay ready.
 */

import { prisma } from "../db.js";
import { resolveAttentionForEmails } from "../judge/attention-resolve.js";
import { setCustomerReplyDone } from "../mail/today-customer-replies.js";
import type { DeskEmail } from "./conversation.js";

/**
 * It is answered, so it leaves the open list, as after an auto-mode reply; its lane stays. When the
 * matter is over, every mail of the conversation does. Items belong to one mail each: the next mail
 * of the desk brings its own open one, so nothing has to be opened again.
 *
 * Whom the owner waits for (mail/sent-messages.ts) comes from the sent mail itself: one that ended
 * the matter (SentMessage.closesMatter) waits for nobody, any other one for the desk's answer.
 */
export async function closeOpenItems(
  userId: string,
  email: Pick<DeskEmail, "id" | "threadId" | "linkedInboxAccountId" | "receivedAt">,
  state: "done" | "waiting",
): Promise<void> {
  const over =
    state === "done" && email.threadId
      ? await prisma.emailMessage.findMany({
          where: {
            userId,
            threadId: email.threadId,
            linkedInboxAccountId: email.linkedInboxAccountId,
            // One that came in this moment is not part of what was closed.
            receivedAt: { lte: email.receivedAt },
          },
          select: { id: true },
        })
      : [];
  await resolveAttentionForEmails(userId, [...new Set([email.id, ...over.map((mail) => mail.id)])]);
  // The open customer requests on Home have a "done" of their own: the same one the owner's button
  // writes. It answers false for a mail that is no such request, and a later mail is a new one.
  // The checks let a reply out only when it answers all that the desk asked.
  await setCustomerReplyDone(userId, email.id, true, "reply-in-klorn");
}
