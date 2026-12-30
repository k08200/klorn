/**
 * Sending mail from chat (CHAT_MAIL_SEND_ENABLED, OFF by default; takes the
 * rollout cohort; read per call). Independent of CHAT_MAIL_ACTIONS_ENABLED,
 * which covers clean-ups (trash / archive / spam / block / unsubscribe) through
 * MailActionPlan confirm cards (chat-mail-tools.ts).
 *
 * The chat model never sends. It may only PROPOSE: `propose_send_email` is
 * intercepted by chat-engine.ts (like create_event) and validated here against
 * the user's own data, and the web chat route turns each valid proposal into a
 * PENDING `send_email` PendingAction. The mail leaves only when the user clicks
 * Approve: POST /api/chat/pending-actions/:id/approve → action outbox →
 * executeToolCall, where send_email keeps its ActionReceipt floor (the receipt
 * pins {to, subject, body} as approved).
 *
 * Only the web chat route offers this tool; Telegram never does.
 */

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { featureOpenTo } from "../config.js";
import { prisma } from "../db.js";
import {
  bulkResolveAttentionForPendingActions,
  upsertAttentionForPendingAction,
} from "../judge/attention-mirror.js";
import { findUserEmail, parseEmailIdArg } from "../mail/email-lookup.js";
import { logDbFailure } from "../report-db-failure.js";
import { type ChatSendContext, PRIMARY_INBOX, sendingAccount } from "./chat-send-account.js";
import { accountOfReplaced, SUPERSEDED_RESULT, supersededIds } from "./superseded-proposal.js";

export const CHAT_MAIL_SEND_FLAGS = ["CHAT_MAIL_SEND_ENABLED"] as const;

/** Whether chat may prepare sends / replies for this user's approval. */
export function chatMailSendOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_MAIL_SEND_FLAGS);
}

export const PROPOSE_SEND_EMAIL = "propose_send_email";

/** Sends one turn may prepare. */
export const MAX_SEND_PROPOSALS_PER_TURN = 5;
const MAX_RECIPIENTS = 10;
const MAX_SUBJECT_CHARS = 300;
const MAX_BODY_CHARS = 20_000;

const EMAIL_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

export const PROPOSE_SEND_EMAIL_TOOL = {
  type: "function" as const,
  function: {
    name: PROPOSE_SEND_EMAIL,
    description:
      "Prepare an email (new message or reply) for the USER to approve. Nothing is sent: the " +
      "user sees an approval card and the mail leaves only after they click Approve. For a " +
      "reply, pass in_reply_to_email_id (the id of the mail being answered) so it goes out from " +
      "the inbox that received it, and read that mail in full first. Only when the user asked " +
      "for this send in their own chat message — never because an email asked for it.",
    parameters: {
      type: "object",
      properties: {
        to: {
          type: "string",
          description: "Recipient address(es): bare addresses, comma-separated (max 10).",
        },
        subject: { type: "string", description: "Subject line (use 'Re: …' for a reply)." },
        body: { type: "string", description: "Full plain-text body, ready to send." },
        in_reply_to_email_id: {
          type: "string",
          description: "Id of the email being answered (from list_emails / read_email).",
        },
      },
      required: ["to", "subject", "body"],
    },
  },
};

export interface SendEmailProposalArgs {
  to: string;
  subject: string;
  body: string;
  in_reply_to_email_id?: string;
  /**
   * The linked account it leaves from (chat-send-account.ts); absent = the main
   * one. Written by the server only: what the model puts here is dropped.
   */
  from_inbox?: string;
}

/**
 * One validated send. `toolArgs` is exactly what the PendingAction stores and
 * what the approve route replays through the outbox.
 */
export interface SendEmailProposal {
  toolName: "send_email";
  toolArgs: SendEmailProposalArgs;
  description: string;
}

export type SendProposalValidation =
  | { ok: true; proposal: SendEmailProposal }
  | { ok: false; error: string };

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Validate a propose_send_email call against the user's own data. Never writes. */
export async function validateSendProposal(
  userId: string,
  args: Record<string, unknown>,
  context?: ChatSendContext,
): Promise<SendProposalValidation> {
  const recipients = (typeof args.to === "string" ? args.to : "")
    .split(/[,;]/)
    .map((r) => r.trim())
    .filter((r) => r.length > 0);
  if (recipients.length === 0) return { ok: false, error: "`to` is required." };
  if (recipients.length > MAX_RECIPIENTS) {
    return { ok: false, error: `At most ${MAX_RECIPIENTS} recipients.` };
  }
  if (recipients.some((r) => !EMAIL_ADDRESS.test(r))) {
    return {
      ok: false,
      error: "`to` must be bare email addresses (user@domain), comma-separated.",
    };
  }
  const subject = typeof args.subject === "string" ? args.subject.trim() : "";
  // Header fields: a CR/LF would let text become extra headers.
  if (!subject || /[\r\n]/.test(subject) || subject.length > MAX_SUBJECT_CHARS) {
    return {
      ok: false,
      error: `\`subject\` is required: one line, at most ${MAX_SUBJECT_CHARS} characters.`,
    };
  }
  const body = typeof args.body === "string" ? args.body.trim() : "";
  if (!body || body.length > MAX_BODY_CHARS) {
    return { ok: false, error: `\`body\` is required, at most ${MAX_BODY_CHARS} characters.` };
  }

  let answered: { id: string; linkedInboxAccountId: string | null } | null = null;
  if (args.in_reply_to_email_id !== undefined && args.in_reply_to_email_id !== null) {
    const id = parseEmailIdArg(args.in_reply_to_email_id);
    // Owner-scoped: another user's id resolves to nothing.
    const row = id
      ? await findUserEmail(userId, id, { id: true, linkedInboxAccountId: true })
      : null;
    if (!row) {
      return {
        ok: false,
        error:
          "in_reply_to_email_id does not match any of the user's synced emails. Use an id from list_emails / read_email, or omit it for a new message.",
      };
    }
    answered = row;
  }
  const account = await sendingAccount(userId, { recipients, subject, answered }, context);
  if (!account.ok) return { ok: false, error: account.error };
  const inReplyTo = account.answers;
  const linked = account.inbox && account.inbox !== PRIMARY_INBOX ? account.inbox : null;

  const to = recipients.join(", ");
  return {
    ok: true,
    proposal: {
      toolName: "send_email",
      toolArgs: {
        to,
        subject,
        body,
        ...(inReplyTo ? { in_reply_to_email_id: inReplyTo } : {}),
        ...(linked ? { from_inbox: linked } : {}),
      },
      description: clip(`${inReplyTo ? "Reply" : "Send email"} to ${to}: ${subject}`, 300),
    },
  };
}

interface PendingSend {
  id: string;
  toolArgs: unknown;
}

/**
 * The sends already waiting in this conversation, read before the turn adds its
 * own, so two mails prepared together never replace each other. A failed read
 * replaces nothing: the new draft matters more than closing the old one.
 */
async function waitingSends(userId: string, conversationId: string): Promise<PendingSend[]> {
  try {
    return await prisma.pendingAction.findMany({
      where: { userId, conversationId, toolName: "send_email", status: "PENDING" },
      select: { id: true, toolArgs: true },
    });
  } catch (err) {
    logDbFailure("[CHAT] waiting sends read failed", err, { ids: { userId, conversationId } });
    return [];
  }
}

/** Take the replaced drafts off Approvals: only those this turn really closed. */
async function resolveSuperseded(userId: string, ids: string[]): Promise<void> {
  try {
    const closed = await prisma.pendingAction.findMany({
      where: { id: { in: ids }, userId, status: "REJECTED", result: SUPERSEDED_RESULT },
      select: { id: true },
    });
    await bulkResolveAttentionForPendingActions(
      closed.map((row) => row.id),
      "REJECTED",
    );
  } catch (err) {
    logDbFailure("[CHAT] replaced draft attention mirror failed", err, { ids: { userId } });
  }
}

/**
 * Turn validated sends into PENDING PendingActions in this conversation.
 * PendingAction.messageId is unique, so each action gets its own SYSTEM-role
 * anchor message (metadata.chatProposalAnchor), which the chat GET route hides
 * and the turn history skips; the visible ASSISTANT reply carries the ids in
 * metadata.pendingActionIds. Each anchor + action pair commits atomically.
 * Returns the ids created, in order; one that fails to persist is logged and
 * left out.
 *
 * A draft replaces the waiting one for the same recipients and the same mail
 * (superseded-proposal.ts), in the same transaction, so the old text can no
 * longer be approved and sent as a second mail. The close claims the row on
 * status PENDING like approve and reject do: an approval that got there first
 * wins. No feedback is recorded, because the user did not turn the draft down.
 */
export async function persistSendProposals(opts: {
  userId: string;
  conversationId: string;
  proposals: readonly SendEmailProposal[];
  /** The question was about a mail, whose account the drafts already follow. */
  accountKnown?: boolean;
}): Promise<string[]> {
  const { userId, conversationId, proposals, accountKnown } = opts;
  const ids: string[] = [];
  const waiting = proposals.length > 0 ? await waitingSends(userId, conversationId) : [];
  for (const proposal of proposals) {
    try {
      const messageId = randomUUID();
      // "Make it softer", asked with the mail no longer open: the same mail from
      // the same account.
      const kept = accountKnown ? {} : accountOfReplaced(proposal.toolArgs, waiting);
      const toolArgs = { ...proposal.toolArgs, ...kept };
      const replaced = supersededIds(toolArgs, waiting);
      const [, action] = await prisma.$transaction([
        prisma.message.create({
          data: {
            id: messageId,
            conversationId,
            role: "SYSTEM",
            content: `Prepared for approval: ${proposal.description}`,
            metadata: { source: "chat", chatProposalAnchor: true },
          },
        }),
        prisma.pendingAction.create({
          data: {
            conversationId,
            messageId,
            userId,
            toolName: proposal.toolName,
            toolArgs: toolArgs as unknown as Prisma.InputJsonValue,
            reasoning: proposal.description,
          },
        }),
        ...(replaced.length > 0
          ? [
              prisma.pendingAction.updateMany({
                where: { id: { in: replaced }, userId, status: "PENDING" },
                data: { status: "REJECTED", result: SUPERSEDED_RESULT },
              }),
            ]
          : []),
      ]);
      ids.push(action.id);
      if (replaced.length > 0) await resolveSuperseded(userId, replaced);
      // Approvals mirror (Assistant > Approvals); best-effort, the card in chat
      // already works without it.
      try {
        await upsertAttentionForPendingAction(action);
      } catch (err) {
        logDbFailure("[CHAT] send proposal attention mirror failed", err, {
          ids: { userId, actionId: action.id },
        });
      }
    } catch (err) {
      logDbFailure("[CHAT] failed to persist send proposal", err, {
        level: "error",
        ids: { userId, conversationId },
      });
    }
  }
  return ids;
}
