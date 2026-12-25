/**
 * POST /api/email/:id/forward (COMPOSE_V2_ENABLED, OFF) — forward one of the
 * caller's mails, always against a `forward_external` receipt (mail/forward.ts).
 * Dark (Fastify's default 404) while the flag is off, which is how the apps
 * learn to hide Forward.
 *
 * Body: { to, note?, cc?, bcc?, attachmentIds?, confirmedHash? }.
 * `attachmentIds` are this mail's EmailAttachment ids to carry along. `to` is one plain address;
 * cc / bcc follow POST /send (checkExtraRecipients). `confirmedHash` is the
 * payload hash the device showed on its confirm sheet: when sent, any
 * difference from the server's hash of the same request refuses with 409 and
 * nothing is written or sent.
 */

import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireEntitled } from "../billing/entitlement-guard.js";
import { COMPOSE_V2_FLAGS } from "../config.js";
import { prisma } from "../db.js";
import { TURN_WAIT_MS, takeAttachmentTurn } from "../mail/attachment-turn.js";
import {
  type ForwardPayload,
  forwardPayloadHash,
  loadForwardAttachments,
  MAX_FORWARD_ATTACHMENTS,
  MAX_FORWARD_NOTE_LENGTH,
  sendForward,
} from "../mail/forward.js";
import { ATTACHMENTS_BUSY } from "../mail/mail-upload.js";
import { checkExtraRecipients, checkSendRecipient } from "../mail/outbound-message.js";
import { receiptUnavailable } from "../mail/send-receipt.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const SEND_OUTCOME_UNKNOWN_MESSAGE =
  "We couldn't confirm whether the forward went out. Check your Sent folder before trying again.";
export const FORWARD_HASH_MISMATCH_MESSAGE =
  "What would be forwarded no longer matches what you confirmed. Nothing was sent.";
const INBOX_UNLINKED_MESSAGE = "The inbox this email arrived in is no longer connected.";

const MAX_ATTACHMENT_ID_LENGTH = 128;

type ParsedForward =
  | { ok: true; payload: Omit<ForwardPayload, "gmailId">; confirmedHash: string | null }
  | { ok: false; error: string };

/** Validate the request body. Every refusal happens before anything is written. */
export function parseForwardBody(body: unknown): ParsedForward {
  if (!body || typeof body !== "object") return { ok: false, error: "Missing body." };
  const { to, note, cc, bcc, attachmentIds, confirmedHash } = body as Record<string, unknown>;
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
  if (
    confirmedHash !== undefined &&
    confirmedHash !== null &&
    (typeof confirmedHash !== "string" || !/^[0-9a-f]{64}$/.test(confirmedHash))
  ) {
    return { ok: false, error: "confirmedHash must be a sha256 hex digest." };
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
    confirmedHash: typeof confirmedHash === "string" ? confirmedHash : null,
  };
}

const MAX_EMAIL_ID_LENGTH = 128;

export function emailForwardRoutes(opts: {
  gate: () => boolean;
}): (app: FastifyInstance) => Promise<void> {
  return async function routes(app: FastifyInstance) {
    // Before any auth hook, so a probe cannot tell a dark route from a missing one.
    app.addHook("onRequest", darkRouteGate(opts.gate));

    app.post(
      "/:id/forward",
      {
        // Sending mail is email_write (Pro), as POST /send.
        preHandler: [requireAuth, requireEntitled, cohortGate(COMPOSE_V2_FLAGS)],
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

        // The caller's own row only: another user's id is a 404.
        const mail = await prisma.emailMessage.findFirst({
          where: { id, userId: uid },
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
        if (!mail) return reply.code(404).send({ error: "Email not found" });
        // The forward leaves from the inbox the mail arrived in; a tag for an
        // inbox the caller no longer owns is refused, never sent from primary.
        if (mail.linkedInboxAccountId) {
          const linked = await prisma.linkedInboxAccount.findFirst({
            where: { id: mail.linkedInboxAccountId, userId: uid },
            select: { id: true },
          });
          if (!linked) return reply.code(404).send({ error: INBOX_UNLINKED_MESSAGE });
        }

        const payload: ForwardPayload = { gmailId: mail.gmailId, ...parsed.payload };
        if (parsed.confirmedHash && parsed.confirmedHash !== forwardPayloadHash(payload)) {
          return reply.code(409).send({ error: FORWARD_HASH_MISMATCH_MESSAGE });
        }

        const attachmentCount = await prisma.emailAttachment.count({
          where: { userId: uid, emailId: mail.id },
        });
        const picked =
          payload.attachmentIds.length > 0
            ? await prisma.emailAttachment.findMany({
                where: { userId: uid, emailId: mail.id, id: { in: [...payload.attachmentIds] } },
                select: { size: true },
              })
            : [];
        const bytes = picked.some((file) => file.size === null)
          ? null
          : picked.reduce((sum, file) => sum + (file.size ?? 0), 0);
        const release = await takeAttachmentTurn(bytes, { waitMs: TURN_WAIT_MS });
        if (!release) {
          console.warn("[MAIL] attachments busy");
          return reply.code(503).header("retry-after", "60").send(ATTACHMENTS_BUSY);
        }
        try {
          // The picked files' bytes, fetched before any receipt is written: a
          // missing or oversized one refuses with nothing recorded or sent.
          const files = await loadForwardAttachments(uid, mail, payload.attachmentIds);
          if (!files.ok) return reply.code(files.status).send({ error: files.error });
          const outcome = await sendForward({
            userId: uid,
            mail,
            payload,
            attachments: files.attachments,
            attachmentCount,
          });
          switch (outcome.kind) {
            case "receipt_unavailable":
              return reply.code(503).send(receiptUnavailable("forward"));
            case "outcome_unknown":
              return reply.code(502).send({ error: SEND_OUTCOME_UNKNOWN_MESSAGE });
            case "unsupported":
              return reply.code(501).send({ error: outcome.error });
            case "refused":
              return reply.code(400).send(outcome.result);
            case "sent":
              return outcome.response;
          }
        } finally {
          release();
        }
      },
    );
  };
}
