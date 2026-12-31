/**
 * Undo send (MAIL_V3, docs/design/redesign-2026-12/mail.md §12 A3) — the
 * routes around mail/send-queue.ts. Registered by emailRoutes() against the
 * `/api/email` prefix, so they inherit its requireAuth + requireAppAccess.
 *
 *   POST  /api/email/outbox/:id/cancel  take a held send back (204-like 200)
 *   GET   /api/email/outbox/:id         where a held send is (HELD → SENT …)
 *   GET   /api/email/send-settings      the user's send delay
 *   PATCH /api/email/send-settings      set it: an integer 0–30, or null
 *   GET    /api/email/unsent            mails that could not be sent (unsent-mail.ts)
 *   DELETE /api/email/unsent/:id        discard one: its text is deleted
 *
 * Every one answers the default 404 while its switch is closed to the caller
 * (cohortGate): FAILED_SEND_KEPT_ENABLED for `/unsent`, MAIL_V3 for the rest. `:id` is a HeldSend id or, for a chat-approved send, the
 * ActionOutbox id the approve route returned; another user's id is 404.
 */

import type { UnsentMailResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId } from "../auth.js";
import { prisma } from "../db.js";
import { MAIL_V3_FLAGS } from "../mail/mail-v3-flag.js";
import {
  cancelHeldSend,
  effectiveSendDelaySeconds,
  heldSendStatus,
  parseSendDelaySeconds,
  SEND_DELAY_DEFAULT_SECONDS,
  SEND_DELAY_MAX_SECONDS,
} from "../mail/send-queue.js";
import { discardUnsentMail, FAILED_SEND_KEPT_FLAGS, listUnsentMail } from "../mail/unsent-mail.js";
import { cohortGate } from "./cohort-gate.js";

const outboxParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

const sendSettingsBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["sendDelaySeconds"],
  // No type here: Fastify's Ajv coerces "5" to 5, and a string is refused below.
  properties: { sendDelaySeconds: {} },
} as const;

const OUTBOX_NOT_FOUND = "Held send not found";
const UNSENT_NOT_FOUND = "Unsent mail not found";

export function registerEmailOutboxRoutes(app: FastifyInstance) {
  const gate = cohortGate(MAIL_V3_FLAGS);

  app.post(
    "/outbox/:id/cancel",
    {
      schema: { params: outboxParamsSchema },
      preHandler: gate,
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const uid = getUserId(request);
      const { id } = request.params as { id: string };
      const outcome = await cancelHeldSend(uid, id);
      if (outcome.kind === "not_found") return reply.code(404).send({ error: OUTBOX_NOT_FOUND });
      if (outcome.kind === "too_late") {
        // Already leaving or left (or already cancelled): nothing to take back.
        return reply.code(409).send({
          error:
            outcome.status === "CANCELLED"
              ? "This send was already cancelled."
              : "Too late to cancel: the message is already being sent.",
          status: outcome.status,
        });
      }
      return { cancelled: true, outboxId: id };
    },
  );

  app.get(
    "/outbox/:id",
    { schema: { params: outboxParamsSchema }, preHandler: gate },
    async (request, reply) => {
      const uid = getUserId(request);
      const { id } = request.params as { id: string };
      const status = await heldSendStatus(uid, id);
      if (!status) return reply.code(404).send({ error: OUTBOX_NOT_FOUND });
      return { outboxId: id, ...status };
    },
  );

  const kept = cohortGate(FAILED_SEND_KEPT_FLAGS);

  app.get(
    "/unsent",
    { preHandler: kept },
    async (request): Promise<UnsentMailResponse> => ({
      mails: await listUnsentMail(getUserId(request)),
    }),
  );

  app.delete(
    "/unsent/:id",
    { schema: { params: outboxParamsSchema }, preHandler: kept },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const discarded = await discardUnsentMail(getUserId(request), id);
      return discarded ? reply.code(204).send() : reply.code(404).send({ error: UNSENT_NOT_FOUND });
    },
  );

  app.get("/send-settings", { preHandler: gate }, async (request) => {
    const uid = getUserId(request);
    const user = await prisma.user.findUnique({
      where: { id: uid },
      select: { sendDelaySeconds: true },
    });
    const stored = user?.sendDelaySeconds ?? null;
    return {
      sendDelaySeconds: effectiveSendDelaySeconds(uid, stored),
      stored,
      defaultSeconds: SEND_DELAY_DEFAULT_SECONDS,
      maxSeconds: SEND_DELAY_MAX_SECONDS,
    };
  });

  app.patch(
    "/send-settings",
    { schema: { body: sendSettingsBodySchema }, preHandler: gate },
    async (request, reply) => {
      const uid = getUserId(request);
      const { sendDelaySeconds } = request.body as { sendDelaySeconds: unknown };
      const parsed = parseSendDelaySeconds(sendDelaySeconds);
      if (parsed === undefined) {
        return reply.code(400).send({
          error: `sendDelaySeconds must be a whole number from 0 to ${SEND_DELAY_MAX_SECONDS}, or null for the default.`,
        });
      }
      await prisma.user.update({ where: { id: uid }, data: { sendDelaySeconds: parsed } });
      return {
        sendDelaySeconds: effectiveSendDelaySeconds(uid, parsed),
        stored: parsed,
        defaultSeconds: SEND_DELAY_DEFAULT_SECONDS,
        maxSeconds: SEND_DELAY_MAX_SECONDS,
      };
    },
  );
}
