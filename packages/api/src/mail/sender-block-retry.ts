/**
 * Retry of the moves a sender block could not make on arrival
 * (docs/design/mail-cleanup-actions.md, PR4): run from the scheduler tick,
 * across users, at most RETRY_PER_TICK items a tick.
 *
 *   - Takes a FAILED arrival item (a code a retry can change) last tried more
 *     than RETRY_AFTER_MS ago, or a PENDING one older than STALE_PENDING_MS (its
 *     run died), for RETRY_WINDOW_MS after the mail arrived; then gives up and
 *     the item stays FAILED.
 *   - Only items of an attached arrival batch (no undo started) of a user the
 *     feature is open to.
 *   - Claims the item (compare-and-set on status and updatedAt) before it runs,
 *     so two ticks never move the same mail.
 *   - Re-checks before it moves: the mail is still in Klorn, the block still
 *     exists, and the mail is not exempt (starred since, pinned since).
 */

import { cohortRestriction, SENDER_BLOCK_FLAGS, senderBlockLive } from "../config.js";
import { prisma } from "../db.js";
import { senderEmail } from "../notify/notification-format.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import type { MailAction } from "./mail-action-ledger.js";
import {
  BLOCK_BATCH_SOURCE,
  type CountedAs,
  countOutcome,
  moveRecorded,
  type RecordedItem,
} from "./sender-block-batch.js";
import { senderBlockExemption } from "./sender-block-enforce.js";

const RETRY_WINDOW_MS = 24 * 60 * 60_000;
const RETRY_AFTER_MS = 15 * 60_000;
/**
 * An arrival move still PENDING this long lost its run (a restart). Well above
 * any provider call's own time (Outlook backs off 2.5 s at most), so a slow
 * first run is never overlapped.
 */
const STALE_PENDING_MS = 15 * 60_000;
const RETRY_PER_TICK = 25;
/** Failure codes a retry cannot change. */
const FINAL_CODES = ["UNSUPPORTED", "EXEMPT", "GONE", "NOT_BLOCKED"];

interface RetryItem {
  id: string;
  batchId: string;
  userId: string;
  emailId: string;
  providerMessageId: string;
  linkedInboxAccountId: string | null;
  provider: string;
  priorTier: string | null;
  status: string;
  updatedAt: Date;
  batch: { senderBlockId: string | null; action: string };
}

async function dueItems(now: Date, userIds: string[] | null): Promise<RetryItem[]> {
  return prisma.mailActionItem.findMany({
    where: {
      ...(userIds ? { userId: { in: userIds } } : {}),
      createdAt: { gte: new Date(now.getTime() - RETRY_WINDOW_MS) },
      batch: { source: BLOCK_BATCH_SOURCE, dayKey: { not: null } },
      OR: [
        {
          status: "FAILED",
          // A FAILED item always carries a code; null is retried too, never stranded.
          OR: [{ failureCode: null }, { failureCode: { notIn: FINAL_CODES } }],
          updatedAt: { lt: new Date(now.getTime() - RETRY_AFTER_MS) },
        },
        { status: "PENDING", updatedAt: { lt: new Date(now.getTime() - STALE_PENDING_MS) } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: RETRY_PER_TICK,
    select: {
      id: true,
      batchId: true,
      userId: true,
      emailId: true,
      providerMessageId: true,
      linkedInboxAccountId: true,
      provider: true,
      priorTier: true,
      status: true,
      updatedAt: true,
      batch: { select: { senderBlockId: true, action: true } },
    },
  });
}

/**
 * Take the item for this run: false when another run took it first. Only its
 * updatedAt moves (the next due check is 15 minutes away); its status stays,
 * so a run that dies here leaves it counted as it was.
 */
async function claim(item: RetryItem, now: Date): Promise<boolean> {
  const taken = await prisma.mailActionItem.updateMany({
    where: { id: item.id, userId: item.userId, status: item.status, updatedAt: item.updatedAt },
    data: { updatedAt: now },
  });
  return taken.count === 1;
}

/** Close the item without a move: the mail left, the block went, or it is exempt now. */
async function close(item: RetryItem, recorded: RecordedItem, code: string): Promise<void> {
  await prisma.mailActionItem.updateMany({
    where: { id: item.id, userId: item.userId },
    data: { status: "FAILED", failureCode: code },
  });
  await countOutcome(recorded, false);
}

/** Why this item must not move now, or null. */
async function stopReason(item: RetryItem): Promise<string | null> {
  const blockId = item.batch.senderBlockId;
  const [row, block] = await Promise.all([
    prisma.emailMessage.findFirst({
      where: { id: item.emailId, userId: item.userId },
      select: { from: true, isStarred: true, labels: true },
    }),
    blockId
      ? prisma.senderBlock.findFirst({
          where: { id: blockId, userId: item.userId },
          select: { id: true },
        })
      : Promise.resolve(null),
  ]);
  if (!row) return "GONE";
  if (!block) return "NOT_BLOCKED";
  const address = senderEmail(row.from);
  const exempt = await senderBlockExemption(
    item.userId,
    { isStarred: row.isStarred === true, labels: row.labels ?? [] },
    address,
  );
  return exempt ? "EXEMPT" : null;
}

function recordedOf(item: RetryItem, blockId: string, now: Date): RecordedItem {
  // A PENDING item was never counted; a FAILED one counts as a failure.
  const countedAs: CountedAs = item.status === "PENDING" ? "NOTHING" : "FAILED";
  return {
    userId: item.userId,
    blockId,
    batchId: item.batchId,
    itemId: item.id,
    action: item.batch.action as MailAction,
    countedAs,
    now,
  };
}

async function retryOne(item: RetryItem, now: Date): Promise<boolean> {
  if (!(await claim(item, now))) return false;
  const recorded = recordedOf(item, item.batch.senderBlockId ?? "", now);
  const reason = item.batch.senderBlockId ? await stopReason(item) : "NOT_BLOCKED";
  if (reason) {
    await close(item, recorded, reason);
    return false;
  }
  return moveRecorded(recorded, {
    emailId: item.emailId,
    providerMessageId: item.providerMessageId,
    linkedInboxAccountId: item.linkedInboxAccountId,
    provider: item.provider as InboxProviderName,
    priorTier: item.priorTier,
  });
}

/** One tick of retries; how many mails moved. A no-op, with no query, while the feature is off. Never throws. */
export async function retryBlockedMoves(now = new Date()): Promise<number> {
  if (!senderBlockLive()) return 0;
  const restriction = cohortRestriction(SENDER_BLOCK_FLAGS);
  if (restriction.kind === "none") return 0;
  let moved = 0;
  try {
    const items = await dueItems(now, restriction.kind === "only" ? restriction.userIds : null);
    for (const item of items) {
      try {
        if (await retryOne(item, now)) moved += 1;
      } catch (err) {
        logDbFailure("[SENDER-BLOCK] retry of a move failed", err, {
          ids: { userId: item.userId, batchId: item.batchId, emailId: item.emailId },
        });
      }
    }
  } catch (err) {
    logDbFailure("[SENDER-BLOCK] retry sweep failed", err);
    captureDbFailure("[SENDER-BLOCK] retry sweep failed", err, {
      tags: { scope: "sender-block.retry" },
    });
  }
  return moved;
}
