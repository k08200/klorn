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
  moveRecorded,
  senderBlockExemption,
  settleBlockBatch,
} from "./sender-block-enforce.js";

const RETRY_WINDOW_MS = 24 * 60 * 60_000;
const RETRY_AFTER_MS = 15 * 60_000;
/** An arrival move still PENDING this long lost its run (a restart). */
const STALE_PENDING_MS = 5 * 60_000;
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
          failureCode: { notIn: FINAL_CODES },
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

/** Take the item for this run: false when another run took it first. */
async function claim(item: RetryItem): Promise<boolean> {
  const taken = await prisma.mailActionItem.updateMany({
    where: { id: item.id, userId: item.userId, status: item.status, updatedAt: item.updatedAt },
    data: { status: "PENDING" },
  });
  return taken.count === 1;
}

/** Close the item without a move: the mail left, the block went, or it is exempt now. */
async function close(item: RetryItem, code: string): Promise<void> {
  await prisma.mailActionItem.updateMany({
    where: { id: item.id, userId: item.userId },
    data: { status: "FAILED", failureCode: code },
  });
  await settleBlockBatch(item.userId, item.batchId);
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

async function retryOne(item: RetryItem, now: Date): Promise<boolean> {
  if (!(await claim(item))) return false;
  const reason = await stopReason(item);
  if (reason || !item.batch.senderBlockId) {
    await close(item, reason ?? "NOT_BLOCKED");
    return false;
  }
  const target = {
    emailId: item.emailId,
    providerMessageId: item.providerMessageId,
    linkedInboxAccountId: item.linkedInboxAccountId,
    provider: item.provider as InboxProviderName,
    priorTier: item.priorTier,
  };
  return moveRecorded(
    item.userId,
    item.batch.senderBlockId,
    item.batchId,
    item.batch.action as MailAction,
    target,
    now,
  );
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
