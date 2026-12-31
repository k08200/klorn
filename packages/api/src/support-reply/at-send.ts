/**
 * The last look at a reply that lay ready, right before a person's send leaves: is the mail it
 * answers still the last word of the conversation, and does it go to the address of that mail?
 * Asked at the approval, so that the owner is told at once, and again by the outbox at the send
 * itself, which may come later (the undo time, a retry).
 */

import { prisma } from "../db.js";
import { conversationState } from "./conversation.js";
import { type ReadyMark, readyMark } from "./store.js";

export type AtSend =
  /** Not a reply of this feature. */
  | { kind: "other" }
  | { kind: "current"; mark: ReadyMark }
  | { kind: "outdated" }
  /** Gmail did not answer: not now. */
  | { kind: "unknown" };

/** The server's own mark on the proposal; the arguments alone prove nothing. */
export async function markOf(
  userId: string,
  pendingActionId: string,
  toolArgs: unknown,
): Promise<ReadyMark | null> {
  // No query for any other send.
  if ((toolArgs as { support_reply?: unknown } | null)?.support_reply !== true) return null;
  const row = await prisma.pendingAction.findFirst({
    where: { id: pendingActionId, userId },
    select: { message: { select: { metadata: true } } },
  });
  return readyMark(row?.message?.metadata);
}

export async function checkAtSend(
  userId: string,
  pendingActionId: string,
  toolArgs: unknown,
): Promise<AtSend> {
  const mark = await markOf(userId, pendingActionId, toolArgs);
  if (!mark) return { kind: "other" };
  const args = toolArgs as { to?: unknown; in_reply_to_email_id?: unknown };
  if (args.to !== mark.to || args.in_reply_to_email_id !== mark.emailId) {
    return { kind: "outdated" };
  }
  const email = await prisma.emailMessage.findFirst({
    where: { id: mark.emailId, userId },
    select: { id: true, gmailId: true, threadId: true, linkedInboxAccountId: true },
  });
  if (!email) return { kind: "outdated" };
  const state = await conversationState(userId, email);
  if (state === "current") return { kind: "current", mark };
  return { kind: state === "moved" ? "outdated" : "unknown" };
}
