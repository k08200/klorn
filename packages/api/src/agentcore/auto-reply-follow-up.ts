/**
 * The user's to-do behind "I'll get back to you" (epic #1844, appointment
 * rule 11). An unattended reply may say the user will get back to the sender
 * only when this to-do is saved first: the auto-mode sweep saves it after the
 * reply ledger and before the send, never sends when it cannot, and dismisses
 * it when the send certainly did not leave. Klorn wrote the words (madeBy
 * KLORN); the user has to act (owner USER). One per answered mail.
 */

import { updateCommitment, upsertCommitment } from "../pim/commitments.js";
import { captureDbFailure } from "../report-db-failure.js";

const DESCRIPTION_MAX_CHARS = 180;

export function followUpDedupKey(gmailId: string): string {
  return `auto-reply-follow-up:${gmailId}`;
}

export async function saveFollowUpTodo(
  userId: string,
  input: {
    emailId: string;
    gmailId: string;
    threadId: string | null;
    subject: string;
    toAddr: string;
  },
): Promise<{ id: string }> {
  const row = await upsertCommitment(userId, {
    title: `Reply to ${input.toAddr}`,
    description: input.subject.replace(/\s+/g, " ").trim().slice(0, DESCRIPTION_MAX_CHARS),
    kind: "FOLLOW_UP",
    owner: "USER",
    madeBy: "KLORN",
    counterpartyEmail: input.toAddr,
    // No date was promised, so none is set.
    dueAt: null,
    sourceType: "EMAIL",
    sourceId: input.emailId,
    threadId: input.threadId,
    confidence: 1,
    dedupKey: followUpDedupKey(input.gmailId),
  });
  return { id: row.id };
}

/** The reply certainly did not leave: nobody was told the user would get back to them. */
export async function dismissFollowUpTodo(userId: string, id: string): Promise<void> {
  await updateCommitment(id, userId, { status: "DISMISSED" });
}

/**
 * After a failed send: dismiss the to-do only when nothing can have left
 * (the caller decides that from the send error). A reply that may have left
 * keeps it. A failed dismiss is reported, never thrown: the stray to-do is
 * harmless, as the mail is still in the user's queue.
 */
export async function settleFollowUpAfterFailedSend(
  userId: string,
  id: string,
  outcome: { nothingLeft: boolean },
): Promise<void> {
  if (!outcome.nothingLeft) return;
  try {
    await dismissFollowUpTodo(userId, id);
  } catch (err) {
    captureDbFailure("[AUTOMATION] follow-up to-do dismiss failed", err, {
      tags: { scope: "automation.follow-up-dismiss" },
      extra: { userId, todoId: id },
    });
  }
}
