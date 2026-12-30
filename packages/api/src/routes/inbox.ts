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
 *
 * PATCH /api/inbox/customer-replies/:emailId/deadline sets the user's own
 * deadline on one of their open inbound quote requests.
 *
 * PATCH /api/inbox/customer-replies/:emailId/done closes (or reopens) a request
 * the user answered themselves: an IMAP mail, or a Gmail thread while
 * CUSTOMER_REPLY_GMAIL_DONE_ENABLED is open to them.
 */
// The reply-needed wire shape lives in @klorn/contract (single source of
// truth with the Command Center sidebar).
import type {
  CustomerReplyDeadlineRequest,
  CustomerReplyDeadlineResponse,
  CustomerReplyDoneRequest,
  CustomerReplyDoneResponse,
  ReplyNeededResponse,
} from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { prisma } from "../db.js";
import {
  setCustomerReplyDone,
  setQuoteManualDeadline,
  todayCustomerReplies,
} from "../mail/today-customer-replies.js";
import { buildInboxSummary } from "../pim/inbox-summary.js";
import { buildOperatingPlan } from "../pim/operating-plan.js";

const REPLY_NEEDED_LIMIT = 8;

// Canonical ISO 8601 UTC as Date#toISOString writes it; the roundtrip below
// rejects impossible dates ("2026-02-30T00:00:00.000Z") the pattern admits.
const CANONICAL_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function parseCanonicalUtc(value: string): Date | null {
  if (!CANONICAL_UTC.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(+date) || date.toISOString() !== value) return null;
  return date;
}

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

  app.patch<{ Params: { emailId: string }; Body: CustomerReplyDeadlineRequest }>(
    "/customer-replies/:emailId/deadline",
    {
      schema: {
        params: {
          type: "object",
          required: ["emailId"],
          properties: { emailId: { type: "string", minLength: 1, maxLength: 64 } },
        },
        body: {
          type: "object",
          required: ["dueAt"],
          additionalProperties: false,
          properties: { dueAt: { type: "string", minLength: 24, maxLength: 24 } },
        },
      },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const dueAt = parseCanonicalUtc(request.body.dueAt);
      if (!dueAt) return reply.code(400).send({ error: "Invalid dueAt" });
      const { emailId } = request.params;
      const updated = await setQuoteManualDeadline(getUserId(request), emailId, dueAt);
      // One answer for missing, foreign, ineligible or changed mail.
      if (!updated) return reply.code(404).send({ error: "Not found" });
      const body: CustomerReplyDeadlineResponse = { emailId, dueAt: dueAt.toISOString() };
      return body;
    },
  );

  app.patch<{ Params: { emailId: string }; Body: CustomerReplyDoneRequest }>(
    "/customer-replies/:emailId/done",
    {
      schema: {
        params: {
          type: "object",
          required: ["emailId"],
          properties: { emailId: { type: "string", minLength: 1, maxLength: 64 } },
        },
        body: {
          type: "object",
          required: ["done"],
          additionalProperties: false,
          properties: { done: { type: "boolean" } },
        },
      },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      reply.header("Cache-Control", "private, no-store");
      const { emailId } = request.params;
      const { done } = request.body;
      const updated = await setCustomerReplyDone(getUserId(request), emailId, done);
      if (!updated) return reply.code(404).send({ error: "Not found" });
      const body: CustomerReplyDoneResponse = { emailId, done };
      return body;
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
