/**
 * Attention Receipt API
 *
 * "What did Klorn do (or not do) on my behalf today?"
 *
 * GET /api/inbox/receipt/today
 *   Returns a structured daily receipt:
 *   - silenced:  items that were seen but intentionally not surfaced
 *   - queued:    items placed in the inbox (no push)
 *   - pushed:    items that triggered a push notification
 *   - auto:      items that were auto-handled without asking the user
 *   - summary:   aggregate counts + narrative
 *   Each auto item carries `undo`: available / undone / unavailable.
 *
 * POST /api/inbox/receipt/undo/:pendingActionId
 *   Takes an auto-handled action back now, when it has an inverse
 *   (agentcore/receipt-undo.ts). Otherwise refused; never a new proposal.
 *
 * This is how EVE/Klorn builds trust: not by showing what it did,
 * but by being transparent about what it *didn't* interrupt you with.
 *
 * The receipt is derived from:
 *   - AttentionItem (tier field) for the current day
 *   - PushDeliveryLog for push outcomes
 *   - PendingAction (EXECUTED) for auto-handled items
 *   - EmailProcessingLog for silenced email signals
 */

import type { DailyReceipt, ReceiptItem, ReceiptUndoResponse } from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import {
  type ReceiptUndoOutcome,
  receiptUndoState,
  undoReceiptAction,
} from "../agentcore/receipt-undo.js";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { prisma } from "../db.js";
import { resolveTierReason } from "../judge/tier-reason-strings.js";
import { resolveReaderLanguage } from "../notify/request-language.js";
import { localDayUtcRange } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";

export async function receiptRoutes(app: FastifyInstance) {
  // Plugin-level auth + paywall gate (the per-route requireAuth below is kept
  // and idempotent). Both guards run after requireAuth so request.userId is
  // set; both are no-ops pre-launch. Reading the daily receipt and taking back
  // an executed action (/undo) are open to the free tier (requireAppAccess): a
  // FREE user can always take back what Klorn did on their behalf (founder
  // rule, launch audit A6). /undo runs only a dedicated inverse
  // (agentcore/receipt-undo.ts), never the original tool, so it cannot re-run
  // a paid action.
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireAppAccess);

  app.get("/today", { preHandler: requireAuth }, async (request): Promise<DailyReceipt> => {
    const userId = getUserId(request);

    // Today's window in the user's timezone (product default when unset), so
    // the receipt's day matches the briefing's and the activity page's.
    const tz = await getUserTimeZone(userId);
    const { dateKey, gte: todayStart, lt: todayEnd } = localDayUtcRange(new Date(), tz);

    // Fetch all AttentionItems surfaced today
    const attentionItems = await (
      prisma.attentionItem as unknown as {
        findMany: (args: unknown) => Promise<
          Array<{
            id: string;
            title: string;
            source: string;
            type: string;
            tier: string | null;
            tierReason: string | null;
            surfacedAt: Date;
            agentTierSetAt: Date | null;
          }>
        >;
      }
    ).findMany({
      where: {
        userId,
        surfacedAt: { gte: todayStart, lt: todayEnd },
      },
      select: {
        id: true,
        title: true,
        source: true,
        type: true,
        tier: true,
        tierReason: true,
        surfacedAt: true,
        agentTierSetAt: true,
      },
      orderBy: { surfacedAt: "asc" },
    });

    // Fetch push delivery logs for today to correlate outcomes
    const pushLogs = await prisma.pushDeliveryLog.findMany({
      // Web push only: one row per notification, as this map assumes.
      where: { userId, channel: "web", createdAt: { gte: todayStart, lt: todayEnd } },
      select: { notificationId: true, status: true, clickedAt: true },
    });
    const pushByNotifId = new Map(pushLogs.map((p) => [p.notificationId, p]));

    // Fetch auto-executed pending actions today (no user prompt)
    const autoActions = await prisma.pendingAction.findMany({
      where: {
        userId,
        status: "EXECUTED",
        updatedAt: { gte: todayStart, lt: todayEnd },
      },
      select: {
        id: true,
        toolName: true,
        toolArgs: true,
        reasoning: true,
        updatedAt: true,
        undoneAt: true,
      },
      orderBy: { updatedAt: "asc" },
    });
    // Whether each one really ran, and with what result: Undo is offered only
    // for an action whose inverse can run (agentcore/receipt-undo.ts).
    const outboxes =
      autoActions.length === 0
        ? []
        : await prisma.actionOutbox.findMany({
            where: { userId, pendingActionId: { in: autoActions.map((a) => a.id) } },
            select: { pendingActionId: true, status: true, result: true },
          });
    const outboxByAction = new Map(outboxes.map((o) => [o.pendingActionId, o]));

    // Fetch silenced email processing logs (SHADOW mode)
    const shadowLogs = await prisma.emailProcessingLog.findMany({
      where: {
        userId,
        mode: "SHADOW",
        processedAt: { gte: todayStart, lt: todayEnd },
      },
      select: { id: true, emailId: true, action: true, processedAt: true },
      take: 50,
    });

    // Rule-based reasons are stored as keys ("action.awaitingApproval") and
    // become words here, in the reader's language. A failed lookup reads as English.
    const language = await resolveReaderLanguage({
      userId,
      acceptLanguage: request.headers["accept-language"],
    }).catch(() => "en");

    // Categorize attention items by tier
    const silenced: ReceiptItem[] = [];
    const queued: ReceiptItem[] = [];
    const pushed: ReceiptItem[] = [];

    for (const item of attentionItems) {
      const base: ReceiptItem = {
        id: item.id,
        title: item.title,
        source: item.source,
        type: item.type,
        tierReason: resolveTierReason(item.tierReason, language),
        surfacedAt: item.surfacedAt.toISOString(),
      };

      // Legacy CALL rows (retired tier) deliver as PUSH — see tiers.ts.
      const tier = item.tier === "CALL" ? "PUSH" : item.tier || "QUEUE";
      if (tier === "SILENT") {
        silenced.push(base);
      } else if (tier === "PUSH" && item.agentTierSetAt == null) {
        // Find matching push log
        const push = pushLogs.find((p) => pushByNotifId.has(p.notificationId ?? ""));
        pushed.push({
          ...base,
          pushStatus: push?.status ?? "SENT",
          pushClickedAt: push?.clickedAt?.toISOString() ?? null,
        });
      } else {
        // Includes a PUSH lane an MCP agent set (step A2b): moving an item to PUSH
        // sends nothing, so it is not a push and not an interruption.
        queued.push(base);
      }
    }

    // AUTO items from pending actions
    const auto: ReceiptItem[] = autoActions.map((a) => ({
      id: a.id,
      title: a.reasoning?.slice(0, 80) ?? a.toolName.replace(/_/g, " "),
      source: "PENDING_ACTION",
      type: "DECISION",
      tierReason: "Auto-executed — low risk, pre-approved",
      surfacedAt: a.updatedAt.toISOString(),
      undo: receiptUndoState({
        toolName: a.toolName,
        toolArgs: a.toolArgs,
        undoneAt: a.undoneAt,
        outbox: outboxByAction.get(a.id) ?? null,
      }),
    }));

    // Silent email signals
    const silencedEmails: ReceiptItem[] = shadowLogs.map((l) => ({
      id: l.id,
      title: `Email signal (${l.action})`,
      source: "EMAIL",
      type: "REPLY_NEEDED",
      tierReason: "Observed in SHADOW mode — not surfaced yet",
      surfacedAt: l.processedAt.toISOString(),
    }));

    const allSilenced = [...silenced, ...silencedEmails];
    const totalSeen = attentionItems.length + shadowLogs.length;
    const totalInterrupted = pushed.length;
    const autoHandled = auto.length;
    const savedFromInbox = allSilenced.length;

    const narrative = buildNarrative(totalSeen, totalInterrupted, savedFromInbox, autoHandled);

    return {
      date: dateKey,
      silenced: allSilenced,
      queued,
      pushed,
      auto,
      summary: {
        totalSeen,
        totalInterrupted,
        savedFromInbox,
        autoHandled,
        narrative,
      },
    };
  });

  // Take back an auto-handled action now: the click is the user's consent, so
  // there is no second approval. Idempotent; refused when there is no inverse.
  app.post(
    "/undo/:pendingActionId",
    {
      preHandler: requireAuth,
      schema: { params: undoParamsSchema },
      // Open to FREE and it reaches a mail or calendar provider: bound it.
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const userId = getUserId(request);
      const { pendingActionId } = request.params as { pendingActionId: string };
      const outcome = await undoReceiptAction(userId, pendingActionId);
      const answer = UNDO_ANSWERS[outcome];
      return reply.code(answer.status).send(answer.body);
    },
  );
}

const undoParamsSchema = {
  type: "object",
  required: ["pendingActionId"],
  properties: { pendingActionId: { type: "string", minLength: 1, maxLength: 64 } },
} as const;

/**
 * Fixed answers: never a provider's or the database's text. A not-found answer
 * is the same for a missing id and another user's (ownership-not-found guard).
 */
const UNDO_ANSWERS: Readonly<
  Record<ReceiptUndoOutcome, { status: number; body: ReceiptUndoResponse }>
> = {
  undone: { status: 200, body: { ok: true, code: "UNDONE", message: "Undone." } },
  already_undone: {
    status: 200,
    body: { ok: true, code: "ALREADY_UNDONE", message: "This was already undone." },
  },
  not_found: {
    status: 404,
    body: { ok: false, code: "NOT_FOUND", message: "Action not found." },
  },
  not_undoable: {
    status: 409,
    body: { ok: false, code: "NOT_UNDOABLE", message: "This action can't be undone." },
  },
  running: {
    status: 409,
    body: { ok: false, code: "UNDO_RUNNING", message: "This action is already being undone." },
  },
  failed: {
    status: 502,
    body: { ok: false, code: "UNDO_FAILED", message: "Could not undo this action. Try again." },
  },
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildNarrative(
  totalSeen: number,
  interrupted: number,
  silenced: number,
  autoHandled: number,
): string {
  const parts: string[] = [];

  if (totalSeen === 0) {
    return "No signals were processed today yet.";
  }

  parts.push(`Klorn evaluated ${totalSeen} signal${totalSeen !== 1 ? "s" : ""} today.`);

  if (silenced > 0) {
    parts.push(
      `${silenced} ${silenced === 1 ? "item was" : "items were"} silenced to protect your focus.`,
    );
  }

  if (interrupted > 0) {
    parts.push(
      `${interrupted} ${interrupted === 1 ? "push was" : "pushes were"} sent — only what mattered.`,
    );
  } else {
    parts.push("No pushes were sent — nothing was urgent enough.");
  }

  if (autoHandled > 0) {
    parts.push(
      `${autoHandled} low-risk ${autoHandled === 1 ? "action was" : "actions were"} handled automatically.`,
    );
  }

  return parts.join(" ");
}
