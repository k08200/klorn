/**
 * Retry of the moves a sender block could not make on arrival
 * (docs/design/mail-cleanup-actions.md, PR4): run from the scheduler tick,
 * across users, at most RETRY_PER_TICK items a tick (RETRY_PER_USER_PER_TICK of
 * one user's, oldest first) and for at most RETRY_BUDGET_MS, for RETRY_WINDOW_MS
 * after the mail arrived.
 *
 *   - A FAILED arrival item (a code a retry can change) last tried more than
 *     RETRY_AFTER_MS ago, or a PENDING one older than STALE_MS (its run died
 *     before it reserved the item: never dispatched), is moved again. Only items
 *     of an attached arrival batch (no undo started) of a user the feature is
 *     open to.
 *   - An IN_FLIGHT item older than STALE_MS (its run died between reserve and
 *     commit: the move may have reached the provider) is never moved again. Its
 *     outcome is read back from the provider (mail-action-reconcile.ts): DONE
 *     when the mail is at the destination, else FAILED RECOVERY_UNCERTAIN, a
 *     final code. A detached batch's item is read back too, so a move that
 *     landed is still recorded and undoable.
 *   - Claims the item (compare-and-set on status and updatedAt) before it runs,
 *     so two ticks never take the same mail. The claim moves only updatedAt: a
 *     run that dies after it leaves the item as it was, due again later.
 *   - Re-checks before it moves: the mail is still in Klorn, the block still
 *     exists, and the mail is not exempt (starred since, pinned since).
 */

import type { Prisma } from "@prisma/client";
import { cohortRestriction, SENDER_BLOCK_FLAGS, senderBlockLive } from "../config.js";
import { prisma } from "../db.js";
import { endIfStopping, finishAlways } from "../handover/stop-signal.js";
import { senderEmail } from "../notify/notification-format.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import type { LedgerTarget, MailAction } from "./mail-action-ledger.js";
import {
  BLOCK_BATCH_SOURCE,
  type CountedAs,
  countOutcome,
  moveRecorded,
  type RecordedItem,
  recoverRecorded,
} from "./sender-block-batch.js";
import { senderBlockExemption } from "./sender-block-enforce.js";

const RETRY_WINDOW_MS = 24 * 60 * 60_000;
const RETRY_AFTER_MS = 15 * 60_000;
/**
 * An arrival move still PENDING or IN_FLIGHT this long lost its run (a
 * restart). Well above any provider call's own time (Outlook backs off 2.5 s at
 * most), and a live run renews an IN_FLIGHT item every minute, so a slow run is
 * never overlapped.
 */
const STALE_MS = 15 * 60_000;
const RETRY_PER_TICK = 25;
/** One user's backlog (a dead token, a chatty blocked sender) never takes a whole tick. */
const RETRY_PER_USER_PER_TICK = 5;
/** The sweep runs inside the scheduler lease: it starts no item after this long. */
const RETRY_BUDGET_MS = 20_000;
/**
 * Failure codes a retry cannot change. RECOVERY_UNCERTAIN: an interrupted move
 * the provider could not confirm, which is never sent again (as in the drain).
 */
const FINAL_CODES = ["UNSUPPORTED", "EXEMPT", "GONE", "NOT_BLOCKED", "RECOVERY_UNCERTAIN"];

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
  failureCode: string | null;
  createdAt: Date;
  updatedAt: Date;
  batch: { senderBlockId: string | null; action: string };
}

const RETRY_SELECT = {
  id: true,
  batchId: true,
  userId: true,
  emailId: true,
  providerMessageId: true,
  linkedInboxAccountId: true,
  provider: true,
  priorTier: true,
  status: true,
  failureCode: true,
  createdAt: true,
  updatedAt: true,
  batch: { select: { senderBlockId: true, action: true } },
} as const;

function dueWhere(now: Date, userIds: string[] | null): Prisma.MailActionItemWhereInput {
  const attached = { source: BLOCK_BATCH_SOURCE, dayKey: { not: null } };
  const stale = { lt: new Date(now.getTime() - STALE_MS) };
  return {
    ...(userIds ? { userId: { in: userIds } } : {}),
    createdAt: { gte: new Date(now.getTime() - RETRY_WINDOW_MS) },
    OR: [
      {
        status: "FAILED",
        batch: attached,
        // A FAILED item always carries a code; null is retried too, never stranded.
        OR: [{ failureCode: null }, { failureCode: { notIn: FINAL_CODES } }],
        updatedAt: { lt: new Date(now.getTime() - RETRY_AFTER_MS) },
      },
      { status: "PENDING", batch: attached, updatedAt: stale },
      { status: "IN_FLIGHT", batch: { source: BLOCK_BATCH_SOURCE }, updatedAt: stale },
    ],
  };
}

/** Oldest first across users, at most RETRY_PER_USER_PER_TICK of each. */
async function dueItems(now: Date, userIds: string[] | null): Promise<RetryItem[]> {
  const where = dueWhere(now, userIds);
  const users = await prisma.mailActionItem.groupBy({
    by: ["userId"],
    where,
    orderBy: { _min: { createdAt: "asc" } },
    take: RETRY_PER_TICK,
  });
  const items: RetryItem[] = [];
  for (const { userId } of users) {
    const take = Math.min(RETRY_PER_USER_PER_TICK, RETRY_PER_TICK - items.length);
    if (take <= 0) break;
    const mine = await prisma.mailActionItem.findMany({
      where: { ...where, userId },
      orderBy: { createdAt: "asc" },
      take,
      select: RETRY_SELECT,
    });
    items.push(...mine);
  }
  return items;
}

/**
 * Take the item for this run: false when another run took it first. Only its
 * updatedAt moves (the next due check is 15 minutes away); its status stays,
 * so a run that dies here leaves it counted as it was, and an IN_FLIGHT one is
 * still read back, never moved.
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
  const closed = await prisma.mailActionItem.updateMany({
    where: { id: item.id, userId: item.userId, status: item.status },
    data: { status: "FAILED", failureCode: code },
  });
  if (closed.count === 1) await countOutcome(recorded, false);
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

/** PENDING was never counted, FAILED was; IN_FLIGHT kept the code of the failure it was retried from. */
function countedAsOf(item: RetryItem): CountedAs {
  if (item.status === "FAILED") return "FAILED";
  if (item.status === "IN_FLIGHT" && item.failureCode !== null) return "FAILED";
  return "NOTHING";
}

function recordedOf(item: RetryItem, blockId: string, now: Date): RecordedItem {
  const countedAs = countedAsOf(item);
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

function targetOf(item: RetryItem): LedgerTarget {
  return {
    emailId: item.emailId,
    providerMessageId: item.providerMessageId,
    linkedInboxAccountId: item.linkedInboxAccountId,
    provider: item.provider as InboxProviderName,
    priorTier: item.priorTier,
  };
}

async function retryOne(item: RetryItem, now: Date): Promise<boolean> {
  if (!(await claim(item, now))) return false;
  const recorded = recordedOf(item, item.batch.senderBlockId ?? "", now);
  if (item.status === "IN_FLIGHT") {
    // The move may have landed: what the provider shows decides, whatever
    // happened to the row or the block since. An IMAP receipt counts from the
    // item's creation (a live run's heartbeat moved updatedAt past its move;
    // no other move of this source id since then can be another mail's).
    return recoverRecorded(recorded, { ...targetOf(item), updatedAt: item.createdAt });
  }
  const reason = item.batch.senderBlockId ? await stopReason(item) : "NOT_BLOCKED";
  if (reason) {
    await close(item, recorded, reason);
    return false;
  }
  return moveRecorded(recorded, targetOf(item));
}

/** One tick of retries; how many mails moved. A no-op, with no query, while the feature is off. Never throws. */
export async function retryBlockedMoves(now = new Date()): Promise<number> {
  if (!senderBlockLive()) return 0;
  const restriction = cohortRestriction(SENDER_BLOCK_FLAGS);
  if (restriction.kind === "none") return 0;
  let moved = 0;
  try {
    const items = await dueItems(now, restriction.kind === "only" ? restriction.userIds : null);
    // Wall clock, not `now`: the budget bounds this tick's time inside the lease.
    const stopAt = Date.now() + RETRY_BUDGET_MS;
    for (const item of items) {
      if (Date.now() > stopAt) break;
      endIfStopping();
      try {
        if (await finishAlways(() => retryOne(item, now))) moved += 1;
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
