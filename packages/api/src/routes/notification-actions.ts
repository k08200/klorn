/**
 * Notification Done / Later for the native toasts (MAIL_V3, mail.md §12 A6) —
 * the Mac notification actions and the Windows toast buttons, which fire from
 * outside the app's web view and may carry no session.
 *
 *   POST /api/notification-actions/token        (session) mint a token for one
 *                                                notification the caller owns
 *   POST /api/notification-actions/:id/done      (token)  Done
 *   POST /api/notification-actions/:id/later     (token)  Later
 *
 * The token is a short-lived signed capability naming exactly one (user,
 * notification), with its own purpose string, so it can never be replayed as a
 * session, a push-later or a tier-override token, nor used on another
 * notification. Done on a mail notification dismisses the mail's attention
 * item (the in-app Done); Later sets the mail's later-today reminder (the web
 * push Later). Both mark the notification read. A notification that is not the
 * token's user's own — or a token for another notification — is 404, the same
 * answer as one that does not exist.
 *
 * Dark (Fastify's default 404, before anything else runs) while MAIL_V3 is off
 * for everyone; in cohort mode a user outside the cohort gets the same 404.
 */

import { createHmac } from "node:crypto";
import type { FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import { getUserId, requireAuth, resolveEffectiveJwtSecret } from "../auth.js";
import { markNotificationRead } from "../background.js";
import { prisma } from "../db.js";
import { dismissEmailAttention } from "../judge/attention-by-email.js";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { mailV3Live, mailV3OpenTo } from "../mail/mail-v3-flag.js";
import { remindLaterFromPush } from "../notify/push-later.js";
import { darkRouteGate, replyRouteNotFound } from "./dark-route-gate.js";

/** A toast is acted on soon after it shows; after this the client opens the app instead. */
export const NOTIFICATION_ACTION_TOKEN_TTL_SECONDS = 6 * 60 * 60;
const TOKEN_KIND = "notification-action";

function tokenSecret(): string {
  return createHmac("sha256", resolveEffectiveJwtSecret())
    .update("notification-action-v1")
    .digest("hex");
}

export interface NotificationActionGrant {
  userId: string;
  notificationId: string;
}

export function mintNotificationActionToken(
  userId: string,
  notificationId: string,
): { token: string; expiresAt: string } {
  const token = jwt.sign({ kind: TOKEN_KIND, userId, notificationId }, tokenSecret(), {
    expiresIn: NOTIFICATION_ACTION_TOKEN_TTL_SECONDS,
  });
  return {
    token,
    expiresAt: new Date(Date.now() + NOTIFICATION_ACTION_TOKEN_TTL_SECONDS * 1000).toISOString(),
  };
}

/** The grant, or null for any failure (never throws; the caller answers 401). */
export function verifyNotificationActionToken(token: string): NotificationActionGrant | null {
  try {
    const decoded = jwt.verify(token, tokenSecret(), { algorithms: ["HS256"] }) as {
      kind?: unknown;
      userId?: unknown;
      notificationId?: unknown;
    };
    if (
      decoded.kind !== TOKEN_KIND ||
      typeof decoded.userId !== "string" ||
      typeof decoded.notificationId !== "string" ||
      !decoded.userId ||
      !decoded.notificationId
    ) {
      return null;
    }
    return { userId: decoded.userId, notificationId: decoded.notificationId };
  } catch {
    return null;
  }
}

// Bell row ids are Prisma uuids: anything else is refused before a query runs.
const UUID = "^[0-9a-fA-F-]{36}$";
const actionParamsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", pattern: UUID } },
} as const;
const actionBodySchema = {
  type: "object",
  required: ["token"],
  properties: { token: { type: "string", minLength: 1, maxLength: 2048 } },
} as const;
const tokenBodySchema = {
  type: "object",
  required: ["notificationId"],
  additionalProperties: false,
  properties: { notificationId: { type: "string", pattern: UUID } },
} as const;

const NOT_FOUND = { error: "Notification not found" };

export async function notificationActionRoutes(app: FastifyInstance) {
  // Off for everyone: every route here is indistinguishable from none.
  app.addHook("onRequest", darkRouteGate(mailV3Live));

  app.post(
    "/token",
    {
      schema: { body: tokenBodySchema },
      preHandler: requireAuth,
      config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      if (!mailV3OpenTo(userId)) return replyRouteNotFound(request, reply);
      const { notificationId } = request.body as { notificationId: string };
      const row = await prisma.notification.findFirst({
        where: { id: notificationId, userId },
        select: { id: true },
      });
      if (!row) return reply.code(404).send(NOT_FOUND);
      return { notificationId: row.id, ...mintNotificationActionToken(userId, row.id) };
    },
  );

  /** The token's notification, if it is this one and the token user's own. */
  async function resolveGrant(
    id: string,
    token: string,
  ): Promise<
    | { kind: "unauthorized" }
    | { kind: "closed" }
    | { kind: "not_found" }
    | { kind: "ok"; userId: string; sourceEmailId: string | null }
  > {
    const grant = verifyNotificationActionToken(token);
    if (!grant) return { kind: "unauthorized" };
    if (!mailV3OpenTo(grant.userId)) return { kind: "closed" };
    // A token for another notification acts on nothing: 404, like a foreign id.
    if (grant.notificationId !== id) return { kind: "not_found" };
    const row = await prisma.notification.findFirst({
      where: { id, userId: grant.userId },
      select: { sourceEmailId: true },
    });
    if (!row) return { kind: "not_found" };
    return { kind: "ok", userId: grant.userId, sourceEmailId: row.sourceEmailId };
  }

  app.post(
    "/:id/done",
    {
      schema: { params: actionParamsSchema, body: actionBodySchema },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { token } = request.body as { token: string };
      const grant = await resolveGrant(id, token);
      if (grant.kind === "unauthorized") {
        return reply.code(401).send({ error: "Invalid or expired token" });
      }
      if (grant.kind === "closed") return replyRouteNotFound(request, reply);
      if (grant.kind === "not_found") return reply.code(404).send(NOT_FOUND);
      let alreadyClear = true;
      if (grant.sourceEmailId) {
        const result = await dismissEmailAttention(grant.userId, grant.sourceEmailId);
        if (result.ok && !result.alreadyClear) {
          alreadyClear = false;
          noteEmailOutcome(grant.userId, grant.sourceEmailId, "DISMISSED");
        }
      }
      await markNotificationRead(grant.userId, id);
      return { ok: true, action: "done", alreadyClear };
    },
  );

  app.post(
    "/:id/later",
    {
      schema: { params: actionParamsSchema, body: actionBodySchema },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { token } = request.body as { token: string };
      const grant = await resolveGrant(id, token);
      if (grant.kind === "unauthorized") {
        return reply.code(401).send({ error: "Invalid or expired token" });
      }
      if (grant.kind === "closed") return replyRouteNotFound(request, reply);
      if (grant.kind === "not_found") return reply.code(404).send(NOT_FOUND);
      if (!grant.sourceEmailId) {
        // Later is a reminder about a mail; nothing else has one to set.
        return reply.code(422).send({ error: "Later is only available for mail notifications." });
      }
      const result = await remindLaterFromPush({
        userId: grant.userId,
        emailId: grant.sourceEmailId,
      });
      // The mail behind the notification is gone (deleted, or not the user's).
      if (!result.ok) return reply.code(404).send(NOT_FOUND);
      noteEmailOutcome(grant.userId, grant.sourceEmailId, "SNOOZED");
      await markNotificationRead(grant.userId, id);
      return { ok: true, action: "later", created: result.created };
    },
  );
}
