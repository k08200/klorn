/**
 * The provider half of the two user-initiated "new message" routes, POST
 * /api/email/send and POST /api/email/compose, shared by the route (a send that
 * leaves at once) and the undo-send queue (send-queue.ts, a send that leaves
 * when its hold runs out). Everything the user chose — recipient, subject,
 * body, account, the mail it answers — is resolved and checked by the route
 * BEFORE it gets here; this file only sends those bytes and records what
 * happened, so a held send and an immediate one can never drift apart.
 *
 * The deterministic floor is unchanged: /send writes its receipt here, right
 * before the provider call, from the bytes about to leave (send-receipt.ts),
 * and verifies them against it. For a held send that means the receipt is
 * written when the mail actually leaves, never at hold time, so a cancelled
 * send leaves no receipt behind. /compose writes one the same way since its
 * attachments joined the hash (COMPOSE_V2, a sha256 per file).
 */

import { prisma } from "../db.js";
import { ActionReceiptMismatchError } from "../judge/attention-floor.js";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { recordContactEngagement } from "../learning/contact-engagement.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { digestAttachments } from "./attachment-digest.js";
import { mailActionsFor } from "./providers/dispatch.js";
import { SendOutcomeUnknownError } from "./providers/send-outcome-unknown.js";
import type { MailAttachment, SendMailResult } from "./providers/types.js";
import { markEmailReplied } from "./reply-state.js";
import { type ReplyThreading, resolveReplyThreading } from "./reply-threading.js";
import {
  openSendReceipt,
  outcomeOfSend,
  type SendReceiptHandle,
  sendReceiptWire,
  settleSendReceipt,
  verifySendOrRefuse,
} from "./send-receipt.js";
import { recordSentMessage } from "./sent-messages.js";

/** The mail a /send answers, as the route resolved it (the caller's own row). */
export interface AnsweredEmail {
  id: string;
  gmailId: string;
  threadId: string | null;
  linkedInboxAccountId: string | null;
}

/** The caller's own sent mail a second mail follows up (PEOPLE_HOME reminder). */
export interface FollowedMessage {
  gmailId: string;
  threadId: string | null;
  linkedInboxAccountId: string | null;
}

export interface NewMessageInput {
  userId: string;
  to: string;
  subject: string;
  body: string;
  /**
   * Cc / Bcc (COMPOSE_V2), already validated by the route with
   * checkExtraRecipients. Absent or empty = the one-recipient send it always was.
   */
  cc?: readonly string[];
  bcc?: readonly string[];
  /** The caller's own LinkedInboxAccount id, or null for the primary inbox. */
  linkedId: string | null;
  /** The answered mail (POST /send with inReplyToEmailId), or null. */
  original: AnsweredEmail | null;
  /** The user's own mail this one follows up; only when `original` is null. */
  followUp?: FollowedMessage | null;
}

export type ManualSendOutcome =
  | { kind: "receipt_unavailable" }
  | { kind: "outcome_unknown" }
  | { kind: "unsupported"; error: string }
  | { kind: "refused"; result: SendMailResult }
  /** /compose only: the provider call threw (timeout, 5xx). */
  | { kind: "failed" }
  | { kind: "sent"; response: Record<string, unknown> };

/**
 * POST /send's provider call and bookkeeping. Throws only what the route threw
 * before it was moved here (a receipt mismatch, an unexpected provider error).
 */
export async function sendNewMessage(input: NewMessageInput): Promise<ManualSendOutcome> {
  const { userId: uid, to, subject, body, linkedId, original } = input;
  const cc = input.cc ?? [];
  const bcc = input.bcc ?? [];
  const hasExtra = cc.length > 0 || bcc.length > 0;
  // What the receipt covers and what is verified: Cc / Bcc join only when present.
  const payload = {
    to,
    subject,
    body,
    ...(cc.length > 0 ? { cc } : {}),
    ...(bcc.length > 0 ? { bcc } : {}),
  };
  // The provider is dispatched from the chosen account's row (a linked
  // Outlook or IMAP mailbox has its own surface), and the id rides into the
  // send options so the provider uses THAT account's credentials. The primary
  // inbox keeps the exact call it always made.
  const actions = await mailActionsFor(uid, linkedId);

  // A reply threads into the original as POST /:id/reply does — but only when
  // the original lives on the account this message leaves from: its thread id
  // and headers belong to that account. With no account named that is always
  // so; an account the caller named is never switched here. Recipient, subject
  // and body are the confirmed bytes either way.
  // A follow-up joins the thread by its headers and thread id only: a provider's
  // native reply (Outlook) would answer the sender, who is the user.
  const followUp = original ? null : (input.followUp ?? null);
  const threading: ReplyThreading | null =
    original && (original.linkedInboxAccountId ?? null) === linkedId
      ? await resolveReplyThreading(actions, uid, original)
      : followUp && followUp.linkedInboxAccountId === linkedId
        ? await resolveReplyThreading(
            { getReplyHeaders: actions.getReplyHeaders.bind(actions) },
            uid,
            followUp,
          )
        : null;

  // Deterministic floor (MANUAL_SEND_RECEIPTS_ENABLED): the receipt of the
  // bytes the user confirmed is written before anything leaves. No receipt,
  // no send. null while the flag is off — then nothing below changes.
  let receipt: SendReceiptHandle | null;
  try {
    receipt = await openSendReceipt({
      userId: uid,
      route: "send",
      ...payload,
      inbox: linkedId ?? "primary",
      emailId: original?.id ?? null,
    });
  } catch (err) {
    captureDbFailure("[EMAIL] send receipt open failed", err, {
      tags: { scope: "email.send.receipt" },
      extra: { userId: uid },
    });
    return { kind: "receipt_unavailable" };
  }

  // The exact bytes handed to the provider, verified against the receipt.
  if (receipt) await verifySendOrRefuse(receipt, uid, payload);
  let result: SendMailResult;
  try {
    result =
      linkedId || threading || hasExtra
        ? await actions.sendEmail(uid, to, subject, body, [], {
            ...threading,
            ...(linkedId ? { linkedInboxAccountId: linkedId } : {}),
            ...(cc.length > 0 ? { cc } : {}),
            ...(bcc.length > 0 ? { bcc } : {}),
          })
        : await actions.sendEmail(uid, to, subject, body);
  } catch (err) {
    // A throw may come after the mail left: the receipt says "unknown", never "refused".
    if (receipt) await settleSendReceipt(receipt, uid, { status: "UNKNOWN" });
    if (!(err instanceof SendOutcomeUnknownError)) throw err;
    // The provider could not say whether the message went out (a linked
    // Outlook mailbox, step B0b). The user is told not to simply retry.
    captureDbFailure("[EMAIL] send outcome unknown", err, {
      tags: { scope: "email.send.send-outcome-unknown" },
      extra: { userId: uid },
    });
    return { kind: "outcome_unknown" };
  }
  if (receipt) await settleSendReceipt(receipt, uid, outcomeOfSend(result));
  // A linked mailbox whose provider cannot send from Klorn: 501, as the reply
  // route answers (the primary Google inbox never returns this).
  if (result && "unsupported" in result) return { kind: "unsupported", error: result.error };
  if (result && "error" in result) return { kind: "refused", result };
  // Manual send = genuine engagement with this recipient (an importance-graph
  // edge). Only user-initiated routes record this — never the auto-reply path.
  for (const recipient of [to, ...cc, ...bcc]) {
    await recordContactEngagement(uid, recipient, "outbound");
  }
  if (original) {
    // The answered mail's reply chip flips to "replied" and its decision-ledger
    // row is stamped REPLIED (lane quality), as POST /:id/reply records them.
    await markEmailReplied(uid, original.id);
    noteEmailOutcome(uid, original.id, "REPLIED");
  }
  // A thread I am now waiting on (sent-messages.ts). The thread the provider
  // reports wins: the user may have edited the subject, and Gmail starts a new
  // thread when it no longer matches. Without one (IMAP), the original's.
  if ("success" in result && result.success && result.messageId) {
    await recordSentMessage(uid, {
      gmailId: result.messageId,
      threadId: result.threadId ?? threading?.threadId ?? null,
      to,
      subject,
      sentAt: new Date(),
      inbox: linkedId ?? "primary",
      origin: "user",
      text: body,
    });
  }
  const response = result as Record<string, unknown>;
  return {
    kind: "sent",
    response: receipt ? { ...response, receipt: sendReceiptWire(receipt) } : response,
  };
}

export interface ComposedMessageInput {
  userId: string;
  to: string;
  subject: string;
  body: string;
  attachments: MailAttachment[];
  /** Cc / Bcc (COMPOSE_V2), validated by the route; absent or [] = none. */
  cc?: readonly string[];
  bcc?: readonly string[];
  /** The caller's own LinkedInboxAccount id, or null for the primary inbox (A1). */
  linkedId: string | null;
  /** The answered mail (COMPOSE_V2 `inReplyToEmailId`), or null/absent. */
  original?: AnsweredEmail | null;
}

/**
 * POST /compose's provider call and bookkeeping. Attachments are covered by the
 * payload hash (sha256 of each file, COMPOSE_V2), so the receipt is written here
 * under the same flag as /send, from the bytes about to leave, and verified
 * against them; a cancelled held send leaves none.
 */
export async function sendComposedMessage(input: ComposedMessageInput): Promise<ManualSendOutcome> {
  const { userId: uid, to, subject, body, attachments, linkedId } = input;
  const original = input.original ?? null;
  const cc = input.cc ?? [];
  const bcc = input.bcc ?? [];
  const hasExtra = cc.length > 0 || bcc.length > 0;
  const payload = {
    to,
    subject,
    body,
    ...(cc.length > 0 ? { cc } : {}),
    ...(bcc.length > 0 ? { bcc } : {}),
    ...(attachments.length > 0 ? { attachments: digestAttachments(attachments) } : {}),
  };
  let result: SendMailResult;
  let receipt: SendReceiptHandle | null = null;
  try {
    const actions = await mailActionsFor(uid, linkedId);
    // A reply threads into the original only when it lives on the account
    // this message leaves from, as /send does.
    const threading: ReplyThreading | null =
      original && (original.linkedInboxAccountId ?? null) === linkedId
        ? await resolveReplyThreading(actions, uid, original)
        : null;
    try {
      receipt = await openSendReceipt({
        userId: uid,
        route: "compose",
        ...payload,
        inbox: linkedId ?? "primary",
        emailId: original?.id ?? null,
      });
    } catch (err) {
      captureDbFailure("[EMAIL] compose receipt open failed", err, {
        tags: { scope: "email.compose.receipt" },
        extra: { userId: uid },
      });
      return { kind: "receipt_unavailable" };
    }
    if (receipt) await verifySendOrRefuse(receipt, uid, payload);
    // The primary inbox keeps the exact call it always made; a linked one gets
    // its id in the options so the provider sends with THAT account (A1).
    result =
      linkedId || threading || hasExtra
        ? await actions.sendEmail(uid, to, subject, body, attachments, {
            ...threading,
            ...(linkedId ? { linkedInboxAccountId: linkedId } : {}),
            ...(cc.length > 0 ? { cc } : {}),
            ...(bcc.length > 0 ? { bcc } : {}),
          })
        : await actions.sendEmail(uid, to, subject, body, attachments);
  } catch (err) {
    if (err instanceof ActionReceiptMismatchError) throw err;
    // A throw after the receipt was written may come after the mail left.
    if (receipt) await settleSendReceipt(receipt, uid, { status: "UNKNOWN" });
    if (err instanceof SendOutcomeUnknownError) {
      captureDbFailure("[EMAIL] compose outcome unknown", err, {
        tags: { scope: "email.compose.send-outcome-unknown" },
        extra: { userId: uid },
      });
      return { kind: "outcome_unknown" };
    }
    // A non-auth Gmail failure (timeout, 5xx) would otherwise surface as an
    // untagged 500. Tag it with send context so it's diagnosable.
    logDbFailure("[EMAIL] compose sendEmail threw", err, {
      level: "error",
      ids: { userId: uid },
    });
    captureDbFailure("[EMAIL] compose sendEmail threw", err, {
      tags: { scope: "email.compose.send" },
      extra: { userId: uid, attachedCount: attachments.length },
    });
    return { kind: "failed" };
  }
  if (receipt) await settleSendReceipt(receipt, uid, outcomeOfSend(result));
  if (result && "unsupported" in result) return { kind: "unsupported", error: result.error };
  if (result && "error" in result) return { kind: "refused", result };
  for (const recipient of [to, ...cc, ...bcc]) {
    await recordContactEngagement(uid, recipient, "outbound");
  }
  if (original) {
    await markEmailReplied(uid, original.id);
    noteEmailOutcome(uid, original.id, "REPLIED");
  }
  if ("success" in result && result.success && result.messageId) {
    await recordSentMessage(uid, {
      gmailId: result.messageId,
      threadId: result.threadId ?? original?.threadId ?? null,
      to,
      subject,
      sentAt: new Date(),
      inbox: linkedId ?? "primary",
      origin: "user",
      text: body,
    });
  }
  const response: Record<string, unknown> = { ...result, attachedCount: attachments.length };
  return {
    kind: "sent",
    response: receipt ? { ...response, receipt: sendReceiptWire(receipt) } : response,
  };
}

/** The user's own sent mail by its provider id, or null when it is not theirs. */
export async function loadFollowedMessage(
  userId: string,
  gmailId: string,
): Promise<FollowedMessage | null> {
  const row = await prisma.sentMessage.findFirst({
    where: { userId, gmailId },
    select: { gmailId: true, threadId: true, inbox: true },
  });
  return row
    ? {
        gmailId: row.gmailId,
        threadId: row.threadId,
        linkedInboxAccountId: row.inbox === "primary" ? null : row.inbox,
      }
    : null;
}

/** The answered mail again, at send time (a held send re-reads it; it may be gone). */
export function reloadAnsweredEmail(
  userId: string,
  emailId: string,
): Promise<AnsweredEmail | null> {
  return prisma.emailMessage.findFirst({
    where: { id: emailId, userId },
    select: { id: true, gmailId: true, threadId: true, linkedInboxAccountId: true },
  });
}
