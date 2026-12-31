/**
 * Email mutation routes — send, read/unread, star/unstar, delete, archive,
 * and their corresponding undo handlers.
 *
 * Split out of routes/email.ts so the Gmail-side write surface lives in one
 * place. Registered by emailRoutes() against the same `/api/email` prefix so
 * client paths stay byte-identical.
 */

import multipart from "@fastify/multipart";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { recordEvent } from "../analytics.js";
import { getUserId, requireAuth } from "../auth.js";
import { requireOwnSend } from "../billing/entitlement-guard.js";
import { composeV2OpenTo, peopleHomeOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { sendEmailPayloadHash } from "../judge/attention-floor.js";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { digestAttachments, normalizeAttachmentMime } from "../mail/attachment-digest.js";
import { MAX_MAIL_FILES_BYTES } from "../mail/attachment-turn.js";
import { sendNoRoom, takeSendRoom } from "../mail/free-send-limit.js";
import { dropKeptOfDeleted } from "../mail/kept-rows.js";
import { closeLeftInboxAttention, removeLeftInboxRow } from "../mail/left-inbox.js";
import {
  ClientGoneError,
  inUploadTurn,
  readInTime,
  UPLOAD_TOO_SLOW,
  UploadTooSlowError,
} from "../mail/mail-upload.js";
import {
  type AnsweredEmail,
  type FollowedMessage,
  loadFollowedMessage,
  sendComposedMessage,
  sendNewMessage,
} from "../mail/manual-send.js";
import { checkExtraRecipients } from "../mail/outbound-message.js";
import { cannotSendAnswer, canSendFrom, mailActionsFor } from "../mail/providers/dispatch.js";
import { imapRefusal, isImapFamily } from "../mail/providers/error-semantics.js";
import { logProviderSoftFailure } from "../mail/providers/log-soft-failure.js";
import { SEND_OUTCOME_UNKNOWN_MESSAGE } from "../mail/providers/send-outcome-unknown.js";
import type { MailAttachment } from "../mail/providers/types.js";
import { holdCompose, holdSend, sendDelayFor } from "../mail/send-queue.js";
import { receiptUnavailable } from "../mail/send-receipt.js";
import { noteEmailBellRowsRead } from "../notify/email-bell.js";
import { type PublicFailure, publicFailure } from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { safeAttachmentFilename } from "./email.js";
import { completeUndo, resolveUndoInbox } from "./email-undo.js";

// The raw-byte total stays under what mail providers take once it is encoded
// (attachment-turn.ts), and the count is capped so one request can't fan out
// unbounded parts.
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = MAX_MAIL_FILES_BYTES;
const MAX_ATTACHMENT_MB = MAX_ATTACHMENT_BYTES / (1024 * 1024);
// Email bodies are small, but a generous field cap avoids truncating a long
// plain-text draft mid-send.
const MAX_FIELD_BYTES = 2 * 1024 * 1024;

/**
 * Attachment MIME allowlist (5.2.1 hardening). The declared type is
 * client-supplied and trivially spoofable, so this is hygiene, not the
 * defense — attachments are never executed server-side and receiving mail
 * providers rescan them. application/octet-stream stays allowed because it
 * is the universal fallback for clients that don't sniff types; the list's
 * job is to reject explicitly-declared executable/script types.
 */
const ALLOWED_ATTACHMENT_MIME_PREFIXES = [
  "image/",
  "video/",
  "audio/",
  "text/",
  "font/",
  // Office & OpenDocument families (docx/xlsx/pptx/odt/ods/odp…). Deliberately
  // NOT the bare "application/vnd.ms-" prefix: that would also match the
  // macro-enabled formats (.docm/.xlsm/.pptm — the classic phishing payload)
  // and .chm, which are exactly what this list exists to reject.
  "application/vnd.openxmlformats-officedocument.",
  "application/vnd.oasis.opendocument.",
] as const;

const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  "application/octet-stream",
  "application/pdf",
  "application/json",
  "application/xml",
  "application/rtf",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.ms-outlook",
  "message/rfc822",
  "application/zip",
  "application/gzip",
  "application/x-tar",
  "application/x-7z-compressed",
  "application/x-rar-compressed",
  "application/vnd.rar",
  "application/x-bzip2",
  "application/epub+zip",
  // iWork: modern canonical types + the legacy UTI-derived strings
  "application/vnd.apple.pages",
  "application/vnd.apple.numbers",
  "application/vnd.apple.keynote",
  "application/x-iwork-pages-sffpages",
  "application/x-iwork-numbers-sffnumbers",
  "application/x-iwork-keynote-sffkey",
]);

function isAllowedAttachmentMime(mimeType: string): boolean {
  if (ALLOWED_ATTACHMENT_MIME_TYPES.has(mimeType)) return true;
  return ALLOWED_ATTACHMENT_MIME_PREFIXES.some((prefix) => mimeType.startsWith(prefix));
}

interface EmailUndoBody {
  gmailId?: unknown;
  linkedInboxAccountId?: unknown;
}

function resolveUndoGmailId(pathId: string, body: unknown): string {
  const parsedBody = (body || {}) as EmailUndoBody;
  if (typeof parsedBody.gmailId === "string" && parsedBody.gmailId.trim()) {
    return parsedBody.gmailId.trim();
  }
  return pathId;
}

// Undo happens AFTER the local row was deleted (archive/trash), so we can't look
// up the account — the client that did the action passes it back for the undo so
// the restore hits the right inbox. Absent: resolveUndoInbox (email-undo.ts) finds
// it from what the id itself or a recorded move says, and only a plain Gmail id
// with nothing else to go on is the primary.
function resolveUndoLinkedInbox(body: unknown): string | null {
  const parsedBody = (body || {}) as EmailUndoBody;
  return typeof parsedBody.linkedInboxAccountId === "string" &&
    parsedBody.linkedInboxAccountId.trim()
    ? parsedBody.linkedInboxAccountId.trim()
    : null;
}

/**
 * A thrown provider call as the client sees it: "<Verb> failed." plus the
 * fixed sentence for its code (public-failure.ts). Never the provider's
 * message, which can quote the mail.
 */
function providerActionFailure(verb: "Delete" | "Archive" | "Undo", err: unknown): PublicFailure {
  const failure = publicFailure(err, "mail");
  return { error: `${verb} failed. ${failure.error}`, code: failure.code };
}

const UNDO_ACCOUNT_UNKNOWN =
  "Could not find the account this mail belongs to. Reconnect it in Settings, then try again.";

/** Longest id accepted for a linked inbox (ids are UUIDs; the cap only bounds input). */
const MAX_LINKED_INBOX_ID_LENGTH = 128;

type SendInbox =
  | { kind: "primary" }
  | { kind: "linked"; id: string }
  | { kind: "invalid" }
  | { kind: "not_found" };

/**
 * Which account a new message (POST /send) leaves from. Absent, null or
 * "primary" is the primary inbox, exactly as before the field existed. Any other
 * value must be the id of a LinkedInboxAccount the CALLER owns: the row is read
 * by id AND userId, so another user's id is not_found — never a silent fall back
 * to the primary inbox, which would send from an account the user did not pick.
 * On a reply that names no account, the value is the answered mail's own inbox
 * (sendAccountValue), checked the same way.
 */
async function resolveSendInbox(userId: string, value: unknown): Promise<SendInbox> {
  if (value === undefined || value === null || value === "primary") return { kind: "primary" };
  if (typeof value !== "string") return { kind: "invalid" };
  const id = value.trim();
  if (!id || id.length > MAX_LINKED_INBOX_ID_LENGTH) return { kind: "invalid" };
  const row = await prisma.linkedInboxAccount.findFirst({
    where: { id, userId },
    select: { id: true },
  });
  return row ? { kind: "linked", id: row.id } : { kind: "not_found" };
}

/** Longest mail id accepted (EmailMessage ids are UUIDs; the cap only bounds input). */
const MAX_EMAIL_ID_LENGTH = 128;
/** Provider message ids are longer (Outlook, "naver-imap:…"). */
const MAX_SENT_ID_LENGTH = 512;

type AnsweredEmailLookup =
  | { kind: "none" }
  | { kind: "found"; email: AnsweredEmail }
  | { kind: "invalid" }
  | { kind: "not_found" };

/**
 * The mail a POST /send answers (`inReplyToEmailId`, the web AI-draft reply,
 * whose to / subject / body the user may have edited). Absent or null: a new
 * message, exactly as before the field existed. Otherwise it must be the
 * EmailMessage id of the CALLER's own mail: the row is read by id AND userId,
 * so another user's id is not_found and the route refuses before anything is
 * sent — that id can never be threaded into, reply-chipped or stamped.
 */
async function resolveAnsweredEmail(userId: string, value: unknown): Promise<AnsweredEmailLookup> {
  if (value === undefined || value === null) return { kind: "none" };
  if (typeof value !== "string") return { kind: "invalid" };
  const id = value.trim();
  if (!id || id.length > MAX_EMAIL_ID_LENGTH) return { kind: "invalid" };
  const email = await prisma.emailMessage.findFirst({
    where: { id, userId },
    select: { id: true, gmailId: true, threadId: true, linkedInboxAccountId: true },
  });
  return email ? { kind: "found", email } : { kind: "not_found" };
}

/**
 * The account value a POST /send resolves (resolveSendInbox). An account the
 * caller names — a linked inbox id or "primary" — is their choice and wins. None
 * named (absent or null) on a reply: the inbox the answered mail arrived in, the
 * account POST /:id/reply sends from, so the reply leaves from the address it was
 * written to (the web AI-draft panel names none). That id then passes the same
 * caller-scoped check as a named one: a tag for an inbox the caller no longer
 * owns (unlinked; the tag has no FK) is not_found, never a silent primary send.
 * Neither a reply nor an account named: the primary inbox, as before.
 */
/**
 * The body's cc / bcc (COMPOSE_V2): absent, null or [] = none. While the flag is
 * closed to the caller a non-empty list is refused, never dropped: a send must
 * not leave with fewer recipients than the user confirmed. Each address is one
 * plain address (checkExtraRecipients), deduplicated against To and each other.
 */
export function parseExtraRecipients(
  userId: string,
  to: string,
  cc: unknown,
  bcc: unknown,
): { cc: string[]; bcc: string[] } | { error: string } {
  const list = (value: unknown): unknown[] | null =>
    value === undefined || value === null ? [] : Array.isArray(value) ? value : null;
  const ccList = list(cc);
  const bccList = list(bcc);
  if (!ccList || !bccList) return { error: "cc and bcc must be lists of addresses." };
  if (ccList.length === 0 && bccList.length === 0) return { cc: [], bcc: [] };
  if (!composeV2OpenTo(userId)) return { error: "Cc and Bcc are not available yet." };
  if (typeof to !== "string") return { error: "to must be an address." };
  return checkExtraRecipients(to, { cc: ccList as string[], bcc: bccList as string[] });
}

export const COMPOSE_HASH_MISMATCH_MESSAGE =
  "What would be sent no longer matches what you confirmed. Nothing was sent.";

/**
 * POST /compose's COMPOSE_V2 form fields. `cc` / `bcc` are JSON lists of
 * addresses (a form field is one string); `inReplyToEmailId` and
 * `confirmedHash` as on /send and /:id/forward. All absent = the compose this
 * route always was. While COMPOSE_V2 is closed to the caller, any of them is
 * refused rather than ignored.
 */
export function parseComposeV2Fields(
  userId: string,
  to: string,
  fields: Record<string, string>,
):
  | { cc: string[]; bcc: string[]; inReplyToEmailId: string | null; confirmedHash: string | null }
  | { error: string } {
  const json = (raw: string | undefined): unknown => {
    if (raw === undefined || raw === "") return undefined;
    try {
      return JSON.parse(raw);
    } catch {
      return "invalid";
    }
  };
  const extra = parseExtraRecipients(userId, to, json(fields.cc), json(fields.bcc));
  if ("error" in extra) return extra;
  const inReply = fields.inReplyToEmailId?.trim() || null;
  const hash = fields.confirmedHash?.trim() || null;
  if ((inReply || hash) && !composeV2OpenTo(userId)) {
    return { error: "This compose option is not available yet." };
  }
  if (hash && !/^[0-9a-f]{64}$/.test(hash)) {
    return { error: "confirmedHash must be a sha256 hex digest." };
  }
  return { ...extra, inReplyToEmailId: inReply, confirmedHash: hash };
}

function sendAccountValue(named: unknown, original: AnsweredEmail | null): unknown {
  return named ?? original?.linkedInboxAccountId ?? null;
}

/** The 404 when the account was derived from the answered mail and is gone. */
const ANSWERED_INBOX_UNLINKED_MESSAGE = "The inbox this email arrived in is no longer connected.";

/** The fields and files of a new mail, or the refusal its first bad part calls for. */
async function readComposeForm(request: FastifyRequest) {
  const fields: Record<string, string> = {};
  const attachments: MailAttachment[] = [];
  let totalBytes = 0;
  for await (const part of request.parts()) {
    if (part.type === "file") {
      const mimeType = normalizeAttachmentMime(part.mimetype);
      if (!isAllowedAttachmentMime(mimeType)) {
        // Drain the rejected part before replying — an unconsumed part
        // backpressures busboy and can hang the connection until the
        // idle timeout (same idiom as @fastify/multipart's own
        // streamToNull on its internal rejections).
        part.file.resume();
        return { status: 415 as const, error: `Attachment type not allowed: ${mimeType}` };
      }
      // toBuffer() respects the fileSize limit and throws when exceeded.
      const content = await part.toBuffer();
      totalBytes += content.length;
      if (totalBytes > MAX_ATTACHMENT_BYTES) {
        return {
          status: 413 as const,
          error: `Attachments exceed the ${MAX_ATTACHMENT_MB} MB total limit.`,
        };
      }
      attachments.push({
        filename: safeAttachmentFilename(part.filename || "attachment"),
        mimeType,
        content,
      });
    } else {
      fields[part.fieldname] = typeof part.value === "string" ? part.value : String(part.value);
    }
  }
  return { status: 200 as const, fields, attachments };
}

/** Read a new mail, then hold it or send it at once. The request has its turn (mail-upload.ts). */
async function composeInTurn(request: FastifyRequest, reply: FastifyReply) {
  const uid = getUserId(request);
  let form: Awaited<ReturnType<typeof readComposeForm>>;
  try {
    form = await readInTime(request, () => readComposeForm(request));
  } catch (err) {
    if (err instanceof UploadTooSlowError) return reply.code(408).send(UPLOAD_TOO_SLOW);
    // Nothing failed here and nobody reads the answer: no log line, no Sentry.
    if (err instanceof ClientGoneError) return reply.code(400).send();
    const code = err instanceof Error ? (err as Error & { code?: string }).code : undefined;
    if (code === "FST_REQ_FILE_TOO_LARGE") {
      return reply
        .code(413)
        .send({ error: `Each attachment must be under ${MAX_ATTACHMENT_MB} MB.` });
    }
    if (code === "FST_FILES_LIMIT") {
      return reply.code(413).send({ error: `You can attach at most ${MAX_ATTACHMENTS} files.` });
    }
    if (
      code === "FST_FIELDS_LIMIT" ||
      code === "FST_PARTS_LIMIT" ||
      code === "FST_PROTO_VIOLATION" ||
      code === "FST_INVALID_MULTIPART_CONTENT_TYPE"
    ) {
      return reply.code(400).send({ error: "Malformed message form data." });
    }
    // Unknown parse failure — never swallow: log a signal and report.
    logDbFailure("[EMAIL] compose multipart parse failed", err, {
      level: "error",
      ids: { userId: uid },
    });
    captureDbFailure("[EMAIL] compose multipart parse failed", err, {
      tags: { scope: "email.compose.multipart" },
      extra: { userId: uid },
    });
    return reply.code(400).send({ error: "Could not read the message form data." });
  }
  if (form.status !== 200) return reply.code(form.status).send({ error: form.error });
  const { fields, attachments } = form;

  const to = (fields.to || "").trim();
  const subject = (fields.subject || "").trim();
  const body = fields.body ?? "";
  if (!to || !subject || !body.trim()) {
    return reply.code(400).send({ error: "Missing required fields: to, subject, body" });
  }

  // COMPOSE_V2 fields: cc / bcc (JSON lists), the answered mail and the
  // hash the device confirmed. Refused, never dropped, while closed.
  const v2 = parseComposeV2Fields(uid, to, fields);
  if ("error" in v2) return reply.code(400).send({ error: v2.error });
  const extra = { cc: v2.cc, bcc: v2.bcc };

  const answered = await resolveAnsweredEmail(uid, v2.inReplyToEmailId);
  if (answered.kind === "invalid") {
    return reply.code(400).send({ error: "inReplyToEmailId must be an email id." });
  }
  if (answered.kind === "not_found") {
    return reply.code(404).send({ error: "Email not found" });
  }
  const original = answered.kind === "found" ? answered.email : null;

  // A1: the account the new message leaves from, by the same rules and
  // ownership guard as POST /send (resolveSendInbox): absent / "primary" =
  // the primary inbox (on a reply, the answered mail's inbox); another
  // user's id is 404, never a silent primary send.
  const accountValue = sendAccountValue(fields.linkedInboxAccountId, original);
  const inbox = await resolveSendInbox(uid, accountValue);
  if (inbox.kind === "invalid") {
    return reply.code(400).send({ error: "linkedInboxAccountId must be a linked inbox id." });
  }
  if (inbox.kind === "not_found") {
    const derived = accountValue !== fields.linkedInboxAccountId;
    return reply
      .code(404)
      .send({ error: derived ? ANSWERED_INBOX_UNLINKED_MESSAGE : "Linked inbox not found" });
  }
  const linkedId = inbox.kind === "linked" ? inbox.id : null;

  // The device's confirm sheet hashed what it showed (attachments as
  // sha256 digests): any difference from these bytes refuses, nothing sent.
  if (
    v2.confirmedHash &&
    v2.confirmedHash !==
      sendEmailPayloadHash({
        to,
        subject,
        body,
        cc: extra.cc,
        bcc: extra.bcc,
        attachments: digestAttachments(attachments),
      })
  ) {
    return reply.code(409).send({ error: COMPOSE_HASH_MISMATCH_MESSAGE });
  }

  const recipients = 1 + extra.cc.length + extra.bcc.length;
  // Undo send (MAIL_V3): held with its attachments, then sent by the queue.
  // Never a 202 for what cannot leave: a held send would only fail later.
  if (!(await canSendFrom(uid, linkedId))) return reply.code(501).send(cannotSendAnswer(linkedId));
  const delaySeconds = await sendDelayFor(uid);
  if (delaySeconds > 0) {
    const taken = await takeSendRoom(request, { recipients, hold: true });
    if (!taken.ok) return sendNoRoom(reply, taken);
    const { room } = taken;
    const held = await room.hold(() =>
      holdCompose({
        id: room.heldSendId,
        userId: uid,
        linkedInboxAccountId: linkedId,
        payload: {
          to,
          subject,
          body,
          ...(original ? { originalEmailId: original.id } : {}),
          ...(extra.cc.length > 0 ? { cc: extra.cc } : {}),
          ...(extra.bcc.length > 0 ? { bcc: extra.bcc } : {}),
        },
        files: attachments,
        delaySeconds,
      }),
    );
    return reply.code(202).send({ ...held, attachedCount: attachments.length });
  }

  const taken = await takeSendRoom(request, { recipients, hold: false });
  if (!taken.ok) return sendNoRoom(reply, taken);
  const outcome = await taken.room.send(() =>
    sendComposedMessage({
      userId: uid,
      to,
      subject,
      body,
      attachments,
      linkedId,
      cc: extra.cc,
      bcc: extra.bcc,
      original,
    }),
  );
  switch (outcome.kind) {
    case "failed":
      return reply.code(502).send({ error: "Failed to send the email through Gmail." });
    case "unsupported":
      return reply.code(501).send({ error: outcome.error });
    case "refused":
      return reply.code(400).send(outcome.result);
    case "receipt_unavailable":
      return reply.code(503).send(receiptUnavailable("compose"));
    case "outcome_unknown":
      return reply.code(502).send({ error: SEND_OUTCOME_UNKNOWN_MESSAGE });
    case "sent":
      return outcome.response;
  }
}

export async function registerEmailMutationsRoutes(app: FastifyInstance) {
  // Multipart parser for the compose route's file uploads. Scoped to this
  // plugin's encapsulation context, so JSON routes elsewhere are untouched.
  // Limits are the first line of defense — the plugin rejects oversized or
  // too-many-part requests before we buffer anything.
  await app.register(multipart, {
    limits: {
      fileSize: MAX_ATTACHMENT_BYTES,
      files: MAX_ATTACHMENTS,
      fields: 10,
      fieldSize: MAX_FIELD_BYTES,
    },
  });

  // POST /api/email/send — send a brand-new email (not a reply).
  // Same per-route send cap as /compose so neither route can outrun the other
  // as an abuse vector against the user's Gmail send quota.
  app.post(
    "/send",
    {
      // Mail the user wrote: Pro, and with FREE_OWN_SEND_ENABLED Free within a daily
      // limit (takeSendRoom below). The parent email plugin only uses
      // requireAppAccess, so this MUST carry its own guard.
      preHandler: [requireAuth, requireOwnSend],
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const uid = getUserId(request);
      const {
        to,
        subject,
        body,
        linkedInboxAccountId,
        inReplyToEmailId,
        followUpGmailId,
        cc,
        bcc,
      } = request.body as {
        to: string;
        subject: string;
        body: string;
        // Optional (COMPOSE_V2): extra recipients, each one address. Absent or
        // empty = the one-recipient send this route always was.
        cc?: unknown;
        bcc?: unknown;
        // Optional: the LinkedInboxAccount to send from (multi-inbox rule —
        // every mail action threads the account id end to end). "primary" = the
        // primary inbox. Absent / null = the primary inbox, as before — or, on a
        // reply (inReplyToEmailId), the inbox the answered mail arrived in.
        linkedInboxAccountId?: unknown;
        // Optional: the caller's own EmailMessage this message answers (the web
        // AI-draft reply). Absent / null = a new message, as before.
        inReplyToEmailId?: unknown;
        // Optional (PEOPLE_HOME): the caller's own sent mail this one follows
        // up, by provider id, so a reminder stays in the same conversation.
        // Ignored while the flag is closed, as any unknown field.
        followUpGmailId?: unknown;
      };

      if (!to || !subject || !body) {
        return reply.code(400).send({ error: "Missing required fields: to, subject, body" });
      }
      const extra = parseExtraRecipients(uid, to, cc, bcc);
      if ("error" in extra) return reply.code(400).send({ error: extra.error });

      const answered = await resolveAnsweredEmail(uid, inReplyToEmailId);
      if (answered.kind === "invalid") {
        return reply.code(400).send({ error: "inReplyToEmailId must be an email id." });
      }
      if (answered.kind === "not_found") {
        return reply.code(404).send({ error: "Email not found" });
      }
      const original = answered.kind === "found" ? answered.email : null;
      let followUp: FollowedMessage | null = null;
      if (followUpGmailId !== undefined && followUpGmailId !== null && peopleHomeOpenTo(uid)) {
        if (
          typeof followUpGmailId !== "string" ||
          !followUpGmailId ||
          followUpGmailId.length > MAX_SENT_ID_LENGTH ||
          original
        ) {
          return reply.code(400).send({ error: "followUpGmailId is not valid here." });
        }
        followUp = await loadFollowedMessage(uid, followUpGmailId);
        if (!followUp) return reply.code(404).send({ error: "Email not found" });
      }

      // The caller's named account, or on a reply that names none, the answered
      // mail's own inbox (sendAccountValue) — checked as the caller's either way.
      const accountValue = sendAccountValue(linkedInboxAccountId, original);
      const inbox = await resolveSendInbox(uid, accountValue);
      if (inbox.kind === "invalid") {
        return reply.code(400).send({ error: "linkedInboxAccountId must be a linked inbox id." });
      }
      if (inbox.kind === "not_found") {
        // A derived account is not_found only when the mail's inbox was unlinked.
        const derived = accountValue !== linkedInboxAccountId;
        return reply
          .code(404)
          .send({ error: derived ? ANSWERED_INBOX_UNLINKED_MESSAGE : "Linked inbox not found" });
      }
      const linkedId = inbox.kind === "linked" ? inbox.id : null;
      const recipients = 1 + extra.cc.length + extra.bcc.length;
      // Undo send (MAIL_V3): held for the user's delay, then sent by the queue
      // through the same code as below. 0 (MAIL_V3 closed: always) = at once.
      // Never a 202 for what cannot leave: a held send would only fail later.
      if (!(await canSendFrom(uid, linkedId))) {
        return reply.code(501).send(cannotSendAnswer(linkedId));
      }
      const delaySeconds = await sendDelayFor(uid);
      if (delaySeconds > 0) {
        const taken = await takeSendRoom(request, { recipients, hold: true });
        if (!taken.ok) return sendNoRoom(reply, taken);
        const { room } = taken;
        const held = await room.hold(() =>
          holdSend({
            id: room.heldSendId,
            userId: uid,
            kind: "send",
            linkedInboxAccountId: linkedId,
            payload: {
              to,
              subject,
              body,
              originalEmailId: original?.id ?? null,
              ...(followUp ? { followUpGmailId: followUp.gmailId } : {}),
              ...(extra.cc.length > 0 ? { cc: extra.cc } : {}),
              ...(extra.bcc.length > 0 ? { bcc: extra.bcc } : {}),
            },
            delaySeconds,
          }),
        );
        return reply.code(202).send(held);
      }

      const taken = await takeSendRoom(request, { recipients, hold: false });
      if (!taken.ok) return sendNoRoom(reply, taken);
      const outcome = await taken.room.send(() =>
        sendNewMessage({
          userId: uid,
          to,
          subject,
          body,
          cc: extra.cc,
          bcc: extra.bcc,
          linkedId,
          original,
          followUp,
        }),
      );
      switch (outcome.kind) {
        case "receipt_unavailable":
          return reply.code(503).send(receiptUnavailable("send"));
        case "outcome_unknown":
          return reply.code(502).send({ error: SEND_OUTCOME_UNKNOWN_MESSAGE });
        case "unsupported":
          return reply.code(501).send({ error: outcome.error });
        case "refused":
          return reply.code(400).send(outcome.result);
        case "failed":
          // /compose only; unreachable for /send (its provider throws propagate).
          return reply.code(502).send({ error: SEND_OUTCOME_UNKNOWN_MESSAGE });
        case "sent":
          return outcome.response;
      }
    },
  );

  // POST /api/email/compose — send a brand-new email with optional file
  // attachments uploaded from the user's device (multipart/form-data).
  // Fields: to, subject, body, and optionally linkedInboxAccountId (the account
  // it leaves from, A1); with COMPOSE_V2 also cc / bcc (JSON lists),
  // inReplyToEmailId and confirmedHash (parseComposeV2Fields). Files: any
  // number of `files` parts (<= cap).
  app.post(
    "/compose",
    {
      // Same gate and limit as /send.
      preHandler: [requireAuth, requireOwnSend],
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      if (!request.isMultipart()) {
        return reply.code(415).send({ error: "Expected multipart/form-data." });
      }
      return inUploadTurn(request, reply, () => composeInTurn(request, reply));
    },
  );

  // PATCH /api/email/:id/read — mark read/unread, syncs to Gmail then DB
  app.patch("/:id/read", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);
    const { isRead } = (request.body as { isRead?: boolean }) || {};
    const readVal = isRead !== false;

    const email = await prisma.emailMessage.findFirst({
      where: { userId: uid, OR: [{ id }, { gmailId: id }] },
    });
    if (!email) return reply.code(404).send({ error: "Email not found" });

    // Sync to the provider first, then update DB. An IMAP mailbox that did not
    // take the change is a failure (imapRefusal): the row stays as the mailbox has
    // it. An unsupported result is a silent local-only update, the same
    // divergence-tolerated contract as a failed Gmail sync. The provider lookup
    // lives inside the same guarded chain: even a DB blip there must degrade to
    // the local write below, never a 500.
    const refused = await mailActionsFor(uid, email.linkedInboxAccountId)
      .then(async (actions) => {
        const result = await actions.toggleRead(
          uid,
          email.gmailId,
          readVal,
          email.linkedInboxAccountId,
        );
        logProviderSoftFailure("EMAIL", email.id, result);
        return imapRefusal(actions.provider, result);
      })
      .catch((err) => {
        // Provider sync failed — still update local DB, but surface the divergence
        // (DB will say read while the mailbox still shows unread) instead of hiding it.
        logDbFailure("[EMAIL] toggleRead failed", err, { ids: { emailId: email.id } });
        captureDbFailure("[EMAIL] toggleRead failed", err, {
          tags: { scope: "email.read-sync" },
          extra: { userId: uid },
        });
        return null;
      });
    if (refused) return reply.code(502).send({ error: refused });
    await prisma.emailMessage.update({
      where: { id: email.id },
      data: { isRead: readVal },
    });
    // The Mac reader marks every mail it shows; mobile marks an unread one on
    // open. Mark-unread is not an open. A read mail's bell rows are read too.
    if (readVal) {
      noteEmailOutcome(uid, email.id, "OPENED");
      noteEmailBellRowsRead(uid, email);
    }
    return { success: true };
  });

  // PATCH /api/email/:id/star — star/unstar, syncs to Gmail
  app.patch("/:id/star", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);
    const { isStarred } = (request.body as { isStarred?: boolean }) || {};
    const starVal = isStarred !== false;

    const email = await prisma.emailMessage.findFirst({
      where: { userId: uid, OR: [{ id }, { gmailId: id }] },
    });
    if (!email) return reply.code(404).send({ error: "Email not found" });

    const refused = await mailActionsFor(uid, email.linkedInboxAccountId)
      .then(async (actions) => {
        const result = await actions.toggleStar(
          uid,
          email.gmailId,
          starVal,
          email.linkedInboxAccountId,
        );
        logProviderSoftFailure("EMAIL", email.id, result);
        return imapRefusal(actions.provider, result);
      })
      .catch((err) => {
        logDbFailure("[EMAIL] toggleStar failed", err, { ids: { emailId: email.id } });
        captureDbFailure("[EMAIL] toggleStar failed", err, {
          tags: { scope: "email.star-sync" },
          extra: { userId: uid },
        });
        return null;
      });
    if (refused) return reply.code(502).send({ error: refused });
    await prisma.emailMessage.update({
      where: { id: email.id },
      data: { isStarred: starVal },
    });
    if (starVal) noteEmailOutcome(uid, email.id, "STARRED");
    return { success: true };
  });

  // DELETE /api/email/:id — trash in Gmail, then remove from DB
  app.delete("/:id", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);

    const email = await prisma.emailMessage.findFirst({
      where: { userId: uid, OR: [{ id }, { gmailId: id }] },
    });
    if (!email) return reply.code(404).send({ error: "Email not found" });

    const actions = await mailActionsFor(uid, email.linkedInboxAccountId);

    // Try the provider first — only delete from DB if it succeeds (or not connected)
    try {
      const result = await actions.trash(uid, email.gmailId, email.linkedInboxAccountId);
      // Unsupported (NAVER since Phase 0b: no IMAP delete yet): falling into
      // the "not connected, remove locally" branch below would report success
      // while the message survives in the real mailbox — the next poll then
      // resurrects it as brand-new. Refuse loudly instead.
      if ("unsupported" in result) {
        return reply.code(501).send({ error: result.error });
      }
      if (result && "error" in result) {
        // An IMAP provider answers { error } for every failure (refused or
        // unconfirmed MOVE, renumbered mailbox): the message is still in the
        // mailbox, so the row stays. Only "not connected" may remove it locally.
        if (isImapFamily(actions.provider)) return reply.code(502).send({ error: result.error });
        // Gmail not connected — just remove from DB
        await prisma.emailMessage.deleteMany({ where: { id: email.id } });
        await closeLeftInboxAttention(uid, email.id);
        await dropKeptOfDeleted(uid, [email.id]);
        noteEmailOutcome(uid, email.id, "ARCHIVED");
        return { success: true, warning: "Gmail not connected, removed locally only" };
      }
    } catch (err) {
      logDbFailure("[EMAIL] Gmail trash failed", err, {
        level: "error",
        ids: { emailId: email.id },
      });
      return reply.code(502).send(providerActionFailure("Delete", err));
    }

    // The trash reached the mailbox. Gmail and IMAP dropped the row already;
    // Outlook did not (left-inbox.ts). The ledger keys on the id string, not the
    // row, so it still takes the stamp. Trash counts as ARCHIVED: either way the
    // mail left the inbox.
    await removeLeftInboxRow(uid, email.id);
    await closeLeftInboxAttention(uid, email.id);
    await dropKeptOfDeleted(uid, [email.id]);
    noteEmailOutcome(uid, email.id, "ARCHIVED");
    return { success: true };
  });

  // POST /api/email/:id/delete/undo — restore from Gmail trash and resync locally.
  app.post("/:id/delete/undo", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);
    const gmailId = resolveUndoGmailId(id, request.body);
    const inbox = await resolveUndoInbox(
      uid,
      gmailId,
      resolveUndoLinkedInbox(request.body),
      "TRASH",
    );
    if ("unknown" in inbox) return reply.code(409).send({ error: UNDO_ACCOUNT_UNKNOWN });
    const { linkedInboxAccountId } = inbox;

    try {
      const actions = await mailActionsFor(uid, linkedInboxAccountId);
      const result = await actions.untrash(uid, gmailId, linkedInboxAccountId);
      if ("unsupported" in result) {
        return reply.code(501).send({ error: result.error });
      }
      if (result && "error" in result) {
        return reply.code(409).send({ error: result.error });
      }
      const done = await completeUndo(uid, actions, gmailId, linkedInboxAccountId, result);
      if ("failure" in done) return reply.code(502).send({ error: done.failure });
      return done.payload;
    } catch (err) {
      logDbFailure("[EMAIL] trash undo failed", err, { level: "error", ids: { userId: uid } });
      return reply.code(502).send(providerActionFailure("Undo", err));
    }
  });

  // POST /api/email/:id/archive — remove from inbox in Gmail, then DB
  app.post("/:id/archive", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);

    const email = await prisma.emailMessage.findFirst({
      where: { userId: uid, OR: [{ id }, { gmailId: id }] },
    });
    if (!email) return reply.code(404).send({ error: "Email not found" });

    const actions = await mailActionsFor(uid, email.linkedInboxAccountId);

    try {
      const result = await actions.archive(uid, email.gmailId, email.linkedInboxAccountId);
      // Same refusal as DELETE above: no IMAP archive exists, and the local-only
      // fallback would fake success and resurrect on the next poll.
      if ("unsupported" in result) {
        return reply.code(501).send({ error: result.error });
      }
      if (result && "error" in result) {
        // Same rule as DELETE above: an IMAP { error } is a failed move, not a
        // missing account, and the row stays.
        if (isImapFamily(actions.provider)) return reply.code(502).send({ error: result.error });
        await prisma.emailMessage.deleteMany({ where: { id: email.id } });
        await closeLeftInboxAttention(uid, email.id);
        void recordEvent(uid, "queue_action", { action: "archive" });
        noteEmailOutcome(uid, email.id, "ARCHIVED");
        return { success: true, warning: "Gmail not connected, removed locally only" };
      }
    } catch (err) {
      logDbFailure("[EMAIL] Gmail archive failed", err, {
        level: "error",
        ids: { emailId: email.id },
      });
      return reply.code(502).send(providerActionFailure("Archive", err));
    }

    // Same as DELETE above: the row leaves whatever the provider.
    await removeLeftInboxRow(uid, email.id);
    await closeLeftInboxAttention(uid, email.id);
    // Retention analytics: archiving is the core "I handled this card" signal.
    void recordEvent(uid, "queue_action", { action: "archive" });
    noteEmailOutcome(uid, email.id, "ARCHIVED");
    return { success: true };
  });

  // POST /api/email/:id/archive/undo — move back to inbox and resync locally.
  app.post("/:id/archive/undo", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);
    const gmailId = resolveUndoGmailId(id, request.body);
    const inbox = await resolveUndoInbox(
      uid,
      gmailId,
      resolveUndoLinkedInbox(request.body),
      "ARCHIVE",
    );
    if ("unknown" in inbox) return reply.code(409).send({ error: UNDO_ACCOUNT_UNKNOWN });
    const { linkedInboxAccountId } = inbox;

    try {
      const actions = await mailActionsFor(uid, linkedInboxAccountId);
      const result = await actions.unarchive(uid, gmailId, linkedInboxAccountId);
      if ("unsupported" in result) {
        return reply.code(501).send({ error: result.error });
      }
      if (result && "error" in result) {
        return reply.code(409).send({ error: result.error });
      }
      const done = await completeUndo(uid, actions, gmailId, linkedInboxAccountId, result);
      if ("failure" in done) return reply.code(502).send({ error: done.failure });
      return done.payload;
    } catch (err) {
      logDbFailure("[EMAIL] archive undo failed", err, { level: "error", ids: { userId: uid } });
      return reply.code(502).send(providerActionFailure("Undo", err));
    }
  });
}
