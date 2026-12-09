/**
 * Chat mail-action confirm routes (docs/design/mail-cleanup-actions.md, PR6),
 * under /api/chat/mail-plans, behind CHAT_MAIL_ACTIONS_ENABLED with
 * MAIL_CLEANUP_ENABLED (config.ts). Both take the rollout cohort; while off every
 * route answers Fastify's default 404, even unauthenticated.
 *
 *   POST /api/chat/mail-plans/:id/confirm  {idsHash}  the card's Confirm
 *   POST /api/chat/mail-plans/:id/cancel              the card's Cancel
 *
 * The only way a plan the in-app chat proposed runs (a Telegram plan runs from
 * its `mpl:` button, routes/telegram.ts). Envelope `{ success, data?, error?,
 * code? }`, `code` a fixed string. A plan of another user, or one proposed in
 * Telegram or by the clean-up sheet, is answered exactly like a missing one
 * (404). Free in every plan (decision 12): no entitlement check. The path
 * carries a plan id only; addresses never travel in a URL.
 */

import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { CHAT_MAIL_ACTION_FLAGS, chatMailActionsLive } from "../config.js";
import {
  type ChatPlanRefusal,
  cancelChatPlan,
  confirmChatPlan,
} from "../mail/chat-mail-confirm.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", pattern: "^[0-9a-fA-F-]{36}$" } },
} as const;

const confirmBody = {
  type: "object",
  required: ["idsHash"],
  additionalProperties: false,
  properties: { idsHash: { type: "string", minLength: 64, maxLength: 64 } },
} as const;

function fail(reply: FastifyReply, refusal: ChatPlanRefusal) {
  return reply
    .code(refusal.status)
    .send({ success: false, error: refusal.error, code: refusal.code });
}

export async function chatMailActionRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(chatMailActionsLive));

  app.post(
    "/:id/confirm",
    {
      preHandler: [requireAuth, cohortGate(CHAT_MAIL_ACTION_FLAGS)],
      schema: { params: idParams, body: confirmBody },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { idsHash } = request.body as { idsHash: string };
      const outcome = await confirmChatPlan(getUserId(request), id, { source: "CHAT", idsHash });
      if (!outcome.ok) return fail(reply, outcome);
      return reply.code(outcome.status).send({ success: true, data: outcome.data });
    },
  );

  app.post(
    "/:id/cancel",
    {
      preHandler: [requireAuth, cohortGate(CHAT_MAIL_ACTION_FLAGS)],
      schema: { params: idParams },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const outcome = await cancelChatPlan(getUserId(request), id, "CHAT");
      if (!outcome.ok) return fail(reply, outcome);
      return { success: true, data: { planId: id, cancelled: true } };
    },
  );
}
