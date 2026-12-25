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
 * The web shows the forwarded text itself first (GET /:id/forward) and sends its
 * hash back (`confirmedTextHash`). Its receipt then also covers the message as it
 * leaves: subject, whole text and every file's bytes. The message is built once,
 * before the undo hold (send-queue.ts), so what is held is what was shown.
 *
 * The forward leaves from the inbox the mail arrived in (multi-inbox rule) and
 * starts a new thread. The original's attachments go along when the user picks
 * them (`attachmentIds`, stage 2b-3): which ones is part of the hash, their
 * bytes are fetched from the mail's own mailbox at send time. The response says
 * how many were left behind.
 */

import crypto from "node:crypto";
import type { SendReceiptWire } from "@klorn/contract";
import { prisma } from "../db.js";
import {
  forwardExternalPayloadHash,
  mintReceipt,
  verifyReceipt,
} from "../judge/attention-floor.js";
import { recordContactEngagement } from "../learning/contact-engagement.js";
import { captureDbFailure } from "../report-db-failure.js";
import { openAttachmentSource } from "./attachment-bytes.js";
import {
  digestAttachments,
  normalizeAttachmentMime,
  safeAttachmentFilename,
} from "./attachment-digest.js";
import { coercePlainBody, htmlToPlainText } from "./email-text.js";
import { isImapMessageId } from "./imap-message-id.js";
import { canSendFrom, mailActionsFor } from "./providers/dispatch.js";
import { SendOutcomeUnknownError } from "./providers/send-outcome-unknown.js";
import type { MailAttachment, SendMailResult } from "./providers/types.js";
import { outcomeOfSend, type SendReceiptHandle, settleSendReceipt } from "./send-receipt.js";
import { recordSentMessage } from "./sent-messages.js";
import { MAX_STORED_BODY_CHARS } from "./stored-mail-text.js";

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

/** What a forward sends besides the note, as the web shows it before sending. */
export interface ForwardText {
  subject: string;
  /** The header block and the original's text. */
  text: string;
  /** False when Klorn holds only the start of the mail (a snippet, or a body cut at the storage cap). */
  complete: boolean;
}

/** Ids of mail that came to the user's Klorn address (klorn-inbound-map.ts klornMessageId). */
const KLORN_ID_PREFIX = "klorn:";

/**
 * Only IMAP and the Klorn mailbox cut a stored body (stored-mail-text.ts): a Gmail or
 * Outlook mail of any length is held whole. The cut can stop one short of the cap,
 * never inside a surrogate pair.
 */
function cutAtStorage(mail: Pick<ForwardedEmail, "gmailId" | "body">): boolean {
  if (!isImapMessageId(mail.gmailId) && !mail.gmailId.startsWith(KLORN_ID_PREFIX)) return false;
  return (mail.body?.length ?? 0) >= MAX_STORED_BODY_CHARS - 1;
}

export function forwardText(mail: ForwardedEmail): ForwardText {
  return {
    subject: forwardSubject(mail.subject),
    text: buildForwardBody(mail, ""),
    complete: Boolean(mail.body?.trim() || mail.htmlBody?.trim()) && !cutAtStorage(mail),
  };
}

/**
 * The mailboxes Forward is offered for: those proven from the route to the wire
 * (forward-wire tests). Outlook is not among them: Graph's JSON send caps a
 * message near 4 MB and no real Outlook mailbox has sent one yet.
 */
const FORWARD_PROVIDERS: ReadonlySet<string> = new Set(["GOOGLE", "NAVER", "ICLOUD"]);

/** Whether the reader may offer Forward for a mail of this inbox right now. */
export async function canForwardFrom(
  userId: string,
  linkedInboxAccountId: string | null,
): Promise<boolean> {
  if (!linkedInboxAccountId) return true;
  const row = await prisma.linkedInboxAccount.findFirst({
    where: { id: linkedInboxAccountId, userId },
    select: { provider: true },
  });
  if (!row || !FORWARD_PROVIDERS.has(row.provider)) return false;
  return canSendFrom(userId, linkedInboxAccountId);
}

/** Names the text a sender was shown; the same mail gives the same hash until its row changes. */
export function forwardTextHash(mail: ForwardedEmail): string {
  const { subject, text } = forwardText(mail);
  return crypto
    .createHash("sha256")
    .update(JSON.stringify([subject, text]))
    .digest("hex");
}

export interface ForwardPayload {
  gmailId: string;
  to: string;
  note: string;
  cc: readonly string[];
  bcc: readonly string[];
  /** EmailAttachment ids of this mail to carry along; [] = none. */
  attachmentIds: readonly string[];
}

/** The message as it leaves. Built once, before any hold, and never again. */
export interface ForwardMessage {
  subject: string;
  body: string;
  /** The picked attachments' bytes (loadForwardAttachments), in payload order. */
  attachments: MailAttachment[];
}

/** The hash a forward's receipt carries (and the device shows). */
export function forwardPayloadHash(payload: ForwardPayload, message?: ForwardMessage): string {
  return forwardExternalPayloadHash({
    ...(message
      ? {
          content: {
            subject: message.subject,
            body: message.body,
            attachments: digestAttachments(message.attachments),
          },
        }
      : {}),
    gmailId: payload.gmailId,
    to: payload.to,
    note: payload.note,
    cc: payload.cc,
    bcc: payload.bcc,
    attachmentIds: payload.attachmentIds,
  });
}

/** Most files one forward carries (POST /compose's cap). */
export const MAX_FORWARD_ATTACHMENTS = 10;
/**
 * Raw-byte total. Under /compose's 25 MB: a forward holds its files in the
 * server's memory several times over, and the server has 1 GB.
 */
export const MAX_FORWARD_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const ATTACHMENT_FETCH_FAILED =
  "An attachment could not be read from your mailbox. Nothing was sent.";

export type ForwardAttachments =
  | { ok: true; attachments: MailAttachment[] }
  | {
      ok: false;
      status: 400 | 409 | 413 | 422;
      error: string;
      /** The name of the file that could not be read, when it was one file. */
      file?: string;
    };

/**
 * The picked attachments' bytes, from the mail's own mailbox. Every id must be
 * an attachment of THIS mail and the caller's (else 400, nothing sent); a total
 * over the cap is refused before any byte is fetched when the stored sizes say
 * so, and again after.
 */
export async function loadForwardAttachments(
  userId: string,
  mail: {
    id: string;
    gmailId: string;
    linkedInboxAccountId: string | null;
    messageIdHeader?: string | null;
  },
  ids: readonly string[],
): Promise<ForwardAttachments> {
  if (ids.length === 0) return { ok: true, attachments: [] };
  const rows = await prisma.emailAttachment.findMany({
    where: { userId, emailId: mail.id, id: { in: [...ids] } },
    select: {
      id: true,
      gmailAttachmentId: true,
      partKey: true,
      filename: true,
      mimeType: true,
      size: true,
    },
  });
  if (rows.length !== ids.length) {
    return { ok: false, status: 400, error: "An attachment is not part of this email." };
  }
  const tooLarge = {
    ok: false as const,
    status: 413 as const,
    error: `Attachments exceed the ${MAX_FORWARD_ATTACHMENT_BYTES / (1024 * 1024)} MB total limit.`,
  };
  if (rows.reduce((sum, row) => sum + (row.size ?? 0), 0) > MAX_FORWARD_ATTACHMENT_BYTES) {
    return tooLarge;
  }
  const source = await openAttachmentSource(userId, mail);
  if (!source.ok) return { ok: false, status: source.status, error: source.error };
  // In the order the user picked them (the hash sorts; the MIME keeps it).
  const byId = new Map(rows.map((row) => [row.id, row]));
  const attachments: MailAttachment[] = [];
  let total = 0;
  for (const id of ids) {
    const row = byId.get(id);
    if (!row) return { ok: false, status: 400, error: "An attachment is not part of this email." };
    let fetched: Awaited<ReturnType<typeof source.fetch>>;
    try {
      fetched = await source.fetch(row);
    } catch (err) {
      // The mailbox refused or dropped the call: never forward without the file.
      captureDbFailure("[EMAIL] forward attachment fetch failed", err, {
        tags: { scope: "email.forward.attachment" },
        extra: { userId },
      });
      return { ok: false, status: 422, error: ATTACHMENT_FETCH_FAILED, file: row.filename };
    }
    if (!fetched.ok) {
      // 422, never a 502: the apps read a 502 on a send as "it may have gone out".
      return fetched.status === 413
        ? { ok: false, status: 413, error: fetched.error, file: row.filename }
        : { ok: false, status: 422, error: ATTACHMENT_FETCH_FAILED, file: row.filename };
    }
    total += fetched.bytes.length;
    if (total > MAX_FORWARD_ATTACHMENT_BYTES) return tooLarge;
    attachments.push({
      filename: safeAttachmentFilename(row.filename),
      mimeType: normalizeAttachmentMime(row.mimeType),
      content: fetched.bytes,
    });
  }
  return { ok: true, attachments };
}

/** Write the receipt before anything leaves. Throws when the row cannot be written. */
export async function recordForwardReceipt(input: {
  userId: string;
  emailId: string;
  inbox: string;
  payload: ForwardPayload;
  payloadHash: string;
}): Promise<SendReceiptHandle> {
  const { payloadHash } = input;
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
  mail: Pick<ForwardedEmail, "id" | "gmailId" | "linkedInboxAccountId">;
  payload: ForwardPayload;
  message: ForwardMessage;
  /** The receipt covers `message` byte for byte, not only the request. */
  bindContent: boolean;
  /** How many attachments the original has in all. */
  attachmentCount: number;
}): Promise<ForwardOutcome> {
  const { userId: uid, mail, payload, message } = input;
  const linkedId = mail.linkedInboxAccountId;
  const { subject, body, attachments } = message;
  const currentHash = () => forwardPayloadHash(payload, input.bindContent ? message : undefined);

  let receipt: SendReceiptHandle;
  try {
    receipt = await recordForwardReceipt({
      userId: uid,
      emailId: mail.id,
      inbox: linkedId ?? "primary",
      payload,
      payloadHash: currentHash(),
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
      currentPayloadHash: currentHash(),
    });
  } catch (err) {
    await settleSendReceipt(receipt, uid, { status: "REFUSED" });
    throw err;
  }

  const actions = await mailActionsFor(uid, linkedId);
  let result: SendMailResult;
  try {
    result = await actions.sendEmail(uid, payload.to, subject, body, attachments, {
      ...(linkedId ? { linkedInboxAccountId: linkedId } : {}),
      ...(payload.cc.length > 0 ? { cc: payload.cc } : {}),
      ...(payload.bcc.length > 0 ? { bcc: payload.bcc } : {}),
      ...(attachments.length > 0 ? { filesAsBytes: true as const } : {}),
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
      attachedCount: attachments.length,
      omittedAttachments: Math.max(0, input.attachmentCount - attachments.length),
      receipt: forwardReceiptWire(receipt),
    },
  };
}
