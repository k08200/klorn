/**
 * What this feature writes. Two tables that exist, no new one:
 *
 *  - one Notification per mail, unique on `support-reply:<gmailId>`. It is written hidden before
 *    any model is asked, which makes every mail taken at most once, and becomes the owner's
 *    notice when it is known what came of it. A mail whose work was cut off (a restart) still
 *    gets its notice, from staleClaims.
 *  - a reply that lies ready is a PENDING `send_email` PendingAction like any other, so that
 *    Approvals, the outbox, the ActionReceipt and the undo time all apply. Its message carries
 *    what only the server may say about it (`metadata.supportReply`): which mail it answers, the
 *    one address it may go to and what to look at. `support_reply: true` among its arguments only
 *    tells the send path to look there, so that other sends cost no query.
 */

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import {
  HIDDEN_CLAIM_TYPE,
  SUPPORT_REPLY_PREFIX,
  supportReplyKey,
} from "../agentcore/auto-reply-ledger-keys.js";
import { SUPERSEDED_RESULT } from "../agentcore/superseded-proposal.js";
import { prisma } from "../db.js";
import {
  bulkResolveAttentionForPendingActions,
  upsertAttentionForPendingAction,
} from "../judge/attention-mirror.js";
import { sendPushNotification } from "../notify/push.js";
import { logDbFailure } from "../report-db-failure.js";
import { pushNotification } from "../websocket.js";
import type { DeskEmail } from "./conversation.js";

/** Notification.type: the web bell shows these with their whole text. */
export const SUPPORT_REPLY_NOTICE = "support_reply";
export const APPROVALS_LINK = "/assistant/approvals";
const IN_WORK = "in work";
const SETTLED = "settled";
/** Three readings and their waits end well within this. */
const STALE_CLAIM_MS = 15 * 60_000;
const STALE_BATCH = 20;

const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === "P2002";

/** Take a mail; null when it was taken before. */
export async function claimMail(
  userId: string,
  email: Pick<DeskEmail, "id" | "gmailId">,
): Promise<string | null> {
  try {
    const row = await prisma.notification.create({
      data: {
        userId,
        type: HIDDEN_CLAIM_TYPE,
        isRead: true,
        dedupeKey: supportReplyKey(email.gmailId),
        sourceEmailId: email.id,
        title: "Support reply",
        message: IN_WORK,
      },
      select: { id: true },
    });
    return row.id;
  } catch (err) {
    if (isUniqueViolation(err)) return null;
    throw err;
  }
}

/** Nothing to tell: the conversation went on while the mail was read. */
export async function settleSilently(userId: string, claimId: string): Promise<void> {
  await prisma.notification.updateMany({
    where: { id: claimId, userId, message: IN_WORK },
    data: { message: SETTLED },
  });
}

/** False once somebody else ended it: the owner was told that this mail is theirs. */
export async function stillInWork(userId: string, claimId: string): Promise<boolean> {
  const row = await prisma.notification.findFirst({
    where: { id: claimId, userId, message: IN_WORK },
    select: { id: true },
  });
  return row !== null;
}

export async function claimsSince(userId: string, since: Date): Promise<number> {
  return prisma.notification.count({
    where: {
      userId,
      dedupeKey: { startsWith: SUPPORT_REPLY_PREFIX },
      createdAt: { gte: since },
    },
  });
}

/** Mails taken by a run that never ended. */
export async function staleClaims(
  userId: string,
  now: Date,
): Promise<{ id: string; sourceEmailId: string | null }[]> {
  return prisma.notification.findMany({
    where: {
      userId,
      dedupeKey: { startsWith: SUPPORT_REPLY_PREFIX },
      type: HIDDEN_CLAIM_TYPE,
      message: IN_WORK,
      createdAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) },
    },
    select: { id: true, sourceEmailId: true },
    take: STALE_BATCH,
  });
}

export interface Notice {
  title: string;
  message: string;
  /** What a phone shows: never words of the mail or of the reply. */
  push: string;
  link: string;
  /** Set where the owner answers by themselves: the bell then offers Reply. */
  sourceEmailId: string | null;
}

/** The hidden claim becomes the owner's notice, once: bell, open clients, and the phone. */
export async function giveNotice(userId: string, claimId: string, notice: Notice): Promise<void> {
  const now = new Date();
  const { title, message, link, sourceEmailId } = notice;
  const { count } = await prisma.notification.updateMany({
    where: { id: claimId, userId, message: IN_WORK },
    data: {
      type: SUPPORT_REPLY_NOTICE,
      isRead: false,
      // "Clear all" may have hidden the claim meanwhile; the notice is new.
      clearedAt: null,
      createdAt: now,
      title,
      message,
      link,
      sourceEmailId,
    },
  });
  if (count === 0) return;
  pushNotification(userId, {
    id: claimId,
    type: SUPPORT_REPLY_NOTICE,
    title,
    message,
    link,
    createdAt: now.toISOString(),
  });
  if (!(await wantsPush(userId))) return;
  // "system", not "agent_proposal": that category rings once in six hours, and these are told at
  // once. The owner's switch for proposals is honoured above, quiet hours and limits by push.ts.
  sendPushNotification(
    userId,
    { title, body: notice.push, url: link, bellNotificationId: claimId },
    "system",
    { bucket: "ambient" },
  ).catch((err) => logDbFailure("[SUPPORT-REPLY] push failed", err, { ids: { userId } }));
}

async function wantsPush(userId: string): Promise<boolean> {
  const config = await prisma.automationConfig.findUnique({
    where: { userId },
    select: { notifyAgentProposal: true },
  });
  return config?.notifyAgentProposal ?? true;
}

/** What the server knows of a reply that lies ready. */
export interface ReadyMark {
  emailId: string;
  to: string;
  /** What the owner should look at before sending, in their language. */
  points: string[];
  /** The kind of reply, the text as it lay ready and its language: what the owner makes of it
   * is learned from (person.ts). */
  reply?: string;
  text?: string;
  lang?: string;
  /** The hash of the text that ends the matter (thanks); an edited one no longer matches it. */
  closes?: string;
}

export function readyMark(metadata: unknown): ReadyMark | null {
  const mark = (metadata as { supportReply?: unknown } | null)?.supportReply;
  if (!mark || typeof mark !== "object") return null;
  const { emailId, to, points, closes, reply, text, lang } = mark as Record<string, unknown>;
  if (typeof emailId !== "string" || !emailId || typeof to !== "string" || !to) return null;
  return {
    emailId,
    to,
    points: Array.isArray(points) ? points.filter((p): p is string => typeof p === "string") : [],
    ...(typeof closes === "string" ? { closes } : {}),
    ...(typeof reply === "string" ? { reply } : {}),
    ...(typeof text === "string" ? { text } : {}),
    ...(typeof lang === "string" ? { lang } : {}),
  };
}

/** Today's conversation for what Klorn proposes, as the agent keeps it. */
async function proposalConversation(userId: string): Promise<string> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const found = await prisma.conversation.findFirst({
    where: { userId, source: "agent", createdAt: { gte: start } },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (found) return found.id;
  const day = new Date().toLocaleDateString("en-US", { month: "long", day: "numeric" });
  const made = await prisma.conversation.create({
    data: { userId, title: `Klorn proposal - ${day}`, source: "agent" },
    select: { id: true },
  });
  return made.id;
}

export async function layReady(
  userId: string,
  reply: { mark: ReadyMark; subject: string; body: string; notice: string },
): Promise<string> {
  const conversationId = await proposalConversation(userId);
  const messageId = randomUUID();
  const { mark } = reply;
  const [, action] = await prisma.$transaction([
    prisma.message.create({
      data: {
        id: messageId,
        conversationId,
        role: "ASSISTANT",
        content: reply.notice,
        metadata: {
          source: "agent",
          hasAction: true,
          supportReply: mark as unknown as Prisma.InputJsonObject,
        },
      },
    }),
    prisma.pendingAction.create({
      data: {
        conversationId,
        messageId,
        userId,
        toolName: "send_email",
        toolArgs: {
          to: mark.to,
          subject: reply.subject,
          body: reply.body,
          in_reply_to_email_id: mark.emailId,
          support_reply: true,
        },
        reasoning: reply.notice,
      },
    }),
  ]);
  await upsertAttentionForPendingAction(action);
  return action.id;
}

const isMarked = (toolArgs: unknown): boolean =>
  (toolArgs as { support_reply?: unknown } | null)?.support_reply === true;

/** Replies that lie ready and whose conversation went on, as far as the local copy shows. */
export async function closeOutdated(userId: string): Promise<number> {
  const waiting = await prisma.pendingAction.findMany({
    where: {
      userId,
      status: "PENDING",
      toolName: "send_email",
      toolArgs: { path: ["support_reply"], equals: true },
    },
    select: { id: true, toolArgs: true },
  });
  const answered = waiting.flatMap(({ id, toolArgs }) => {
    const emailId = (toolArgs as { in_reply_to_email_id?: unknown }).in_reply_to_email_id;
    return isMarked(toolArgs) && typeof emailId === "string" ? [{ id, emailId }] : [];
  });
  if (answered.length === 0) return 0;
  const emails = await prisma.emailMessage.findMany({
    where: { userId, id: { in: answered.map((a) => a.emailId) } },
    select: {
      id: true,
      threadId: true,
      linkedInboxAccountId: true,
      receivedAt: true,
      repliedAt: true,
    },
  });
  const threadIds = emails.flatMap((e) => (e.threadId ? [e.threadId] : []));
  const [newer, sent] = await Promise.all([
    prisma.emailMessage.findMany({
      where: { userId, threadId: { in: threadIds } },
      select: { threadId: true, linkedInboxAccountId: true, receivedAt: true },
    }),
    prisma.sentMessage.findMany({
      where: { userId, threadId: { in: threadIds } },
      select: { threadId: true, inbox: true, sentAt: true },
    }),
  ]);
  const byId = new Map(emails.map((e) => [e.id, e]));
  const outdated = answered.filter(({ emailId }) => {
    const email = byId.get(emailId);
    if (!email || email.repliedAt) return true;
    // A Gmail thread id means something only inside its own mailbox.
    const inbox = email.linkedInboxAccountId;
    return (
      newer.some(
        (n) =>
          n.threadId === email.threadId &&
          n.linkedInboxAccountId === inbox &&
          n.receivedAt > email.receivedAt,
      ) ||
      sent.some(
        (s) =>
          s.threadId === email.threadId &&
          s.inbox === (inbox ?? "primary") &&
          s.sentAt > email.receivedAt,
      )
    );
  });
  for (const { id } of outdated) await closeReady(userId, id);
  return outdated.length;
}

/** Out of date: it can no longer be sent. Nobody turned it down, so nothing learns from it. */
export async function closeReady(userId: string, pendingActionId: string): Promise<void> {
  const { count } = await prisma.pendingAction.updateMany({
    where: { id: pendingActionId, userId, status: "PENDING" },
    data: { status: "REJECTED", result: SUPERSEDED_RESULT },
  });
  if (count > 0) await bulkResolveAttentionForPendingActions([pendingActionId], "REJECTED");
}
