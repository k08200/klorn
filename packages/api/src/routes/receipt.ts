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
import type { Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { isUndoProposal, undoToolName } from "../agentcore/undo-proposal.js";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { prisma } from "../db.js";
import { localDayUtcRange } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";

export async function receiptRoutes(app: FastifyInstance) {
  // Plugin-level auth + paywall gate (the per-route requireAuth below is kept
  // and idempotent). Both guards run after requireAuth so request.userId is
  // set; both are no-ops pre-launch. Reading the daily receipt and asking to
  // reverse an executed action (/undo) are open to the free tier
  // (requireAppAccess): /undo only proposes the reversal, and a FREE user can
  // always take back what Klorn did on their behalf (agentcore/undo-proposal.ts).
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
      select: { id: true, toolName: true, reasoning: true, updatedAt: true },
      orderBy: { updatedAt: "asc" },
    });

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
        tierReason: item.tierReason,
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

  // Mark an auto-handled item for undo (surfaces a new PendingAction to reverse it)
  app.post(
    "/undo/:pendingActionId",
    {
      preHandler: requireAuth,
      // Open to FREE: each call writes a message and a proposal, so bound it.
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request): Promise<ReceiptUndoResponse> => {
      const userId = getUserId(request);
      const { pendingActionId } = request.params as { pendingActionId: string };

      const action = await prisma.pendingAction.findFirst({
        where: { id: pendingActionId, userId, status: "EXECUTED" },
        select: { id: true, toolName: true, toolArgs: true, conversationId: true },
      });

      if (!action) {
        return { ok: false, message: "Action not found or already undone." };
      }
      // A reversal is not itself reversed (no undo_undo_ chains).
      if (isUndoProposal(action.toolName)) {
        return { ok: false, message: "This is already an undo." };
      }

      // Create a reverse proposal in the same conversation
      const undoMessage = await prisma.message.create({
        data: {
          conversationId: action.conversationId,
          role: "ASSISTANT",
          content: `You requested an undo for the action: **${action.toolName.replace(/_/g, " ")}**. Tap Approve to reverse it.`,
          metadata: { source: "agent", hasAction: true },
        },
      });

      await prisma.pendingAction.create({
        data: {
          conversationId: action.conversationId,
          messageId: undoMessage.id,
          userId,
          toolName: undoToolName(action.toolName),
          // Reuse the original toolArgs payload verbatim; cast through
          // Prisma.InputJsonValue because the read type is JsonValue
          // (includes JsonNull) while writes need InputJsonValue.
          toolArgs: (action.toolArgs ?? {}) as Prisma.InputJsonValue,
          reasoning: `Undo requested for: ${action.toolName.replace(/_/g, " ")}`,
        },
      });

      return { ok: true, message: "Undo proposal created — check your inbox." };
    },
  );
}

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
