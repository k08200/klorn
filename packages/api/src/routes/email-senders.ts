/**
 * Unsubscribe routes (docs/design/mail-cleanup-actions.md, PR5), under
 * /api/email/senders, behind MAIL_CLEANUP_ENABLED + LIST_UNSUBSCRIBE_ALL_PROVIDERS
 * (the bulk route also behind BULK_UNSUBSCRIBE_ENABLED). Each takes the rollout
 * cohort; while any of a route's flags is off it answers Fastify's default 404,
 * even unauthenticated.
 *
 *   POST /api/email/senders/unsubscribe/preview  {emailId} | {sender, linkedInboxAccountId}
 *   POST /api/email/senders/unsubscribe          … + {alsoArchive = true, alsoBlock = false,
 *                                                 blockScope = "SENDER"}
 *   POST /api/email/senders/unsubscribe/bulk     {senders: [{sender, linkedInboxAccountId}] ≤20,
 *                                                 alsoArchive = true}
 *
 * Envelope `{ success, data?, error?, code? }`; `code` is a fixed string. A mail or
 * a sender that is not the caller's is answered exactly like a missing one (404).
 * `alsoBlock` also blocks the sender (or with blockScope "DOMAIN", its domain) for
 * the mail that arrives from now on, through the sender-blocks service; it needs
 * the block open to the user (SENDER_BLOCK_ENABLED and its two flags), else the
 * request is refused 400 BLOCK_UNAVAILABLE before anything is sent
 * (mail/unsubscribe-also-block.ts).
 * User-initiated only; free in every plan (decision 12). The existing
 * POST /api/email/:id/unsubscribe and the Subscriptions routes are unchanged in
 * shape (the Mac app depends on them).
 */

import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { takeBulkTaste } from "../billing/bulk-taste.js";
import {
  BULK_SENDER_UNSUBSCRIBE_FLAGS,
  bulkSenderUnsubscribeLive,
  UNSUBSCRIBE_ACTION_FLAGS,
  unsubscribeActionsLive,
} from "../config.js";
import { SENDER_BLOCK_SCOPES, type SenderBlockScope } from "../mail/sender-block-match.js";
import {
  previewSenderUnsubscribe,
  type SenderRef,
  unsubscribeSender,
} from "../mail/sender-unsubscribe.js";
import {
  type BulkSender,
  bulkUnsubscribeSenders,
  MAX_BULK_SENDERS,
} from "../mail/sender-unsubscribe-bulk.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const MAX_SENDER_CHARS = 320;
const MAX_ID_CHARS = 128;
const SENDER_RE = /^[^\s@<>]+@[^\s@<>]+$/;

const senderSchema = { type: "string", minLength: 3, maxLength: MAX_SENDER_CHARS } as const;
const accountSchema = {
  anyOf: [{ type: "string", minLength: 1, maxLength: MAX_ID_CHARS }, { type: "null" }],
} as const;

const refProperties = {
  emailId: { type: "string", minLength: 1, maxLength: MAX_ID_CHARS },
  sender: senderSchema,
  linkedInboxAccountId: accountSchema,
} as const;

const previewBody = {
  type: "object",
  additionalProperties: false,
  properties: refProperties,
} as const;

const unsubscribeBody = {
  type: "object",
  additionalProperties: false,
  properties: {
    ...refProperties,
    alsoArchive: { type: "boolean" },
    // The mailto recipient the preview showed and the user confirmed.
    confirmedRecipient: {
      anyOf: [{ type: "string", maxLength: MAX_SENDER_CHARS }, { type: "null" }],
    },
    alsoBlock: { type: "boolean" },
    // Only with alsoBlock: the exact sender (default) or its whole domain.
    blockScope: { type: "string", enum: [...SENDER_BLOCK_SCOPES] },
  },
} as const;

const bulkBody = {
  type: "object",
  required: ["senders"],
  additionalProperties: false,
  properties: {
    senders: {
      type: "array",
      minItems: 1,
      maxItems: MAX_BULK_SENDERS,
      items: {
        type: "object",
        required: ["sender", "linkedInboxAccountId"],
        additionalProperties: false,
        properties: { sender: senderSchema, linkedInboxAccountId: accountSchema },
      },
    },
    alsoArchive: { type: "boolean" },
  },
} as const;

const MESSAGES: Record<string, string> = {
  INVALID_REQUEST:
    "Send either an emailId, or a sender with its linkedInboxAccountId (null for the primary account).",
  NOT_FOUND: "Not found.",
  NO_UNSUBSCRIBE_INFO: "This sender's mail has no unsubscribe information.",
  CANNOT_SEND:
    "This list unsubscribes by email, and this account cannot send from Klorn. Unsubscribe in the mail app of that account.",
};

function fail(reply: FastifyReply, status: number, code: string, error = MESSAGES[code]) {
  return reply.code(status).send({ success: false, error: error ?? "Request failed.", code });
}

/** The sender as `fromAddress` stores it, or null when it is not one address. */
function normalizedSender(raw: string): string | null {
  const sender = raw.trim().toLowerCase();
  return SENDER_RE.test(sender) ? sender : null;
}

interface RefBody {
  emailId?: string;
  sender?: string;
  linkedInboxAccountId?: string | null;
}

/** Exactly one way to name the target: a mail id, or a sender with its account. */
function refOf(body: RefBody): SenderRef | null {
  const byId = body.emailId !== undefined;
  const bySender = body.sender !== undefined || body.linkedInboxAccountId !== undefined;
  if (byId === bySender) return null;
  if (byId) return body.emailId?.trim() ? { emailId: body.emailId.trim() } : null;
  if (body.sender === undefined || body.linkedInboxAccountId === undefined) return null;
  const sender = normalizedSender(body.sender);
  return sender ? { sender, linkedInboxAccountId: body.linkedInboxAccountId } : null;
}

export async function emailSenderRoutes(app: FastifyInstance) {
  // Before any auth hook, so a probe cannot tell a dark route from a missing one.
  app.addHook("onRequest", darkRouteGate(unsubscribeActionsLive));

  app.post(
    "/unsubscribe/preview",
    {
      preHandler: [requireAuth, cohortGate(UNSUBSCRIBE_ACTION_FLAGS)],
      schema: { body: previewBody },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const ref = refOf(request.body as RefBody);
      if (!ref) return fail(reply, 400, "INVALID_REQUEST");
      const outcome = await previewSenderUnsubscribe(getUserId(request), ref);
      if (!outcome.ok) {
        return fail(reply, outcome.code === "NOT_FOUND" ? 404 : 400, outcome.code);
      }
      return { success: true, data: outcome.preview };
    },
  );

  app.post(
    "/unsubscribe",
    {
      preHandler: [requireAuth, cohortGate(UNSUBSCRIBE_ACTION_FLAGS)],
      schema: { body: unsubscribeBody },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const body = request.body as RefBody & {
        alsoArchive?: boolean;
        confirmedRecipient?: string | null;
        alsoBlock?: boolean;
        blockScope?: SenderBlockScope;
      };
      const ref = refOf(body);
      if (!ref) return fail(reply, 400, "INVALID_REQUEST");
      // A scope names what to block: without alsoBlock it is a malformed request.
      if (body.blockScope !== undefined && body.alsoBlock !== true) {
        return fail(reply, 400, "INVALID_REQUEST", "blockScope is sent only with alsoBlock: true.");
      }
      const outcome = await unsubscribeSender(getUserId(request), ref, {
        // Decision 5: the existing mail is archived unless the user unticked it.
        alsoArchive: body.alsoArchive !== false,
        source: "UI",
        confirmedRecipient: body.confirmedRecipient ?? null,
        // Offered separately (decision 5): only when the user ticked it.
        alsoBlock: body.alsoBlock === true ? { scope: body.blockScope ?? "SENDER" } : null,
      });
      if (!outcome.ok) return fail(reply, outcome.statusCode, outcome.code, outcome.error);
      return { success: true, data: outcome.result };
    },
  );

  app.post(
    "/unsubscribe/bulk",
    {
      // The Subscriptions page's own flag as well: dark (default 404) while it is off.
      onRequest: darkRouteGate(bulkSenderUnsubscribeLive),
      preHandler: [requireAuth, cohortGate(BULK_SENDER_UNSUBSCRIBE_FLAGS)],
      schema: { body: bulkBody },
      config: { rateLimit: { max: 3, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const body = request.body as { senders: BulkSender[]; alsoArchive?: boolean };
      const senders: BulkSender[] = [];
      for (const entry of body.senders) {
        const sender = normalizedSender(entry.sender);
        if (!sender) return fail(reply, 400, "INVALID_REQUEST");
        senders.push({ sender, linkedInboxAccountId: entry.linkedInboxAccountId });
      }
      const userId = getUserId(request);
      const taste = await takeBulkTaste(userId, { senders: senders.length });
      if (!taste.ok) return reply.code(403).send({ success: false, ...taste.body });
      const result = await bulkUnsubscribeSenders(userId, senders, {
        alsoArchive: body.alsoArchive !== false,
      });
      return { success: true, data: result };
    },
  );
}
