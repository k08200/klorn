/**
 * Inbox Command Center API.
 *
 * GET /api/inbox/summary collapses the four signal sources (pending actions,
 * tasks, today's events, agent_proposal notifications) into a single response
 * with a deterministic Top 3 + a today section. The frontend renders it
 * directly — no client-side ranking.
 *
 * GET /api/inbox/reply-needed returns emails where needsReply=true, ordered
 * by confidence desc then receivedAt desc — used by the Command Center sidebar.
 */
// The reply-needed wire shape lives in @klorn/contract (single source of
// truth with the Command Center sidebar).
import type { ReplyNeededResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { prisma } from "../db.js";
import { todayCustomerReplies } from "../mail/today-customer-replies.js";
import { buildInboxSummary } from "../pim/inbox-summary.js";
import { buildOperatingPlan } from "../pim/operating-plan.js";

const REPLY_NEEDED_LIMIT = 8;

export function inboxRoutes(app: FastifyInstance) {
  app.addHook("preHandler", requireAuth);
  // Usable free tier: the decision queue is core firewall value, so admit any
  // non-hard-walled user (free included). No-op pre-launch.
  app.addHook("preHandler", requireAppAccess);

  app.get("/summary", (request) => {
    const userId = getUserId(request);
    return buildInboxSummary(userId);
  });

  app.get("/operating-plan", (request) => {
    const userId = getUserId(request);
    return buildOperatingPlan(userId);
  });

  app.get<{ Querystring: { cursor?: string } }>(
    "/customer-replies",
    {
      schema: {
        querystring: {
          type: "object",
          properties: { cursor: { type: "string", minLength: 1, maxLength: 64 } },
        },
      },
    },
    (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      return todayCustomerReplies(getUserId(request), new Date(), request.query.cursor);
    },
  );

  app.get("/reply-needed", async (request): Promise<ReplyNeededResponse> => {
    const userId = getUserId(request);
    const rows = await prisma.emailMessage.findMany({
      where: { userId, needsReply: true },
      orderBy: [{ needsReplyConfidence: "desc" }, { receivedAt: "desc" }],
      take: REPLY_NEEDED_LIMIT,
      select: {
        id: true,
        subject: true,
        from: true,
        snippet: true,
        needsReplyReason: true,
        needsReplyConfidence: true,
        receivedAt: true,
      },
    });
    return {
      emails: rows.map((r) => ({
        ...r,
        receivedAt: r.receivedAt.toISOString(),
      })),
    };
  });
}
