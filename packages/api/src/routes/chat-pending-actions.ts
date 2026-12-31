/**
 * Chat routes — pending-action list / approve / reject / snooze.
 *
 * The /api/chat surface used to host conversation CRUD (create/list/get/
 * update/delete) plus the agent send-message loop, but POC scope dropped
 * the entire user-initiated chat surface. What remains is the approval
 * gating that turns agent-proposed tool calls into executed ones — the
 * inbox card uses these endpoints to approve, reject, or snooze each
 * PendingAction.
 */

import { createHash } from "node:crypto";
import type { ApprovalClientFields, ApproveErrorCode } from "@klorn/contract";
import type { ActionStatus, Prisma } from "@prisma/client";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { claimAndRunOutboxRow, enqueueAction, type OutboxRow } from "../agentcore/action-outbox.js";
import { resolveActionTarget } from "../agentcore/action-target.js";
import { PRE_APPROVABLE_TOOLS } from "../agentcore/agent-logic.js";
import {
  approvalOutcome,
  draftVersion,
  EDITED_SENT_RESULT,
  replyTargetOf,
  sendInboxOf,
} from "../agentcore/approval-outcome.js";
import { chatDraftEditOpenTo } from "../agentcore/chat-flags.js";
import { validateSendProposal } from "../agentcore/chat-mail-send.js";
import type { ChatSendContext } from "../agentcore/chat-send-account.js";
import { isRetiredAgentMailTool } from "../agentcore/retired-agent-mail-tools.js";
import { isUndoProposal } from "../agentcore/undo-proposal.js";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess, requireEntitled } from "../billing/entitlement-guard.js";
import { PAYWALL_ENABLED } from "../config.js";
import { db, INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import {
  type ActionReceipt,
  isFloorAction,
  mintReceipt,
  sendEmailPayloadHash,
} from "../judge/attention-floor.js";
import { upsertAttentionForPendingAction } from "../judge/attention-mirror.js";
import { noteReplyIfSent } from "../judge/user-outcome.js";
import { recipientFromToolArgs, recordFeedback } from "../learning/feedback.js";
import { chatSendHoldUntil, scheduleHeldChatSend } from "../mail/send-queue.js";
import { logDbFailure } from "../report-db-failure.js";
import { checkAtSend, markOf } from "../support-reply/at-send.js";
import { supportReplyOpenTo } from "../support-reply/flag.js";
import { closeReady, readyMark } from "../support-reply/store.js";

/**
 * Mint an ActionReceipt for the about-to-execute floor action. The receipt
 * pins the bytes the user just clicked "approve" on so that any mutation
 * between this call and the tool-executor read will throw at verify time.
 *
 * inputHash is left empty when the PendingAction wasn't classifier-driven
 * (PR #468 hash lives on AttentionItem; PendingAction may not have one
 * yet for legacy / manual flows). Empty string is metadata-only; verify
 * checks payloadHash, not inputHash.
 */
function mintReceiptForToolArgs(input: {
  toolName: string;
  toolArgs: Record<string, unknown>;
  approvedBy: string;
  inputHash: string;
}): ActionReceipt | null {
  if (!isFloorAction(input.toolName)) return null;
  if (input.toolName === "send_email") {
    const to = typeof input.toolArgs.to === "string" ? input.toolArgs.to : "";
    const subject = typeof input.toolArgs.subject === "string" ? input.toolArgs.subject : "";
    const body = typeof input.toolArgs.body === "string" ? input.toolArgs.body : "";
    return mintReceipt({
      action: "send_email",
      inputHash: input.inputHash,
      payloadHash: sendEmailPayloadHash({ to, subject, body }),
      target: to.trim().toLowerCase(),
      approvedAt: new Date(),
      approvedBy: input.approvedBy,
    });
  }
  // delete_permanent / forward_external aren't shipped as tools yet — wiring
  // here is a no-op until those tools land. The doctrine list still locks
  // them, so adding them later requires only this case + the executor case.
  return null;
}

const idParamSchema = {
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: {
    id: { type: "string", minLength: 1 },
  },
} as const;

const actionIdParamSchema = {
  type: "object",
  additionalProperties: false,
  required: ["actionId"],
  properties: {
    actionId: { type: "string", minLength: 1 },
  },
} as const;

const rejectActionBodySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    reason: { type: "string", minLength: 1, maxLength: 500 },
  },
} as const;

function hasMeaningfulText(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

const draftEditBodySchema = {
  type: "object",
  additionalProperties: false,
  minProperties: 1,
  properties: {
    to: { type: "string", maxLength: 2000 },
    subject: { type: "string", maxLength: 1000 },
    body: { type: "string", maxLength: 40_000 },
  },
} as const;

/** The user confirmed one text and the stored draft is another: nothing is claimed or sent. */
class DraftChangedError extends Error {}

/** A refusal of the approve route, with the code clients act on. */
const approveError = (error: string, code: ApproveErrorCode) => ({ error, code });

const DRAFT_CHANGED = approveError(
  "The draft changed after it was shown. Read it again before sending.",
  "DRAFT_CHANGED",
);

const SUPPORT_REPLIES_OFF = approveError(
  "Support replies are switched off, so this one was not sent.",
  "SUPPORT_REPLIES_OFF",
);

const REPLY_OUTDATED = approveError(
  "This conversation went on after the reply was written, so it was not sent.",
  "REPLY_OUTDATED",
);

/** The anchor message holds what the server knows of a support reply; read only while it is open. */
const withSupportReply = (userId: string) =>
  supportReplyOpenTo(userId) ? { message: { select: { metadata: true } } } : {};

interface ListedAction {
  status: string;
  toolName: string;
  toolArgs: unknown;
  result: string | null;
  message?: { metadata: unknown } | null;
}

/**
 * What a client needs to show a proposal truthfully, next to the stored row:
 * how it ended (`outcome`), which text it shows (`draftVersion`, sent back with
 * the approval) and the account a mail leaves from (`fromInbox`: "primary" or a
 * linked inbox id), found the way the executor finds it.
 */
async function clientFields(userId: string, actions: readonly ListedAction[]) {
  const targets = [
    ...new Set(
      actions.flatMap((a) =>
        a.toolName === "send_email" ? (replyTargetOf(a.toolArgs) ?? []) : [],
      ),
    ),
  ];
  // Null = could not be read: the account is then unknown, and the list still loads.
  const answered =
    targets.length > 0
      ? await prisma.emailMessage
          .findMany({
            where: { userId, OR: [{ id: { in: targets } }, { gmailId: { in: targets } }] },
            select: { id: true, gmailId: true, linkedInboxAccountId: true },
          })
          .catch((err: unknown) => {
            logDbFailure("[PENDING-ACTION] sending account read failed", err, { ids: { userId } });
            return null;
          })
      : [];
  const inboxOf = new Map(
    (answered ?? []).flatMap((m) => {
      const inbox = m.linkedInboxAccountId ?? "primary";
      return [
        [m.gmailId, inbox],
        [m.id, inbox],
      ] as const;
    }),
  );
  return (action: ListedAction): ApprovalClientFields => {
    const sends = action.toolName === "send_email";
    const target = sends ? replyTargetOf(action.toolArgs) : null;
    const chosen = sends ? sendInboxOf(action.toolArgs) : null;
    // An answered mail that is gone leaves the account unknown, as it does for the executor.
    const inbox = target ? (inboxOf.get(target) ?? chosen) : (chosen ?? "primary");
    const mark = sends ? readyMark(action.message?.metadata) : null;
    return {
      ...(mark ? { supportReply: { points: mark.points } } : {}),
      outcome: approvalOutcome(action),
      draftVersion: draftVersion(action.toolName, action.toolArgs),
      fromInbox: !sends || (target && !answered) ? null : inbox,
    };
  };
}

/** An edit changes the text, never the account the server chose for the draft. */
function keptAccount(toolArgs: unknown): ChatSendContext | undefined {
  const inbox = sendInboxOf(toolArgs);
  return inbox ? { inboxes: [inbox] } : undefined;
}

/** A short digest of a draft's content for the audit trail — never the content itself. */
function draftDigest(args: { to: string; subject: string; body: string }): string {
  return createHash("sha256")
    .update(JSON.stringify([args.to, args.subject, args.body]))
    .digest("hex")
    .slice(0, 16);
}

const pendingActionsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    status: { type: "string", maxLength: 500 },
  },
} as const;

/** The approve route's answer to a retired receipt-undo proposal (410). */
const RETIRED_UNDO_PROPOSAL =
  "This undo request can't run. Undo now happens directly from Activity; dismiss this card.";

/** The approve route's answer to a retired agent mail-tool proposal (410). */
const RETIRED_AGENT_MAIL_TOOL =
  "This card can't run. Archive or delete mail from your inbox, or ask the assistant; dismiss this card.";

/**
 * The approve route's paywall: every proposal needs an entitled plan except a
 * retired receipt-undo proposal (agentcore/undo-proposal.ts) or a retired agent
 * mail tool (agentcore/retired-agent-mail-tools.ts), which any plan may bring
 * to the handler, where it is refused (410) without running — a FREE user sees
 * why, not a Pro wall. The name is read from the caller's OWN row only, so
 * another user's id cannot borrow the exemption. Pre-launch it is a no-op like
 * requireEntitled, with no extra read.
 */
async function requireEntitledUnlessRetiredProposal(request: FastifyRequest, reply: FastifyReply) {
  if (!PAYWALL_ENABLED) return;
  const { actionId } = request.params as { actionId: string };
  const own = await db.pendingAction.findFirst({
    where: { id: actionId, userId: getUserId(request) },
    select: { toolName: true },
  });
  if (isUndoProposal(own?.toolName) || isRetiredAgentMailTool(own?.toolName)) return;
  return requireEntitled(request, reply);
}

export async function chatRoutes(app: FastifyInstance) {
  // Every route here is per-user (pending actions, run/dismiss). Gate the whole
  // plugin so revoked/kicked tokens are rejected — bare getUserId() skips the
  // device-kick + password-reset epoch checks that requireAuth enforces.
  app.addHook("preHandler", requireAuth);
  // Paywall (no-op pre-launch): the approvals LIST and the no-effect triage
  // (reject, snooze) are open to the free tier — Today, Approvals and the
  // sidebar badge read them. Approving EXECUTES the action, so that route
  // carries its own entitlement check (waived only for a retired receipt-undo
  // proposal or agent mail tool, which the handler refuses).
  app.addHook("preHandler", requireAppAccess);

  // GET /api/chat/pending-actions — All pending actions for the current user across conversations.
  // Powers the mobile inbox so users can see & act on every "needs your attention" item in one place.
  app.get(
    "/pending-actions",
    { schema: { querystring: pendingActionsQuerySchema } },
    async (request) => {
      const userId = getUserId(request);
      const { status } = request.query as { status?: string };
      const statusFilter = status === "all" ? undefined : status || "PENDING";

      type PendingActionRow = {
        id: string;
        conversationId: string;
        status: string;
        toolName: string;
        toolArgs: string | Record<string, unknown> | null;
        reasoning: string | null;
        result: string | null;
        createdAt: Date;
        conversation?: { id: string; title: string | null } | null;
        message?: { metadata: unknown } | null;
      };
      const actions = (await db.pendingAction.findMany({
        where: { userId, ...(statusFilter ? { status: statusFilter as ActionStatus } : {}) },
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          conversation: { select: { id: true, title: true } },
          ...withSupportReply(userId),
        },
      })) as PendingActionRow[];
      const fields = await clientFields(userId, actions);

      // Resolve a human-readable target label for each action (title/name instead of raw UUID).
      const enriched = await Promise.all(
        actions.map(async (a) => {
          let targetLabel: string | null = null;
          try {
            const parsed = (
              typeof a.toolArgs === "string" ? JSON.parse(a.toolArgs) : (a.toolArgs ?? {})
            ) as Record<string, unknown>;
            targetLabel = await resolveActionTarget(a.toolName, parsed);
          } catch {
            // Malformed toolArgs — leave label null
          }
          return {
            id: a.id,
            conversationId: a.conversationId,
            conversationTitle: a.conversation?.title ?? null,
            status: a.status,
            toolName: a.toolName,
            toolArgs: a.toolArgs,
            targetLabel,
            reasoning: a.reasoning,
            result: a.result,
            ...fields(a),
            createdAt: a.createdAt.toISOString(),
          };
        }),
      );

      return { actions: enriched };
    },
  );

  // GET /api/chat/conversations/:id/pending-actions — Get pending actions for a conversation
  app.get(
    "/conversations/:id/pending-actions",
    { schema: { params: idParamSchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { id } = request.params as { id: string };

      const conversation = await prisma.conversation.findUnique({
        where: { id },
      });
      // Another user's id gets the same 404 as a missing one: no answer says it exists.
      if (!conversation || conversation.userId !== userId) {
        return reply.code(404).send({ error: "Conversation not found" });
      }

      type ActionRow = {
        id: string;
        messageId: string;
        status: string;
        toolName: string;
        toolArgs: string | Record<string, unknown> | null;
        reasoning: string | null;
        result: string | null;
        createdAt: Date;
        message?: { metadata: unknown } | null;
      };
      const anchor = withSupportReply(userId);
      const actions = (await db.pendingAction.findMany({
        where: { conversationId: id },
        orderBy: { createdAt: "desc" },
        ...("message" in anchor ? { include: anchor } : {}),
      })) as ActionRow[];
      const fields = await clientFields(userId, actions);

      // Include resolved targetLabel so the chat preview can show the real
      // task/note/contact name instead of the raw UUID.
      const enriched = await Promise.all(
        actions.map(async (a) => {
          let targetLabel: string | null = null;
          try {
            const parsed = (
              typeof a.toolArgs === "string" ? JSON.parse(a.toolArgs) : (a.toolArgs ?? {})
            ) as Record<string, unknown>;
            targetLabel = await resolveActionTarget(a.toolName, parsed);
          } catch {
            // Malformed toolArgs — leave label null
          }
          const { message: _anchor, ...stored } = a;
          return { ...stored, targetLabel, ...fields(a) };
        }),
      );

      return { actions: enriched };
    },
  );

  // POST /api/chat/pending-actions/:actionId/approve — Approve and execute a pending action
  app.post(
    "/pending-actions/:actionId/approve",
    { schema: { params: actionIdParamSchema }, preHandler: requireEntitledUnlessRetiredProposal },
    async (request, reply) => {
      const userId = getUserId(request);
      const { actionId } = request.params as { actionId: string };

      const action = await db.pendingAction.findUnique({
        where: { id: actionId },
      });

      if (!action || action.userId !== userId) {
        return reply.code(404).send({ error: "Action not found" });
      }
      if (action.status !== "PENDING") {
        return reply
          .code(400)
          .send(
            approveError(`Action already ${action.status.toLowerCase()}`, "ACTION_ALREADY_DECIDED"),
          );
      }
      // A receipt undo once wrote `undo_<tool>` proposals that nothing can
      // execute (agentcore/undo-proposal.ts). Refused before anything is claimed
      // or run, with words instead of the executor's "Unknown function".
      if (isUndoProposal(action.toolName)) {
        return reply.code(410).send(approveError(RETIRED_UNDO_PROPOSAL, "UNDO_PROPOSAL_RETIRED"));
      }
      // archive_email / delete_email were offered to the agent with no
      // executor behind them; a row written then can never run. Refused the
      // same way, before anything is claimed.
      if (isRetiredAgentMailTool(action.toolName)) {
        return reply
          .code(410)
          .send(approveError(RETIRED_AGENT_MAIL_TOOL, "AGENT_MAIL_TOOL_RETIRED"));
      }

      // toolArgs is JSONB post-#332 (already parsed), but legacy rows can
      // still be JSON strings.
      const parseArgs = (raw: unknown) => (typeof raw === "string" ? JSON.parse(raw) : (raw ?? {}));
      let toolArgs = parseArgs(action.toolArgs);

      // The version of the draft the user confirmed. Another device may have edited
      // it since; a client that sends none (the web, older apps), or the null the
      // list gives for anything but a mail, approves the stored draft, as before.
      const confirmed = (request.body as { draftVersion?: unknown } | null)?.draftVersion ?? null;
      if (confirmed !== null && typeof confirmed !== "string") {
        return reply.code(400).send({ error: "draftVersion must be a string or null" });
      }
      const isAnotherDraft = (args: unknown) =>
        confirmed !== null && draftVersion(action.toolName, args) !== confirmed;
      if (isAnotherDraft(toolArgs)) return reply.code(409).send(DRAFT_CHANGED);

      // A support reply whose conversation went on may not be sent any more: closed, and said so
      // now. "unknown" (Gmail did not answer) goes on; the outbox asks again before it sends.
      // While the feature is closed nothing of it is sent, and its points to look at are not shown.
      if (
        action.toolName === "send_email" &&
        !supportReplyOpenTo(userId) &&
        (await markOf(userId, actionId, toolArgs))
      ) {
        await closeReady(userId, actionId);
        return reply.code(409).send(SUPPORT_REPLIES_OFF);
      }
      if (
        action.toolName === "send_email" &&
        (await checkAtSend(userId, actionId, toolArgs)).kind === "outdated"
      ) {
        await closeReady(userId, actionId);
        return reply.code(409).send(REPLY_OUTDATED);
      }

      // Undo send (MAIL_V3, mail/send-queue.ts): a send_email is held for the
      // user's delay — written due at the end of the hold, run then, and
      // cancellable until then. null (MAIL_V3 closed: always) = run now, as before.
      // The receipt above is still minted now and verified at execution.
      const holdUntil = await chatSendHoldUntil(userId, action.toolName);

      // Transactional outbox: claim the PendingAction AND write the execution
      // intent in ONE transaction, so "user approved" and "this must run"
      // commit atomically. A crash after this point can't drop the action —
      // the worker picks the QUEUED row up. The CAS (PENDING→EXECUTED) still
      // prevents concurrent double-approve.
      const claim = async (tx: Prisma.TransactionClient) => {
        const won = await (
          tx.pendingAction as unknown as {
            updateMany: (a: unknown) => Promise<{ count: number }>;
          }
        ).updateMany({
          // userId as well as the id: the ownership read above is what keeps
          // another user's row out; the write never relies on it alone.
          where: { id: actionId, userId, status: "PENDING" },
          data: { status: "EXECUTED", updatedAt: new Date() },
        });
        if (won.count === 0) return false;
        // The draft as claimed: an edit (PATCH, PENDING only) that landed after
        // the read above is what the user approved, so it is what runs and what
        // the receipt pins. After the claim no edit can land any more.
        const claimedRow = (await (
          tx.pendingAction as unknown as {
            findUnique: (a: unknown) => Promise<{ toolArgs: unknown } | null>;
          }
        ).findUnique({ where: { id: actionId } })) as { toolArgs: unknown } | null;
        if (claimedRow) toolArgs = parseArgs(claimedRow.toolArgs);
        // An edit landed in between: throwing undoes the claim.
        if (isAnotherDraft(toolArgs)) throw new DraftChangedError();
        // Floor: mint the receipt from the bytes the user just approved — the
        // final content, edits included. It is persisted on both the
        // PendingAction and the outbox row so a replay (worker retry) verifies
        // the same payloadHash — the floor survives deferral. NULL for
        // non-floor actions.
        const receipt = mintReceiptForToolArgs({
          toolName: action.toolName,
          toolArgs,
          approvedBy: userId,
          inputHash: "",
        });
        await enqueueAction(tx as unknown as Parameters<typeof enqueueAction>[0], {
          pendingActionId: actionId,
          userId,
          conversationId: action.conversationId,
          toolName: action.toolName,
          toolArgs,
          actionReceipt: receipt,
          ...(holdUntil ? { nextAttemptAt: holdUntil } : {}),
        });
        if (receipt) {
          await (
            tx.pendingAction as unknown as { update: (a: unknown) => Promise<unknown> }
          ).update({
            where: { id: actionId, userId },
            data: { actionReceipt: receipt as unknown as object },
          });
        }
        return true;
      };
      let claimed: boolean;
      try {
        // Interactive form required (the claim's count gates the enqueue); pool-sized options per #845.
        claimed = await prisma.$transaction(claim, INTERACTIVE_TX_OPTIONS);
      } catch (err) {
        if (err instanceof DraftChangedError) return reply.code(409).send(DRAFT_CHANGED);
        throw err;
      }
      if (!claimed) {
        return reply
          .code(409)
          .send(
            approveError("Action already processed by another request", "ACTION_ALREADY_DECIDED"),
          );
      }

      // Decision side-effect: surface the item as EXECUTED (claimed) in the
      // queue immediately. The APPROVED feedback signal is recorded at
      // execution completion (onOutboxCompleted), not here, so it stays
      // mutually exclusive with the FAILED signal on a dead-letter.
      await upsertAttentionForPendingAction({ ...action, status: "EXECUTED" });

      const { autoAllow } = (request.body as { autoAllow?: boolean }) || {};
      // Only a tool the user may pre-approve at all (never a send or a calendar
      // change); anything else stays approved one action at a time.
      if (autoAllow && action.toolName && PRE_APPROVABLE_TOOLS.has(action.toolName)) {
        const config = await prisma.automationConfig.findUnique({ where: { userId } });
        const existing: string[] =
          (config as unknown as { alwaysAllowedTools?: string[] })?.alwaysAllowedTools || [];
        if (!existing.includes(action.toolName)) {
          await prisma.automationConfig.upsert({
            where: { userId },
            update: { alwaysAllowedTools: [...existing, action.toolName] },
            create: { userId, alwaysAllowedTools: [action.toolName] },
          });
        }
      }

      // Inline fast-path: attempt execution synchronously so the common case
      // (tool works first try) returns the result immediately, preserving the
      // existing UX. claimAndRunOutboxRow does its own CAS claim, so it can't
      // race the background worker. On transient failure the row stays QUEUED
      // and the worker retries with backoff (the durable path); the completion
      // message + push then arrive over the websocket the client already
      // listens on. Permanent failures dead-letter and surface as before.
      const outboxRow = (await db.actionOutbox.findUnique({
        where: { pendingActionId: actionId },
      })) as OutboxRow | null;
      if (!outboxRow) {
        // Should never happen — just enqueued in the committed txn.
        return { success: true, queued: true, autoAllowed: !!autoAllow };
      }
      if (holdUntil) {
        // Held: no inline attempt. It runs when the hold ends (the outbox
        // worker is the backstop); the completion arrives over the websocket.
        scheduleHeldChatSend(outboxRow.id, holdUntil);
        return {
          success: true,
          queued: true,
          held: {
            held: true,
            outboxId: outboxRow.id,
            sendAt: holdUntil.toISOString(),
            delaySeconds: Math.round((holdUntil.getTime() - Date.now()) / 1000),
          },
          autoAllowed: !!autoAllow,
        };
      }
      const runStartedAt = new Date();
      const outcome = await claimAndRunOutboxRow({
        ...outboxRow,
        conversationId: action.conversationId,
      });

      if (outcome.kind === "completed") {
        // An approved reply is the user answering that mail. "completed" can
        // still carry a provider refusal, so noteReplyIfSent only stamps when
        // the send set repliedAt during this run. A send left queued for the
        // worker is not stamped.
        if (action.toolName === "send_email") {
          // A legacy string row can parse to null; never throw after the send.
          const inReplyTo = (toolArgs as { in_reply_to_email_id?: unknown } | null)
            ?.in_reply_to_email_id;
          if (typeof inReplyTo === "string") noteReplyIfSent(userId, inReplyTo, runStartedAt);
        }
        return { success: true, result: outcome.result, autoAllowed: !!autoAllow };
      }
      if (outcome.kind === "dead") {
        // 502 for a send whose answer was lost: it may be out. 500: it failed.
        return reply
          .code(outcome.code ? 502 : 500)
          .send(approveError(outcome.error, outcome.code ?? "ACTION_FAILED"));
      }
      // retry | lost — execution is durably queued; the worker will finish it.
      return { success: true, queued: true, autoAllowed: !!autoAllow };
    },
  );

  // PATCH /api/chat/pending-actions/:actionId — edit a prepared send before
  // approving it (CHAT_DRAFT_EDIT_ENABLED). Only a PENDING send_email; the
  // edited draft is re-validated exactly like the model's proposal, and the
  // approve route mints the ActionReceipt from the final content. Every edit
  // leaves an EDITED feedback row (fields changed + content digests, never the
  // content) as its audit entry.
  app.patch(
    "/pending-actions/:actionId",
    { schema: { params: actionIdParamSchema, body: draftEditBodySchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      const anyDraft = chatDraftEditOpenTo(userId);
      if (!anyDraft && !supportReplyOpenTo(userId)) {
        return reply.code(404).send({ error: "Not found" });
      }
      const { actionId } = request.params as { actionId: string };
      const edit = request.body as { to?: string; subject?: string; body?: string };

      const action = await db.pendingAction.findFirst({
        where: { id: actionId, userId },
      });
      if (!action) return reply.code(404).send({ error: "Action not found" });
      if (action.status !== "PENDING") {
        return reply.code(409).send({ error: `Action already ${action.status.toLowerCase()}` });
      }
      if (action.toolName !== "send_email") {
        return reply.code(400).send({ error: "Only a prepared email can be edited" });
      }

      const current = (
        typeof action.toolArgs === "string" ? JSON.parse(action.toolArgs) : (action.toolArgs ?? {})
      ) as Record<string, unknown>;
      // A support reply can always be edited by its owner, and goes to the desk's address only.
      const supportReply = await markOf(userId, actionId, current);
      if (!anyDraft && !supportReply) return reply.code(404).send({ error: "Not found" });
      if (supportReply && edit.to !== undefined && edit.to.trim() !== supportReply.to) {
        return reply.code(400).send({ error: "This reply goes to the sender of the mail only" });
      }
      const before = {
        to: typeof current.to === "string" ? current.to : "",
        subject: typeof current.subject === "string" ? current.subject : "",
        body: typeof current.body === "string" ? current.body : "",
      };
      // Same rules as the model's proposal: bare addresses, one-line subject,
      // a body, and an in-reply-to that is still the user's own mail.
      const validation = await validateSendProposal(
        userId,
        {
          ...current,
          ...(edit.to !== undefined ? { to: edit.to } : {}),
          ...(edit.subject !== undefined ? { subject: edit.subject } : {}),
          ...(edit.body !== undefined ? { body: edit.body } : {}),
        },
        keptAccount(current),
      );
      if (!validation.ok) return reply.code(400).send({ error: validation.error });
      const { description } = validation.proposal;
      const toolArgs = {
        ...validation.proposal.toolArgs,
        // The edit changes the words, not what the reply is or which mail it answers.
        ...(supportReply ? { support_reply: true } : {}),
      };
      const changed = (["to", "subject", "body"] as const).filter(
        (field) => toolArgs[field] !== before[field],
      );

      if (changed.length > 0) {
        // Compare-and-swap on PENDING: an approve or reject that claimed the
        // row first wins, and this edit changes nothing.
        const written = await db.pendingAction.updateMany({
          where: { id: actionId, userId, status: "PENDING" },
          data: {
            toolArgs: toolArgs as unknown as Prisma.InputJsonValue,
            ...(supportReply ? {} : { reasoning: description }),
          },
        });
        if (written.count === 0) {
          return reply.code(409).send({ error: "Action already processed by another request" });
        }
        await recordFeedback({
          userId,
          source: "PENDING_ACTION",
          sourceId: actionId,
          signal: "EDITED",
          toolName: action.toolName,
          recipient: recipientFromToolArgs(toolArgs),
          threadId: action.conversationId,
          evidence: JSON.stringify({
            edited: changed,
            before: draftDigest(before),
            after: draftDigest(toolArgs),
          }),
        });
      }

      return {
        id: actionId,
        toolArgs,
        reasoning: changed.length > 0 && !supportReply ? description : action.reasoning,
      };
    },
  );

  // POST /api/chat/pending-actions/:actionId/reject — Reject a pending action
  app.post(
    "/pending-actions/:actionId/reject",
    { schema: { params: actionIdParamSchema, body: rejectActionBodySchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { actionId } = request.params as { actionId: string };
      const { reason } = (request.body as { reason?: string }) || {};
      if (reason !== undefined && !hasMeaningfulText(reason)) {
        return reply.code(400).send({ error: "Rejection reason cannot be empty" });
      }

      const action = await db.pendingAction.findUnique({
        where: { id: actionId },
      });

      if (!action || action.userId !== userId) {
        return reply.code(404).send({ error: "Action not found" });
      }
      if (action.status !== "PENDING") {
        return reply.code(400).send({ error: `Action already ${action.status.toLowerCase()}` });
      }

      // Atomic status claim — prevents race condition with concurrent approve/reject
      const trimmedReason = reason?.trim() || null;
      const claimed = await db.pendingAction.updateMany({
        // Scoped to the caller as well as the id (defense in depth, as approve).
        where: { id: actionId, userId, status: "PENDING" },
        data: {
          status: "REJECTED",
          result: trimmedReason ? `Rejected: ${trimmedReason}` : "User rejected without reason",
          // Reject-with-feedback: persist the "why" so rejection-hint.ts can
          // feed it back into agent prompts instead of throwing it away.
          rejectionReason: trimmedReason,
        },
      });
      if (claimed.count === 0) {
        return reply.code(409).send({ error: "Action already processed by another request" });
      }
      await upsertAttentionForPendingAction({ ...action, status: "REJECTED" });

      // Add a follow-up message (include reason if provided)
      const rejectMsg = trimmedReason
        ? `Understood. I rejected this suggestion: "${trimmedReason}".`
        : "Understood. I rejected this suggestion.";

      await db.message.create({
        data: {
          conversationId: action.conversationId,
          role: "ASSISTANT",
          content: rejectMsg,
          metadata: { source: "agent", actionRejected: true },
        },
      });

      // Learn from rejection for pattern detection
      import("../learning/pattern-learner.js")
        .then(({ learnFromRejection }) =>
          learnFromRejection(userId, action.toolName, action.reasoning || "", trimmedReason || ""),
        )
        .catch((err) =>
          logDbFailure("[PENDING-ACTION] learnFromRejection failed", err, {
            ids: { userId, actionId },
          }),
        );

      await recordFeedback({
        userId,
        source: "PENDING_ACTION",
        sourceId: actionId,
        signal: "REJECTED",
        toolName: action.toolName,
        recipient: recipientFromToolArgs(action.toolArgs),
        threadId: action.conversationId,
        evidence: trimmedReason,
      });

      // Never suggest this tool type again if requested
      const { neverSuggest } = (request.body as { neverSuggest?: boolean }) || {};
      if (neverSuggest && action.toolName) {
        import("../learning/memory.js")
          .then(({ remember }) =>
            remember(
              userId,
              "FEEDBACK",
              `never_suggest_${action.toolName}`,
              `User explicitly asked Klorn to never propose ${action.toolName} actions.`,
              "user",
            ),
          )
          .catch((err) =>
            logDbFailure("[PENDING-ACTION] never-suggest remember failed", err, {
              ids: { userId, actionId },
            }),
          );
      }

      return { success: true, neverSuggested: !!neverSuggest };
    },
  );

  // POST /api/chat/pending-actions/:actionId/edited-sent — the user took the
  // proposed draft into their own composer, changed it and sent it themselves
  // (the mobile app's "수정" on Approvals; that send went through the manual
  // send routes, with their own confirm and receipt). Nothing runs here: the
  // proposal is closed so it can never also be approved, and the ledger records
  // EDITED — not REJECTED — so the draft's direction counts as right. No
  // rejectionReason is stored, so rejection-hint.ts never feeds it back as a
  // "no", and learnFromRejection is not called.
  app.post(
    "/pending-actions/:actionId/edited-sent",
    { schema: { params: actionIdParamSchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { actionId } = request.params as { actionId: string };

      const action = await db.pendingAction.findUnique({ where: { id: actionId } });
      if (!action || action.userId !== userId) {
        return reply.code(404).send({ error: "Action not found" });
      }
      if (action.status !== "PENDING") {
        return reply.code(400).send({ error: `Action already ${action.status.toLowerCase()}` });
      }

      // Same atomic claim as approve / reject: whichever lands first wins.
      const claimed = await db.pendingAction.updateMany({
        where: { id: actionId, userId, status: "PENDING" },
        data: {
          status: "REJECTED",
          result: EDITED_SENT_RESULT,
          rejectionReason: null,
        },
      });
      if (claimed.count === 0) {
        return reply.code(409).send({ error: "Action already processed by another request" });
      }
      await upsertAttentionForPendingAction({ ...action, status: "REJECTED" });

      await db.message.create({
        data: {
          conversationId: action.conversationId,
          role: "ASSISTANT",
          content: "You edited this draft and sent it yourself.",
          metadata: { source: "agent", actionEditedSent: true },
        },
      });

      await recordFeedback({
        userId,
        source: "PENDING_ACTION",
        sourceId: actionId,
        signal: "EDITED",
        toolName: action.toolName,
        recipient: recipientFromToolArgs(action.toolArgs),
        threadId: action.conversationId,
        evidence: null,
      });

      return { success: true };
    },
  );

  // POST /api/chat/pending-actions/:actionId/snooze — defer an action until a later time
  app.post(
    "/pending-actions/:actionId/snooze",
    { schema: { params: actionIdParamSchema } },
    async (request, reply) => {
      const userId = getUserId(request);
      const { actionId } = request.params as { actionId: string };
      const { snoozeUntil } = (request.body as { snoozeUntil?: string }) ?? {};

      if (!snoozeUntil) return reply.code(400).send({ error: "snoozeUntil is required" });
      const snoozeDate = new Date(snoozeUntil);
      if (!Number.isFinite(snoozeDate.getTime()) || snoozeDate <= new Date()) {
        return reply.code(400).send({ error: "snoozeUntil must be a future ISO datetime" });
      }

      const action = await prisma.pendingAction.findFirst({
        where: { id: actionId, userId, status: "PENDING" },
        select: { id: true, toolName: true, conversationId: true, toolArgs: true },
      });
      if (!action)
        return reply.code(404).send({ error: "Pending action not found or not actionable" });

      // Snooze the corresponding AttentionItem (the queue entry for this PA).
      // Scoped to the caller as well: the findFirst above already proved the
      // action is theirs, but this write should not depend on that check.
      await (
        prisma.attentionItem as unknown as {
          updateMany: (args: unknown) => Promise<unknown>;
        }
      ).updateMany({
        where: { userId, source: "PENDING_ACTION", sourceId: actionId },
        data: { status: "SNOOZED", snoozedUntil: snoozeDate, lastAmplifiedAt: null },
      });

      // Record the snooze signal for policy learning
      import("../learning/feedback.js")
        .then(({ recordFeedback }) =>
          recordFeedback({
            userId,
            source: "PENDING_ACTION",
            sourceId: actionId,
            signal: "SNOOZED",
            toolName: action.toolName,
            recipient: null,
            threadId: action.conversationId,
            evidence: `Snoozed until ${snoozeDate.toISOString()}`,
          }),
        )
        // recordFeedback trains the suppression policy — a silent failure here
        // quietly corrupts the calibration signal, so log a trace.
        .catch((err) =>
          logDbFailure("[PENDING-ACTION] snooze recordFeedback failed", err, {
            ids: { userId, actionId },
          }),
        );

      return { success: true, snoozedUntil: snoozeDate.toISOString() };
    },
  );
}
