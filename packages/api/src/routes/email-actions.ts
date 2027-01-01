/**
 * Mail cleanup action routes (docs/design/mail-cleanup-actions.md, PR2), under
 * /api/email/actions, behind MAIL_CLEANUP_ENABLED (spam and not spam also behind
 * MAIL_SPAM_ACTIONS_ENABLED). Both take the rollout cohort; while off every route
 * answers Fastify's default 404, even unauthenticated.
 *
 *   POST /api/email/actions                    {action, ids ≤100} | {planId, idsHash}
 *   POST /api/email/actions/plan               {action, selector} → a dry run (planId)
 *   POST /api/email/actions/plans/:id/confirm  {idsHash}
 *   POST /api/email/actions/plans/:id/cancel
 *   POST /api/email/actions/:batchId/undo
 *   GET  /api/email/actions                    recently cleaned
 *   GET  /api/email/actions/ads                how much advertising there is
 *   POST /api/email/actions/ads/plan           {account?} → who it is from (planId)
 *   POST /api/email/actions/ads/clear          {planId, idsHash, leaveOut, unsubscribe}
 *
 * The three /ads routes also need PLANS_V2_ENABLED (mail/clear-ads.ts).
 *
 * Envelope `{ success, data?, error?, code? }`; `code` is a fixed string. An id
 * that is not the caller's is answered exactly like a missing one (404 for a
 * plan or batch, a NOT_FOUND item failure for a mail). Free in every plan
 * (decision 12): no entitlement check. The existing single and bulk routes are
 * unchanged (the Mac app depends on them).
 */

import type { FastifyInstance, FastifyReply, preHandlerAsyncHookHandler } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { takeBulkTaste } from "../billing/bulk-taste.js";
import {
  clearAdsOpenTo,
  MAIL_CLEANUP_FLAGS,
  mailCleanupLive,
  mailSpamActionsOpenTo,
} from "../config.js";
import { prisma } from "../db.js";
import { adsToClear, clearAds, countAds, planAds } from "../mail/clear-ads.js";
import {
  MAIL_ACTIONS,
  type MailAction,
  type MailActionSource,
} from "../mail/mail-action-ledger.js";
import {
  cancelPlan,
  createPlan,
  type MailSelector,
  PLAN_REFUSAL_MESSAGE,
  resolveSelector,
} from "../mail/mail-action-plan.js";
import { confirmPlan } from "../mail/mail-action-plan-run.js";
import { undoMailBatch } from "../mail/mail-action-undo.js";
import { executeMailAction, resumeStaleBatches } from "../mail/mail-actions.js";
import { captureDbFailure } from "../report-db-failure.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate, replyRouteNotFound } from "./dark-route-gate.js";

const MAX_IDS = 100;
const RECENT_LIMIT = 20;

const LANES = ["PUSH", "MEETING", "QUEUE", "INFO", "SILENT"] as const;

const idsBody = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: [...MAIL_ACTIONS] },
    ids: {
      type: "array",
      minItems: 1,
      maxItems: MAX_IDS,
      uniqueItems: true,
      items: { type: "string", minLength: 1, maxLength: 128 },
    },
    planId: { type: "string", minLength: 1, maxLength: 64 },
    idsHash: { type: "string", minLength: 64, maxLength: 64 },
  },
} as const;

const selectorSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    lanes: {
      type: "array",
      maxItems: 5,
      uniqueItems: true,
      items: { type: "string", enum: [...LANES] },
    },
    from: { type: "string", minLength: 3, maxLength: 320 },
    fromDomain: { type: "string", minLength: 3, maxLength: 253 },
    olderThanDays: { type: "integer", minimum: 1, maximum: 3650 },
    receivedAfter: { type: "string", format: "date-time" },
    receivedBefore: { type: "string", format: "date-time" },
    listMail: { type: "boolean" },
    promotional: { type: "boolean" },
    account: { type: "string", minLength: 1, maxLength: 128 },
    includeStarred: { type: "boolean" },
  },
} as const;

const planBody = {
  type: "object",
  required: ["action", "selector"],
  additionalProperties: false,
  properties: {
    action: { type: "string", enum: [...MAIL_ACTIONS] },
    selector: selectorSchema,
  },
} as const;

const confirmBody = {
  type: "object",
  required: ["idsHash"],
  additionalProperties: false,
  properties: { idsHash: { type: "string", minLength: 64, maxLength: 64 } },
} as const;

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

const accountSchema = { type: "string", minLength: 1, maxLength: 128 } as const;

const adsQuery = {
  type: "object",
  additionalProperties: false,
  properties: { account: accountSchema },
} as const;

const clearAdsBody = {
  type: "object",
  required: ["planId", "idsHash", "leaveOut", "unsubscribe"],
  additionalProperties: false,
  properties: {
    planId: { type: "string", minLength: 1, maxLength: 64 },
    idsHash: { type: "string", minLength: 64, maxLength: 64 },
    leaveOut: {
      type: "array",
      maxItems: 1000,
      items: { type: "string", minLength: 1, maxLength: 320 },
    },
    unsubscribe: { type: "boolean" },
  },
} as const;

const SPAM_ACTIONS: ReadonlySet<MailAction> = new Set(["spam", "not_spam"]);

const MESSAGES: Record<string, string> = {
  NOT_FOUND: "Not found.",
  PLAN_USED: "This plan already ran.",
  PLAN_CANCELLED: "This plan was cancelled.",
  PLAN_EXPIRED: "This plan expired. Make a new one.",
  PLAN_MISMATCH: "This plan changed. Review it again.",
  BATCH_RUNNING: "This clean-up is still running.",
  ALREADY_UNDONE: "This clean-up was already undone.",
  UNDO_EXPIRED: "This clean-up can no longer be undone.",
  NOT_UNDOABLE: "An unsubscribe cannot be undone.",
  INVALID_REQUEST: "Send either an action with ids, or a plan id with its hash.",
  UNDO_RUNNING: "This clean-up is being undone.",
};

function fail(reply: FastifyReply, status: number, code: string, error = MESSAGES[code]) {
  return reply.code(status).send({ success: false, error: error ?? "Request failed.", code });
}

/** Spam and not spam need their own flag too; while it is off they are not an action at all. */
function actionOpen(userId: string, action: MailAction): boolean {
  return !SPAM_ACTIONS.has(action) || mailSpamActionsOpenTo(userId);
}

/** Chat plans (PR6) run only through their own confirm, behind CHAT_MAIL_ACTIONS_ENABLED. */
const CHAT_SOURCES: ReadonlySet<MailActionSource> = new Set(["CHAT", "TELEGRAM"]);

async function runPlan(userId: string, planId: string, idsHash: string, reply: FastifyReply) {
  const plan = await prisma.mailActionPlan.findFirst({
    where: { id: planId, userId },
    select: { count: true },
  });
  const taste = await takeBulkTaste(userId, { mails: plan?.count });
  if (!taste.ok) return reply.code(403).send({ success: false, ...taste.body });
  // The flag is checked before the plan is consumed, so a refusal never burns it.
  const run = await confirmPlan(
    userId,
    planId,
    idsHash,
    (action, source) => !CHAT_SOURCES.has(source) && actionOpen(userId, action),
  );
  if (!run.ok) {
    await taste.giveBack();
    return fail(reply, run.code === "NOT_FOUND" ? 404 : 409, run.code);
  }
  const result = run.result;
  return reply.code(result.status === "RUNNING" ? 202 : 200).send({ success: true, data: result });
}

/** The /ads routes are part of the new plans: anyone else gets the default 404. */
const clearAdsGate: preHandlerAsyncHookHandler = async (request, reply) => {
  if (!clearAdsOpenTo(getUserId(request))) return replyRouteNotFound(request, reply);
};

async function runClearAds(
  userId: string,
  body: { planId: string; idsHash: string; leaveOut: string[]; unsubscribe: boolean },
  reply: FastifyReply,
) {
  const chosen = await adsToClear(userId, body.planId, body);
  if (!chosen) return fail(reply, 404, "NOT_FOUND");
  // One weekly tidy-up on Free, its unsubscribes included.
  const taste = await takeBulkTaste(userId, {
    mails: chosen.ids.length,
    senders: chosen.unsubscribe.length,
  });
  if (!taste.ok) return reply.code(403).send({ success: false, ...taste.body });
  try {
    const run = await clearAds(userId, body, chosen);
    if (!run.ok) {
      await taste.giveBack();
      return fail(reply, run.code === "NOT_FOUND" ? 404 : 409, run.code);
    }
    return reply
      .code(run.result.status === "RUNNING" ? 202 : 200)
      .send({ success: true, data: run.result });
  } catch (err) {
    await taste.giveBack();
    throw err;
  }
}

/** Per batch, its mails left as UNDO_FAILED by a restore. One query; none for no batches. */
async function undoFailedCounts(userId: string, batchIds: string[]): Promise<Map<string, number>> {
  if (batchIds.length === 0) return new Map();
  const rows = await prisma.mailActionItem.groupBy({
    by: ["batchId"],
    where: { userId, batchId: { in: batchIds }, status: "UNDO_FAILED" },
    _count: { _all: true },
  });
  return new Map(rows.map((row) => [row.batchId, row._count._all]));
}

async function recentBatches(userId: string) {
  // A background batch whose run died with a restart is picked up again here.
  void resumeStaleBatches(userId).catch((err) => {
    captureDbFailure("[MAIL-ACTIONS] resume failed", err, {
      tags: { scope: "mail-actions.resume" },
      extra: { userId },
    });
  });
  const batches = await prisma.mailActionBatch.findMany({
    // Auto-tidy writes one batch per mail and has its own list (routes/mail-tidy.ts).
    where: { userId, source: { not: "AUTOMATION" } },
    orderBy: { createdAt: "desc" },
    take: RECENT_LIMIT,
    select: {
      id: true,
      action: true,
      source: true,
      status: true,
      requested: true,
      succeeded: true,
      failed: true,
      undoExpiresAt: true,
      undoneAt: true,
      createdAt: true,
    },
  });
  const undoFailed = await undoFailedCounts(
    userId,
    batches.map((batch) => batch.id),
  );
  return {
    success: true,
    data: {
      batches: batches.map((batch) => ({
        ...batch,
        // Mails a restore tried and could not bring back: the list offers "Retry restore".
        undoFailed: undoFailed.get(batch.id) ?? 0,
        undoExpiresAt: batch.undoExpiresAt.toISOString(),
        undoneAt: batch.undoneAt?.toISOString() ?? null,
        createdAt: batch.createdAt.toISOString(),
      })),
    },
  };
}

export async function emailActionRoutes(app: FastifyInstance) {
  app.addHook("onRequest", darkRouteGate(mailCleanupLive));

  app.post(
    "/",
    {
      preHandler: [requireAuth, cohortGate(MAIL_CLEANUP_FLAGS)],
      schema: { body: idsBody },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const body = request.body as {
        action?: MailAction;
        ids?: string[];
        planId?: string;
        idsHash?: string;
      };
      if (body.planId && body.idsHash && !body.action && !body.ids) {
        return runPlan(userId, body.planId, body.idsHash, reply);
      }
      if (!body.action || !body.ids || body.planId || body.idsHash) {
        return fail(reply, 400, "INVALID_REQUEST");
      }
      if (!actionOpen(userId, body.action)) return fail(reply, 404, "NOT_FOUND");
      const result = await executeMailAction({
        userId,
        action: body.action,
        source: "UI",
        emailIds: body.ids,
        explicit: true,
      });
      return { success: true, data: result };
    },
  );

  app.post(
    "/plan",
    {
      preHandler: [requireAuth, cohortGate(MAIL_CLEANUP_FLAGS)],
      schema: { body: planBody },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { action, selector } = request.body as { action: MailAction; selector: MailSelector };
      if (!actionOpen(userId, action)) return fail(reply, 404, "NOT_FOUND");
      const resolved = await resolveSelector(userId, selector, action);
      if (!resolved.ok) {
        return fail(reply, 400, resolved.refused, PLAN_REFUSAL_MESSAGE[resolved.refused]);
      }
      const plan = await createPlan({ userId, action, source: "UI", selector, ids: resolved.ids });
      return { success: true, data: plan };
    },
  );

  app.post(
    "/plans/:id/confirm",
    {
      preHandler: [requireAuth, cohortGate(MAIL_CLEANUP_FLAGS)],
      schema: { params: idParams, body: confirmBody },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { idsHash } = request.body as { idsHash: string };
      return runPlan(getUserId(request), id, idsHash, reply);
    },
  );

  app.post(
    "/plans/:id/cancel",
    {
      preHandler: [requireAuth, cohortGate(MAIL_CLEANUP_FLAGS)],
      schema: { params: idParams },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const result = await cancelPlan(getUserId(request), id);
      if (!result.ok) return fail(reply, result.code === "NOT_FOUND" ? 404 : 409, result.code);
      return { success: true, data: { planId: id, cancelled: true } };
    },
  );

  app.post(
    "/:id/undo",
    {
      preHandler: [requireAuth, cohortGate(MAIL_CLEANUP_FLAGS)],
      schema: { params: idParams },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const userId = getUserId(request);
      // Undoing spam / not spam is the spam action too: its flag off, it is not found.
      const result = await undoMailBatch(userId, id, {
        allow: (action) => actionOpen(userId, action),
      });
      if (result.kind === "not_found") return fail(reply, 404, "NOT_FOUND");
      if (result.kind === "refused") return fail(reply, 409, result.code);
      if (result.kind === "running") {
        return reply.code(202).send({ success: true, data: { batchId: id, status: "UNDOING" } });
      }
      const { kind: _kind, ...data } = result;
      return { success: true, data: { batchId: id, ...data } };
    },
  );

  const adsHandlers = [requireAuth, cohortGate(MAIL_CLEANUP_FLAGS), clearAdsGate];

  app.get(
    "/ads",
    {
      preHandler: adsHandlers,
      schema: { querystring: adsQuery },
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { account } = request.query as { account?: string };
      const found = await countAds(getUserId(request), account);
      if (!found) return fail(reply, 404, "NOT_FOUND");
      return { success: true, data: found };
    },
  );

  app.post(
    "/ads/plan",
    {
      preHandler: adsHandlers,
      schema: { body: adsQuery },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { account } = request.body as { account?: string };
      const plan = await planAds(getUserId(request), account);
      if (!plan) return fail(reply, 404, "NOT_FOUND");
      return { success: true, data: plan };
    },
  );

  app.post(
    "/ads/clear",
    {
      preHandler: adsHandlers,
      schema: { body: clearAdsBody },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) =>
      runClearAds(
        getUserId(request),
        request.body as {
          planId: string;
          idsHash: string;
          leaveOut: string[];
          unsubscribe: boolean;
        },
        reply,
      ),
  );

  app.get(
    "/",
    {
      preHandler: [requireAuth, cohortGate(MAIL_CLEANUP_FLAGS)],
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request) => recentBatches(getUserId(request)),
  );
}
