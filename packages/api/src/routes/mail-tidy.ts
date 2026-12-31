/**
 * Auto-tidy routes (docs/superpowers/plans/2026-12-24-mail-auto-tidy.md), under
 * /api/email/tidy, behind MAIL_AUTO_TIDY_ENABLED (cohort-capable). While off
 * every route answers Fastify's default 404, even unauthenticated.
 *
 *   GET  /api/email/tidy                    switches, questions, senders, what it moved
 *   PUT  /api/email/tidy/settings           {promotions?, codes?}
 *   POST /api/email/tidy/senders/:id        {choice: DELETE | KEEP}, from the next mail on
 *   POST /api/email/tidy/moved/:id/restore  bring one mail back
 *
 * Envelope `{ success, data?, error?, code? }`. An id that is not the caller's is
 * answered exactly like a missing one. Addresses never travel in a URL.
 */

import type { FastifyInstance, FastifyReply } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { ENTITLEMENT_REQUIRED_BODY } from "../billing/entitlement-guard.js";
import { isOnNewFree } from "../billing/plan-holder.js";
import { MAIL_AUTO_TIDY_FLAG, mailAutoTidyLive } from "../config.js";
import {
  chooseSender,
  restoreTidied,
  type SenderChoice,
  tidyOverview,
} from "../mail/auto-tidy-review.js";
import { setTidySettings, type TidySettings } from "../mail/auto-tidy-settings.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";

const settingsBody = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: { promotions: { type: "boolean" }, codes: { type: "boolean" } },
} as const;

const choiceBody = {
  type: "object",
  required: ["choice"],
  additionalProperties: false,
  properties: { choice: { type: "string", enum: ["DELETE", "KEEP"] } },
} as const;

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

function fail(reply: FastifyReply, status: number, code: string, error: string) {
  return reply.code(status).send({ success: false, error, code });
}

export async function mailTidyRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(mailAutoTidyLive));
  const preHandler = [requireAuth, cohortGate([MAIL_AUTO_TIDY_FLAG])];

  app.get(
    "/",
    { preHandler, config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (request) => ({ success: true, data: await tidyOverview(getUserId(request)) }),
  );

  app.put(
    "/settings",
    {
      preHandler,
      schema: { body: settingsBody },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const change = request.body as Partial<TidySettings>;
      // Turning it off is always possible; tidying by itself is not on Free.
      if ((change.promotions || change.codes) && (await isOnNewFree(userId))) {
        return reply.code(403).send({ success: false, ...ENTITLEMENT_REQUIRED_BODY });
      }
      return { success: true, data: await setTidySettings(userId, change) };
    },
  );

  app.post(
    "/senders/:id",
    {
      preHandler,
      schema: { params: idParams, body: choiceBody },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { choice } = request.body as { choice: SenderChoice };
      if (!(await chooseSender(getUserId(request), id, choice))) {
        return fail(reply, 404, "NOT_FOUND", "Not found.");
      }
      return { success: true, data: { id, choice } };
    },
  );

  app.post(
    "/moved/:id/restore",
    {
      preHandler,
      schema: { params: idParams },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const result = await restoreTidied(getUserId(request), id);
      if (result.kind === "not_found") return fail(reply, 404, "NOT_FOUND", "Not found.");
      if (result.kind === "refused") {
        return fail(reply, 409, result.code, "This mail can't be restored now.");
      }
      if (result.kind === "failed") {
        return fail(reply, 502, "RESTORE_FAILED", "The mail provider did not restore it.");
      }
      const { kind: _kind, ...data } = result;
      return { success: true, data };
    },
  );
}
