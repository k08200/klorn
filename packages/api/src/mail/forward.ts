/**
 * Forward (POST /api/email/:id/forward, COMPOSE_V2 — mobile stage 2b-2).
 *
 * Forward is one of the three real-world actions on the deterministic floor
 * (FLOOR_ACTIONS: send / delete / forward), so unlike the manual send it is
 * never behind MANUAL_SEND_RECEIPTS_ENABLED: every forward writes its
 * `forward_external` receipt BEFORE anything leaves, the request is refused
 * when the receipt cannot be written, and the outcome is settled on the row.
 *
 * What the receipt covers is what the user confirmed on the device: WHICH mail
 * (its provider message id), the recipient, the user's own note, and Cc / Bcc
 * (forwardExternalPayloadHash). The forwarded text itself is built here from
 * the user's stored row, never taken from the request, so a client cannot
 * forward text under another mail's receipt. A client that sends the hash it
 * showed (`confirmedHash`) is refused on any difference.
 *
 * The forward leaves from the inbox the mail arrived in (multi-inbox rule) and
 * starts a new thread. The original's attachments are not carried yet (stage
 * 2b-3): the response says how many were left behind so the confirm sheet can
 * say so before the tap.
 */

import type { SendReceiptWire } from "@klorn/contract";
import { prisma } from "../db.js";
import {
  forwardExternalPayloadHash,
  mintReceipt,
  verifyReceipt,
} from "../judge/attention-floor.js";
import { recordContactEngagement } from "../learning/contact-engagement.js";
import { captureDbFailure } from "../report-db-failure.js";
import { coercePlainBody, htmlToPlainText } from "./email-text.js";
import { mailActionsFor } from "./providers/dispatch.js";
import { SendOutcomeUnknownError } from "./providers/send-outcome-unknown.js";
import type { SendMailResult } from "./providers/types.js";
import { outcomeOfSend, type SendReceiptHandle, settleSendReceipt } from "./send-receipt.js";
import { recordSentMessage } from "./sent-messages.js";

/** The longest note accepted above a forwarded mail. */
export const MAX_FORWARD_NOTE_LENGTH = 20_000;

/** A subject that already says it is a forward keeps its own prefix. */
const FORWARD_PREFIX = /^\s*(?:fwd?|fw|전달|转发|転送)\s*[:：]/i;

export function forwardSubject(subject: string): string {
  const trimmed = subject.trim();
  return FORWARD_PREFIX.test(trimmed) ? trimmed : `Fwd: ${trimmed}`;
}

/** The stored mail a forward carries (the caller's own row). */
export interface ForwardedEmail {
  id: string;
  gmailId: string;
  linkedInboxAccountId: string | null;
  from: string;
  to: string;
  cc: string | null;
  subject: string;
  receivedAt: Date;
  body: string | null;
  htmlBody: string | null;
  snippet: string | null;
}

/** The original's text as plain text: the plain part, else the HTML's projection, else the snippet. */
export function forwardedText(mail: Pick<ForwardedEmail, "body" | "htmlBody" | "snippet">): string {
  const plain = coercePlainBody(mail.body, mail.htmlBody);
  if (plain?.trim()) return plain.trim();
  if (mail.htmlBody?.trim()) {
    const projected = htmlToPlainText(mail.htmlBody).trim();
    if (projected) return projected;
  }
  return mail.snippet?.trim() ?? "";
}

/**
 * The plain-text body that leaves: the note, then the forwarded header block
 * and the original text, as mail clients write a forward. Deterministic from
 * the row and the note (dates in UTC), so a held or retried forward can never
 * differ from what the receipt names.
 */
export function buildForwardBody(mail: ForwardedEmail, note: string): string {
  const header = [
    "---------- Forwarded message ---------",
    `From: ${mail.from}`,
    `Date: ${mail.receivedAt.toUTCString()}`,
    `Subject: ${mail.subject}`,
    `To: ${mail.to}`,
    ...(mail.cc?.trim() ? [`Cc: ${mail.cc.trim()}`] : []),
  ].join("\n");
  const lead = note.trim() ? `${note.trimEnd()}\n\n` : "";
  return `${lead}${header}\n\n${forwardedText(mail)}\n`;
}

export interface ForwardPayload {
  gmailId: string;
  to: string;
  note: string;
  cc: readonly string[];
  bcc: readonly string[];
}

/** The hash a forward's receipt carries (and the device shows). */
export function forwardPayloadHash(payload: ForwardPayload): string {
  return forwardExternalPayloadHash({
    gmailId: payload.gmailId,
    to: payload.to,
    note: payload.note,
    cc: payload.cc,
    bcc: payload.bcc,
  });
}

/** Write the receipt before anything leaves. Throws when the row cannot be written. */
export async function recordForwardReceipt(input: {
  userId: string;
  emailId: string;
  inbox: string;
  payload: ForwardPayload;
}): Promise<SendReceiptHandle> {
  const payloadHash = forwardPayloadHash(input.payload);
  const receipt = mintReceipt({
    action: "forward_external",
    inputHash: "",
    payloadHash,
    target: input.payload.to.trim().toLowerCase(),
    approvedAt: new Date(),
    approvedBy: input.userId,
  });
  const row = await prisma.sendReceipt.create({
    data: {
      userId: input.userId,
      route: "forward",
      action: receipt.action,
      payloadHash,
      receipt: receipt as unknown as object,
      inbox: input.inbox,
      emailId: input.emailId,
      status: "PENDING",
    },
    select: { id: true },
  });
  return { id: row.id, receipt };
}

export function forwardReceiptWire(handle: SendReceiptHandle): SendReceiptWire {
  return {
    id: handle.id,
    v: handle.receipt.v,
    action: "forward_external",
    payloadHash: handle.receipt.payloadHash,
    approvedAt: handle.receipt.approvedAt,
  };
}

export type ForwardOutcome =
  | { kind: "receipt_unavailable" }
  | { kind: "outcome_unknown" }
  | { kind: "unsupported"; error: string }
  | { kind: "refused"; result: SendMailResult }
  | { kind: "sent"; response: Record<string, unknown> };

/**
 * Write the receipt, verify the payload against it, send from the mail's own
 * inbox and settle. Throws only what a send throws that is neither a known
 * unknown-outcome nor a refusal (the route's error handler answers 500).
 */
export async function sendForward(input: {
  userId: string;
  mail: ForwardedEmail;
  payload: ForwardPayload;
  attachmentCount: number;
}): Promise<ForwardOutcome> {
  const { userId: uid, mail, payload } = input;
  const linkedId = mail.linkedInboxAccountId;
  const subject = forwardSubject(mail.subject);
  const body = buildForwardBody(mail, payload.note);

  let receipt: SendReceiptHandle;
  try {
    receipt = await recordForwardReceipt({
      userId: uid,
      emailId: mail.id,
      inbox: linkedId ?? "primary",
      payload,
    });
  } catch (err) {
    captureDbFailure("[EMAIL] forward receipt open failed", err, {
      tags: { scope: "email.forward.receipt" },
      extra: { userId: uid },
    });
    return { kind: "receipt_unavailable" };
  }

  // The payload about to leave, verified against the receipt just written.
  try {
    verifyReceipt(receipt.receipt, {
      action: "forward_external",
      currentPayloadHash: forwardPayloadHash(payload),
    });
  } catch (err) {
    await settleSendReceipt(receipt, uid, { status: "REFUSED" });
    throw err;
  }

  const actions = await mailActionsFor(uid, linkedId);
  let result: SendMailResult;
  try {
    result = await actions.sendEmail(uid, payload.to, subject, body, [], {
      ...(linkedId ? { linkedInboxAccountId: linkedId } : {}),
      ...(payload.cc.length > 0 ? { cc: payload.cc } : {}),
      ...(payload.bcc.length > 0 ? { bcc: payload.bcc } : {}),
    });
  } catch (err) {
    await settleSendReceipt(receipt, uid, { status: "UNKNOWN" });
    if (!(err instanceof SendOutcomeUnknownError)) throw err;
    captureDbFailure("[EMAIL] forward outcome unknown", err, {
      tags: { scope: "email.forward.send-outcome-unknown" },
      extra: { userId: uid },
    });
    return { kind: "outcome_unknown" };
  }
  await settleSendReceipt(receipt, uid, outcomeOfSend(result));
  if (result && "unsupported" in result) return { kind: "unsupported", error: result.error };
  if (result && "error" in result) return { kind: "refused", result };

  for (const recipient of [payload.to, ...payload.cc, ...payload.bcc]) {
    await recordContactEngagement(uid, recipient, "outbound");
  }
  if ("success" in result && result.success && result.messageId) {
    await recordSentMessage(uid, {
      gmailId: result.messageId,
      threadId: result.threadId ?? null,
      to: payload.to,
      subject,
      sentAt: new Date(),
      inbox: linkedId ?? "primary",
      origin: "user",
    });
  }
  return {
    kind: "sent",
    response: {
      ...(result as Record<string, unknown>),
      subject,
      omittedAttachments: input.attachmentCount,
      receipt: forwardReceiptWire(receipt),
    },
  };
}
