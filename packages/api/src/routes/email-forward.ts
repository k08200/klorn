/**
 * POST /api/email/:id/forward (COMPOSE_V2_ENABLED) — forward one of the
 * caller's mails, always against a `forward_external` receipt (mail/forward.ts).
 * Dark (Fastify's default 404) while the flag is off, which is how the apps
 * learn to hide Forward.
 *
 * GET on the same path answers what would leave (subject, text) for the web to
 * show. It needs WEB_FORWARD_ENABLED as well, the switch of the web's button.
 *
 * Body: { to, note?, cc?, bcc?, attachmentIds?, confirmedHash?, confirmedTextHash?,
 * requestId? }.
 * `attachmentIds` are this mail's EmailAttachment ids to carry along. `to` is one plain address;
 * cc / bcc follow POST /send (checkExtraRecipients). `confirmedHash` is the
 * payload hash the device showed on its confirm sheet: when sent, any
 * difference from the server's hash of the same request refuses with 409 and
 * nothing is written or sent. `confirmedTextHash` is the hash GET gave with the text
 * on screen: a mail whose stored text changed since is refused the same way.
 * `requestId` is the client's id for this send: the same request sent again after
 * a lost answer is answered with the first one and never makes a second mail.
 *
 * While MAIL_V3 is open to the user the finished message is held for their undo
 * delay (202, send-queue.ts), as POST /send and /:id/reply are.
 */

import type { ForwardErrorCode, ForwardPreviewResponse } from "@klorn/contract";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireOwnSend } from "../billing/entitlement-guard.js";
import { COMPOSE_V2_FLAGS, WEB_FORWARD_FLAGS } from "../config.js";
import { prisma } from "../db.js";
import { TURN_WAIT_MS, takeAttachmentTurn } from "../mail/attachment-turn.js";
import {
  buildForwardBody,
  canForwardFrom,
  type ForwardOutcome,
  type ForwardPayload,
  forwardPayloadHash,
  forwardSubject,
  forwardText,
  forwardTextHash,
  loadForwardAttachments,
  MAX_FORWARD_ATTACHMENTS,
  MAX_FORWARD_NOTE_LENGTH,
  sendForward,
} from "../mail/forward.js";
import { type SendRoom, sendNoRoom, takeSendRoom } from "../mail/free-send-limit.js";
import { ATTACHMENTS_BUSY } from "../mail/mail-upload.js";
import { checkExtraRecipients, checkSendRecipient } from "../mail/outbound-message.js";
import { canSendFrom } from "../mail/providers/dispatch.js";
import {
  closeRequestedSend,
  holdForward,
  openRequestedSend,
  type RequestedSendReplay,
  replayRequestedSend,
  requestedSendId,
  sendDelayFor,
} from "../mail/send-queue.js";
import { receiptUnavailable } from "../mail/send-receipt.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const SEND_OUTCOME_UNKNOWN_MESSAGE =
  "We couldn't confirm whether the forward went out. Check your Sent folder before trying again.";
export const FORWARD_HASH_MISMATCH_MESSAGE =
  "What would be forwarded no longer matches what you confirmed. Nothing was sent.";
const HASH_MISMATCH: { error: string; code: ForwardErrorCode } = {
  error: FORWARD_HASH_MISMATCH_MESSAGE,
  code: "FORWARD_CHANGED",
};
const UNSUPPORTED: { error: string; code: ForwardErrorCode } = {
  error: "Forward is not available for this mailbox yet.",
  code: "FORWARD_UNSUPPORTED",
};
const BUSY: { error: string; code: ForwardErrorCode } = {
  error: ATTACHMENTS_BUSY.error,
  code: "FORWARD_BUSY",
};
/** Graph takes a message of about 4 MB, which base64 fills with 3 MB of files. */
const OUTLOOK_FILES_BYTES = 3 * 1024 * 1024;
const OUTLOOK_TOO_LARGE: { error: string; code: ForwardErrorCode } = {
  error: "Outlook can forward up to 3 MB of files from Klorn. Nothing was sent.",
  code: "FORWARD_FILES_TOO_LARGE",
};
const INBOX_UNLINKED_MESSAGE = "The inbox this email arrived in is no longer connected.";

const MAX_ATTACHMENT_ID_LENGTH = 128;
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/;

type ParsedForward =
  | {
      ok: true;
      payload: Omit<ForwardPayload, "gmailId">;
      confirmedHash: string | null;
      confirmedTextHash: string | null;
      requestId: string | null;
    }
  | { ok: false; error: string };

function isOptionalHash(value: unknown): value is string | null | undefined {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && /^[0-9a-f]{64}$/.test(value))
  );
}

/** Validate the request body. Every refusal happens before anything is written. */
export function parseForwardBody(body: unknown): ParsedForward {
  if (!body || typeof body !== "object") return { ok: false, error: "Missing body." };
  const { to, note, cc, bcc, attachmentIds, confirmedHash, confirmedTextHash, requestId } =
    body as Record<string, unknown>;
  if (typeof to !== "string" || !to.trim()) return { ok: false, error: "to must be an address." };
  const recipient = to.trim();
  const toError = checkSendRecipient(recipient);
  if (toError) return { ok: false, error: toError };
  if (note !== undefined && note !== null && typeof note !== "string") {
    return { ok: false, error: "note must be text." };
  }
  const text = typeof note === "string" ? note : "";
  if (text.length > MAX_FORWARD_NOTE_LENGTH) return { ok: false, error: "note is too long." };
  const list = (value: unknown): unknown[] | null =>
    value === undefined || value === null ? [] : Array.isArray(value) ? value : null;
  const ccList = list(cc);
  const bccList = list(bcc);
  if (!ccList || !bccList) return { ok: false, error: "cc and bcc must be lists of addresses." };
  const extra = checkExtraRecipients(recipient, {
    cc: ccList as string[],
    bcc: bccList as string[],
  });
  if ("error" in extra) return { ok: false, error: extra.error };
  const ids = list(attachmentIds);
  if (
    !ids ||
    ids.some((v) => typeof v !== "string" || !v.trim() || v.length > MAX_ATTACHMENT_ID_LENGTH)
  ) {
    return { ok: false, error: "attachmentIds must be a list of attachment ids." };
  }
  const uniqueIds = [...new Set((ids as string[]).map((v) => v.trim()))];
  if (uniqueIds.length > MAX_FORWARD_ATTACHMENTS) {
    return { ok: false, error: `You can forward at most ${MAX_FORWARD_ATTACHMENTS} attachments.` };
  }
  if (!isOptionalHash(confirmedHash)) {
    return { ok: false, error: "confirmedHash must be a sha256 hex digest." };
  }
  if (!isOptionalHash(confirmedTextHash)) {
    return { ok: false, error: "confirmedTextHash must be a sha256 hex digest." };
  }
  if (
    requestId !== undefined &&
    requestId !== null &&
    (typeof requestId !== "string" || !REQUEST_ID.test(requestId))
  ) {
    return { ok: false, error: "requestId must be 8 to 64 letters, digits or dashes." };
  }
  return {
    ok: true,
    payload: {
      to: recipient,
      note: text,
      cc: extra.cc,
      bcc: extra.bcc,
      attachmentIds: uniqueIds,
    },
    confirmedHash: confirmedHash ?? null,
    confirmedTextHash: confirmedTextHash ?? null,
    requestId: (requestId as string | null | undefined) ?? null,
  };
}

const MAX_EMAIL_ID_LENGTH = 128;

/** The caller's own row only: another user's id finds nothing. */
function findForwardable(userId: string, id: string) {
  return prisma.emailMessage.findFirst({
    where: { id, userId },
    select: {
      id: true,
      gmailId: true,
      linkedInboxAccountId: true,
      from: true,
      to: true,
      cc: true,
      subject: true,
      receivedAt: true,
      body: true,
      htmlBody: true,
      snippet: true,
      messageIdHeader: true,
    },
  });
}

function sendReplay(reply: FastifyReply, first: RequestedSendReplay) {
  if (first.kind === "held") return reply.code(202).send(first.wire);
  if (first.kind === "sent") return reply.send(first.response);
  return outcomeUnknown(reply);
}

function outcomeUnknown(reply: FastifyReply) {
  return reply
    .code(502)
    .send({ error: SEND_OUTCOME_UNKNOWN_MESSAGE, code: "SEND_OUTCOME_UNKNOWN" });
}

export function emailForwardRoutes(opts: {
  gate: () => boolean;
}): (app: FastifyInstance) => Promise<void> {
  return async function routes(app: FastifyInstance) {
    // Before any auth hook, so a probe cannot tell a dark route from a missing one.
    app.addHook("onRequest", darkRouteGate(opts.gate));

    app.get(
      "/:id/forward",
      { preHandler: [requireAuth, cohortGate(WEB_FORWARD_FLAGS)] },
      async (request, reply) => {
        const uid = getUserId(request);
        const { id } = request.params as { id: string };
        const mail = id.length > MAX_EMAIL_ID_LENGTH ? null : await findForwardable(uid, id);
        if (!mail) return reply.code(404).send({ error: "Email not found" });
        if (!(await canForwardFrom(uid, mail.linkedInboxAccountId))) {
          return reply.code(501).send(UNSUPPORTED);
        }
        const preview: ForwardPreviewResponse = {
          ...forwardText(mail),
          textHash: forwardTextHash(mail),
        };
        return preview;
      },
    );

    app.post(
      "/:id/forward",
      {
        // The gate and the limit of POST /send.
        preHandler: [requireAuth, requireOwnSend, cohortGate(COMPOSE_V2_FLAGS)],
        config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
      },
      async (request, reply) => {
        const uid = getUserId(request);
        const { id } = request.params as { id: string };
        if (!id || id.length > MAX_EMAIL_ID_LENGTH) {
          return reply.code(400).send({ error: "Invalid email id." });
        }
        const parsed = parseForwardBody(request.body);
        if (!parsed.ok) return reply.code(400).send({ error: parsed.error });

        const mail = await findForwardable(uid, id);
        if (!mail) return reply.code(404).send({ error: "Email not found" });
        // The forward leaves from the inbox the mail arrived in; a tag for an
        // inbox the caller no longer owns is refused, never sent from primary.
        let outlook = false;
        if (mail.linkedInboxAccountId) {
          const linked = await prisma.linkedInboxAccount.findFirst({
            where: { id: mail.linkedInboxAccountId, userId: uid },
            select: { provider: true },
          });
          if (!linked) return reply.code(404).send({ error: INBOX_UNLINKED_MESSAGE });
          outlook = linked.provider === "OUTLOOK";
        }

        const payload: ForwardPayload = { gmailId: mail.gmailId, ...parsed.payload };
        // Asked before anything else can refuse: the first try may have left already,
        // and its mail may have changed since.
        const sendId = parsed.requestId
          ? requestedSendId(uid, parsed.requestId, [mail.id, payload, parsed.confirmedTextHash])
          : null;
        const first = sendId ? await replayRequestedSend(uid, sendId) : null;
        if (first) return sendReplay(reply, first);

        // Never a 202 for what cannot leave: a held send would only fail later. Wider
        // than what the web offers: the mobile app forwards from Outlook too.
        if (!(await canSendFrom(uid, mail.linkedInboxAccountId))) {
          return reply.code(501).send(UNSUPPORTED);
        }
        if (parsed.confirmedHash && parsed.confirmedHash !== forwardPayloadHash(payload)) {
          return reply.code(409).send(HASH_MISMATCH);
        }
        if (parsed.confirmedTextHash && parsed.confirmedTextHash !== forwardTextHash(mail)) {
          return reply.code(409).send(HASH_MISMATCH);
        }

        const attachmentCount = await prisma.emailAttachment.count({
          where: { userId: uid, emailId: mail.id },
        });
        const sizes =
          payload.attachmentIds.length > 0
            ? await prisma.emailAttachment.findMany({
                where: { userId: uid, emailId: mail.id, id: { in: [...payload.attachmentIds] } },
                select: { size: true },
              })
            : [];
        if (
          outlook &&
          sizes.reduce((sum, file) => sum + (file.size ?? 0), 0) > OUTLOOK_FILES_BYTES
        ) {
          return reply.code(413).send(OUTLOOK_TOO_LARGE);
        }
        const bytes = sizes.some((file) => file.size === null)
          ? null
          : sizes.reduce((sum, file) => sum + (file.size ?? 0), 0);
        const release = await takeAttachmentTurn(bytes, { waitMs: TURN_WAIT_MS });
        if (!release) {
          console.warn("[MAIL] attachments busy");
          return reply.code(503).header("retry-after", "60").send(BUSY);
        }
        try {
          // The same request may have been the one in front.
          const meanwhile = sendId ? await replayRequestedSend(uid, sendId) : null;
          if (meanwhile) return sendReplay(reply, meanwhile);
          return await forwardNow(request, reply, {
            userId: uid,
            mail,
            payload,
            sendId,
            bindContent: parsed.confirmedTextHash !== null,
            attachmentCount,
          });
        } finally {
          release();
        }
      },
    );
  };
}

type ForwardableEmail = NonNullable<Awaited<ReturnType<typeof findForwardable>>>;

/** openRequestedSend; the room goes back when this try does not send the mail. */
async function openRequested(
  room: SendRoom,
  input: Parameters<typeof openRequestedSend>[0],
): Promise<boolean> {
  let opened = false;
  try {
    opened = await openRequestedSend(input);
    return opened;
  } finally {
    if (!opened) await room.giveBack();
  }
}

/** Fetch the picked files, then hold the finished message or send it at once. */
async function forwardNow(
  request: FastifyRequest,
  reply: FastifyReply,
  input: {
    userId: string;
    mail: ForwardableEmail;
    payload: ForwardPayload;
    sendId: string | null;
    bindContent: boolean;
    attachmentCount: number;
  },
) {
  const { userId, mail, payload, sendId, bindContent, attachmentCount } = input;
  // The picked files' bytes, fetched before any receipt is written: a
  // missing or oversized one refuses with nothing recorded or sent.
  const files = await loadForwardAttachments(userId, mail, payload.attachmentIds);
  if (!files.ok) {
    const code: ForwardErrorCode =
      files.status === 413 ? "FORWARD_FILES_TOO_LARGE" : "FORWARD_FILE_UNREADABLE";
    return reply.code(files.status).send({ error: files.error, code, file: files.file });
  }
  const subject = forwardSubject(mail.subject);
  const body = buildForwardBody(mail, payload.note);
  const delaySeconds = await sendDelayFor(userId);
  const taken = await takeSendRoom(request, {
    recipients: 1 + payload.cc.length + payload.bcc.length,
    hold: delaySeconds > 0,
    heldSendId: sendId,
  });
  if (!taken.ok) {
    // Another try of this request may be leaving: then "not sent" would be wrong.
    const first = sendId ? await replayRequestedSend(userId, sendId) : null;
    return first ? sendReplay(reply, first) : sendNoRoom(reply, taken);
  }
  const { room } = taken;
  if (delaySeconds > 0) {
    const held = await room.hold(() =>
      holdForward({
        userId,
        id: room.heldSendId ?? sendId,
        linkedInboxAccountId: mail.linkedInboxAccountId,
        payload: {
          mail: { id: mail.id, gmailId: mail.gmailId },
          request: payload,
          subject,
          body,
          attachmentCount,
          bindContent,
        },
        files: files.attachments,
        delaySeconds,
      }),
    );
    return reply.code(202).send(held);
  }
  if (
    sendId &&
    !(await openRequested(room, {
      userId,
      id: sendId,
      linkedInboxAccountId: mail.linkedInboxAccountId,
    }))
  ) {
    const first = await replayRequestedSend(userId, sendId);
    return first ? sendReplay(reply, first) : outcomeUnknown(reply);
  }
  let outcome: ForwardOutcome | null = null;
  try {
    outcome = await room.send(() =>
      sendForward({
        userId,
        mail,
        payload,
        message: { subject, body, attachments: files.attachments },
        bindContent,
        attachmentCount,
      }),
    );
  } finally {
    if (sendId) await closeRequestedSend(sendId, outcome);
  }
  switch (outcome.kind) {
    case "receipt_unavailable": {
      const code: ForwardErrorCode = "FORWARD_NOT_RECORDED";
      return reply.code(503).send({ ...receiptUnavailable("forward"), code });
    }
    case "outcome_unknown":
      return outcomeUnknown(reply);
    case "unsupported":
      return reply.code(501).send({ ...UNSUPPORTED, error: outcome.error });
    case "refused":
      return reply.code(400).send(outcome.result);
    case "sent":
      return outcome.response;
  }
}
