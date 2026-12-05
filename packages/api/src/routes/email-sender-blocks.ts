/**
 * Sender block routes (docs/design/mail-cleanup-actions.md, PR4), under
 * /api/email/senders/blocks, behind SENDER_BLOCK_ENABLED together with
 * MAIL_CLEANUP_ENABLED and MAIL_SPAM_ACTIONS_ENABLED (config.ts). All take the
 * rollout cohort; while off every route answers Fastify's default 404, even
 * unauthenticated.
 *
 *   GET    /api/email/senders/blocks              the user's blocks
 *   POST   /api/email/senders/blocks/preview      {emailId} | {value} → both choices + counts
 *   POST   /api/email/senders/blocks              {scope, value | emailId, mode?, applyToExisting?}
 *   DELETE /api/email/senders/blocks/:id          ?restoreMoved=true also undoes its batches
 *
 * Envelope `{ success, data?, error?, code? }`, `code` a fixed string. A mail
 * or block id that is not the caller's is answered exactly like a missing one
 * (404). Free in every plan, like the other clean-up actions (decision 12).
 * Addresses travel in the body only, never in the URL.
 */

import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { SENDER_BLOCK_FLAGS, senderBlockLive } from "../config.js";
import {
  DEFAULT_BLOCK_MODE,
  SENDER_BLOCK_MODES,
  SENDER_BLOCK_SCOPES,
  type SenderBlockMode,
  type SenderBlockScope,
} from "../mail/sender-block-match.js";
import {
  type BlockRefusal,
  blockValueFor,
  createSenderBlock,
  listSenderBlocks,
  previewSenderBlock,
  removeSenderBlock,
} from "../mail/sender-blocks.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const ADDRESS_MAX = 320;
const ID_MAX = 128;

const previewBody = {
  type: "object",
  additionalProperties: false,
  properties: {
    value: { type: "string", minLength: 3, maxLength: ADDRESS_MAX },
    emailId: { type: "string", minLength: 1, maxLength: ID_MAX },
  },
} as const;

const createBody = {
  type: "object",
  required: ["scope"],
  additionalProperties: false,
  properties: {
    scope: { type: "string", enum: [...SENDER_BLOCK_SCOPES] },
    value: { type: "string", minLength: 3, maxLength: ADDRESS_MAX },
    emailId: { type: "string", minLength: 1, maxLength: ID_MAX },
    mode: { type: "string", enum: [...SENDER_BLOCK_MODES] },
    applyToExisting: { type: "boolean" },
  },
} as const;

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

const removeQuery = {
  type: "object",
  additionalProperties: false,
  properties: { restoreMoved: { type: "boolean" } },
} as const;

const MESSAGES: Record<BlockRefusal | "INVALID_REQUEST", string> = {
  NOT_FOUND: "Not found.",
  INVALID_VALUE: "That is not an address or domain Klorn can block.",
  PUBLIC_DOMAIN: "A whole public mailbox domain cannot be blocked. Block the sender instead.",
  OWN_ADDRESS: "You cannot block your own address or domain.",
  TOO_MANY_BLOCKS: "You have blocked the most senders Klorn keeps. Unblock one first.",
  INVALID_REQUEST: "Send either an address or domain, or a mail id.",
};

const STATUS_OF: Record<BlockRefusal, number> = {
  NOT_FOUND: 404,
  INVALID_VALUE: 400,
  PUBLIC_DOMAIN: 400,
  OWN_ADDRESS: 400,
  TOO_MANY_BLOCKS: 409,
};

function fail(reply: FastifyReply, code: BlockRefusal | "INVALID_REQUEST") {
  const status = code === "INVALID_REQUEST" ? 400 : STATUS_OF[code];
  return reply.code(status).send({ success: false, error: MESSAGES[code], code });
}

/** Exactly one of a value or a mail id. */
function oneTarget(body: { value?: string; emailId?: string }): boolean {
  return (body.value === undefined) !== (body.emailId === undefined);
}

export async function emailSenderBlockRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(senderBlockLive));

  app.get(
    "/",
    {
      preHandler: [requireAuth, cohortGate(SENDER_BLOCK_FLAGS)],
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request) => ({
      success: true,
      data: { blocks: await listSenderBlocks(getUserId(request)) },
    }),
  );

  app.post(
    "/preview",
    {
      preHandler: [requireAuth, cohortGate(SENDER_BLOCK_FLAGS)],
      schema: { body: previewBody },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const body = request.body as { value?: string; emailId?: string };
      if (!oneTarget(body)) return fail(reply, "INVALID_REQUEST");
      const result = await previewSenderBlock(getUserId(request), body);
      if (!result.ok) return fail(reply, result.refused);
      return { success: true, data: result.preview };
    },
  );

  app.post(
    "/",
    {
      preHandler: [requireAuth, cohortGate(SENDER_BLOCK_FLAGS)],
      schema: { body: createBody },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const body = request.body as {
        scope: SenderBlockScope;
        value?: string;
        emailId?: string;
        mode?: SenderBlockMode;
        applyToExisting?: boolean;
      };
      if (!oneTarget(body)) return fail(reply, "INVALID_REQUEST");
      const target = await blockValueFor(userId, body.scope, body);
      if (!target.ok) return fail(reply, target.refused);
      const created = await createSenderBlock({
        userId,
        scope: body.scope,
        value: target.value,
        mode: body.mode ?? DEFAULT_BLOCK_MODE,
        source: "UI",
        // Decision 4: on unless the user unticked it.
        applyToExisting: body.applyToExisting !== false,
      });
      if (!created.ok) return fail(reply, created.refused);
      const running = created.existing !== null && created.existing.status === "RUNNING";
      return reply
        .code(running ? 202 : 200)
        .send({ success: true, data: { block: created.block, existing: created.existing } });
    },
  );

  app.delete(
    "/:id",
    {
      preHandler: [requireAuth, cohortGate(SENDER_BLOCK_FLAGS)],
      schema: { params: idParams, querystring: removeQuery },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { restoreMoved } = request.query as { restoreMoved?: boolean };
      const result = await removeSenderBlock(getUserId(request), id, {
        restoreMoved: restoreMoved === true,
      });
      if (!result.ok) return fail(reply, "NOT_FOUND");
      return reply
        .code(result.restoring > 0 ? 202 : 200)
        .send({ success: true, data: { id, removed: true, restoring: result.restoring } });
    },
  );
}
