/**
 * At most one unattended reply per conversation (thread) per 24h (epic #1844,
 * founder decision 6; PR1b, the reply-loop guard).
 *
 * Two Klorn users who both approved each other, or a responder RFC 3834 does
 * not catch, could otherwise answer each other's replies without end, each
 * reply a new mail the other side sees. The per-mail ledger
 * (auto-reply-ledger-keys.ts) stops a second reply to the SAME mail; this stops
 * a second reply in the same conversation.
 *
 * The slot is one hidden claim row per (inbox, thread), unique on
 * (userId, dedupeKey), claimed at the floor right before the send
 * (auto-reply-send.ts), so both send paths and overlapping ticks share it:
 *   - no row: the create wins, a racer gets P2002;
 *   - a row older than the window: a conditional update moves it to now, and
 *     only the caller whose update matched holds the slot (Postgres re-checks
 *     the WHERE after a concurrent update commits);
 *   - a row inside the window: held.
 * The row is never cleared from the bell (it is never in it) and is only
 * deleted with the account, so the window cannot be reset by the user's
 * "Clear all". It is kept even when the send then fails: a reply that may have
 * left counts.
 *
 * A mail without a conversation id (IMAP, Outlook and Klorn mailbox rows today)
 * cannot be limited per thread, so it gets no unattended reply at all.
 */

import { prisma } from "../db.js";
import { HIDDEN_CLAIM_TYPE } from "./auto-reply-ledger-keys.js";

/** Must not start with REPLY_LEDGER_PREFIX ("auto-reply:"): the daily cap counts those. */
export const THREAD_SLOT_PREFIX = "auto-reply-thread:";
export const THREAD_SLOT_WINDOW_MS = 24 * 60 * 60 * 1000;
const PRIMARY_INBOX = "primary";

export interface ThreadRef {
  threadId: string | null;
  /** EmailMessage.linkedInboxAccountId (null = primary): thread ids are per account. */
  linkedInboxAccountId: string | null;
}

export type ThreadSlotClaim = "claimed" | "held" | "thread-unknown";

export function threadSlotKey(linkedInboxAccountId: string | null, threadId: string): string {
  return `${THREAD_SLOT_PREFIX}${linkedInboxAccountId ?? PRIMARY_INBOX}:${threadId}`;
}

function knownThreadId(ref: ThreadRef): string | null {
  const id = ref.threadId?.trim();
  return id ? id : null;
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === "P2002";
}

/** Read-only pre-check (before any LLM spend): does this thread already have its reply? */
export async function threadSlotHeld(
  userId: string,
  ref: ThreadRef,
  now: Date = new Date(),
): Promise<boolean | "thread-unknown"> {
  const threadId = knownThreadId(ref);
  if (!threadId) return "thread-unknown";
  const row = await prisma.notification.findFirst({
    where: {
      userId,
      dedupeKey: threadSlotKey(ref.linkedInboxAccountId, threadId),
      createdAt: { gte: new Date(now.getTime() - THREAD_SLOT_WINDOW_MS) },
    },
    select: { id: true },
  });
  return row !== null;
}

/** Take the thread's slot, atomically. Only "claimed" may send. */
export async function claimThreadSlot(
  userId: string,
  ref: ThreadRef,
  now: Date = new Date(),
): Promise<ThreadSlotClaim> {
  const threadId = knownThreadId(ref);
  if (!threadId) return "thread-unknown";
  const dedupeKey = threadSlotKey(ref.linkedInboxAccountId, threadId);
  try {
    await prisma.notification.create({
      data: {
        userId,
        type: HIDDEN_CLAIM_TYPE,
        isRead: true,
        dedupeKey,
        createdAt: now,
        title: "Auto-reply thread slot",
        message: "An unattended reply was sent or attempted in this conversation.",
      },
      select: { id: true },
    });
    return "claimed";
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
  }
  const { count } = await prisma.notification.updateMany({
    where: {
      userId,
      dedupeKey,
      createdAt: { lt: new Date(now.getTime() - THREAD_SLOT_WINDOW_MS) },
    },
    data: { createdAt: now },
  });
  return count === 1 ? "claimed" : "held";
}

/**
 * Take the slot of the thread `inReplyToEmailId` (the user's own source row, by
 * row id or provider id, as the executor resolves it) belongs to. A missing row
 * is thread-unknown: there is nothing to reply to.
 */
export async function claimThreadSlotForEmail(
  userId: string,
  inReplyToEmailId: string,
  now: Date = new Date(),
): Promise<ThreadSlotClaim> {
  const source = await prisma.emailMessage.findFirst({
    where: { userId, OR: [{ id: inReplyToEmailId }, { gmailId: inReplyToEmailId }] },
    select: { threadId: true, linkedInboxAccountId: true },
  });
  if (!source) return "thread-unknown";
  return claimThreadSlot(userId, source, now);
}
