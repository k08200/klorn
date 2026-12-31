/**
 * One reply sent without the owner, through the path every unattended reply takes: the shared
 * at-most-once ledger, then the send floor (auto-reply-send.ts) with its ActionReceipt over the
 * exact text, its consent re-check and the slot of the conversation.
 */

import { HIDDEN_CLAIM_TYPE, replyLedgerKey } from "../agentcore/auto-reply-ledger-keys.js";
import { AutoReplyRefusedError } from "../agentcore/auto-reply-refusals.js";
import { AutoReplyNotSentError, sendAutoReplyViaFloor } from "../agentcore/auto-reply-send.js";
import type { Consent } from "../agentcore/unattended-consent.js";
import { prisma } from "../db.js";
import { AutoReplyBlockedByOrgError } from "../org/ceilings.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { conversationState, type DeskEmail } from "./conversation.js";

export type SendResult =
  | "sent"
  /** The desk or the owner wrote meanwhile: nothing is sent, now or later. */
  | "moved"
  /** Certainly not sent: it may lie ready for the owner. */
  | "refused"
  /** It may be out. Never tried again, never offered for a second send. */
  | "unconfirmed";

/** Refused before any provider was asked. Everything else may have left. */
const certainlyNotSent = (err: unknown) =>
  err instanceof AutoReplyRefusedError ||
  err instanceof AutoReplyBlockedByOrgError ||
  (err instanceof AutoReplyNotSentError && err.reason === "unsupported");

/** Whether an unattended reply to this mail was sent or tried. */
export async function sendWasTried(userId: string, gmailId: string): Promise<boolean> {
  const row = await prisma.notification.findFirst({
    where: { userId, dedupeKey: replyLedgerKey(gmailId) },
    select: { id: true },
  });
  return row !== null;
}

export async function sendAloneNow(
  userId: string,
  email: DeskEmail,
  reply: { to: string; subject: string; body: string },
  consent: Consent,
  closesMatter: boolean,
): Promise<SendResult> {
  // The readings took seconds: look at the conversation again, last.
  const state = await conversationState(userId, email);
  if (state !== "current") return state === "moved" ? "moved" : "refused";
  try {
    await prisma.notification.create({
      data: {
        userId,
        type: HIDDEN_CLAIM_TYPE,
        isRead: true,
        dedupeKey: replyLedgerKey(email.gmailId),
        ...(consent.kind === "grant" ? { autonomyGrantId: consent.grantId } : {}),
        title: "Support reply",
        message: "An unattended reply was sent or attempted for this mail.",
      },
      select: { id: true },
    });
  } catch (err) {
    // Another unattended path answers this mail already.
    if ((err as { code?: unknown } | null)?.code === "P2002") return "moved";
    throw err;
  }
  try {
    await sendAutoReplyViaFloor(userId, reply.to, reply.subject, reply.body, email.id, consent, {
      closesMatter,
    });
    return "sent";
  } catch (err) {
    if (certainlyNotSent(err)) return "refused";
    const label = "[SUPPORT-REPLY] send not confirmed";
    logDbFailure(label, err, { ids: { userId, emailId: email.id } });
    captureDbFailure(label, err, {
      tags: { scope: "support-reply.send" },
      extra: { userId, emailId: email.id },
    });
    return "unconfirmed";
  }
}
