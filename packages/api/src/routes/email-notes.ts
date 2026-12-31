/**
 * GET /api/email/:id/notes: Klorn's own lines about one open mail
 * (mail/mail-notes.ts). While every part is off the route answers Fastify's
 * default 404, even unauthenticated.
 */

import type { MailNotesResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { isOnNewFree } from "../billing/plan-holder.js";
import { mailNotesLive, mailNotesOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { mailNotesFor } from "../mail/mail-notes.js";
import { darkRouteGate, replyRouteNotFound } from "./dark-route-gate.js";

const params = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

export async function emailNotesRoutes(app: FastifyInstance) {
  app.get(
    "/:id/notes",
    {
      onRequest: darkRouteGate(mailNotesLive),
      preHandler: requireAuth,
      schema: { params },
      config: { rateLimit: { max: 120, timeWindow: "1 minute" } },
    },
    async (request, reply): Promise<MailNotesResponse> => {
      const userId = getUserId(request);
      if (!mailNotesOpenTo(userId)) return replyRouteNotFound(request, reply) as never;
      const { id } = request.params as { id: string };
      const mail = await prisma.emailMessage.findFirst({
        where: { userId, OR: [{ id }, { gmailId: id }] },
        select: {
          id: true,
          from: true,
          subject: true,
          snippet: true,
          body: true,
          fromAddress: true,
          linkedInboxAccountId: true,
          dmarcPass: true,
          receivedAt: true,
        },
      });
      if (!mail) return reply.code(404).send({ error: "Email not found" } as never);
      const notes = await mailNotesFor(userId, mail);
      if (notes.bill === null || !(await isOnNewFree(userId))) return notes;
      return { ...notes, bill: null, billWentUp: true };
    },
  );
}
