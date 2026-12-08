/**
 * The ledger side of a sender block's arrival moves
 * (docs/design/mail-cleanup-actions.md, PR4): one MailActionBatch per block,
 * action and UTC day (source BLOCK), never RUNNING, so the batch drain, which
 * claims RUNNING batches only, never runs or recovers it.
 *
 *   - Each move claims its own item, never the batch (mail-action-apply.ts
 *     `runClaimedItem`): PENDING (FAILED on a retry) → IN_FLIGHT → DONE / FAILED,
 *     each step a compare-and-set on the item. Arrivals of one block and day run
 *     side by side.
 *   - Counts move by atomic increments in one UPDATE that also sets the status,
 *     inside the item's commit transaction: an item is counted exactly when it
 *     settles. Constant cost per mail however many a blocked sender sends in a
 *     day, and no read-then-write race between two arrivals (or an arrival and a
 *     retry).
 *   - An item left IN_FLIGHT (its run died between reserve and commit) is read
 *     back from the provider by the retry sweep (`recoverRecorded`), never sent
 *     again.
 *   - An undo clears the batch's dayKey as it starts (mail-action-undo.ts) and
 *     owns its counts from then on. A mail that finished moving after that is put
 *     in the day's fresh batch, so it stays undoable.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { logFailureFacts } from "../report-failure.js";
import { type ItemClaim, recoverClaimedItem, runClaimedItem } from "./mail-action-apply.js";
import {
  type LedgerTarget,
  MAIL_ACTION_RETENTION_MS,
  type MailAction,
} from "./mail-action-ledger.js";
import type { RecoveryTarget } from "./mail-action-reconcile.js";
import type { RunOutcome } from "./mail-action-runners.js";
import { utcDayKey } from "./sender-block-match.js";

export const BLOCK_BATCH_SOURCE = "BLOCK";

/**
 * What an item counted as before this run: nothing yet (new, PENDING from a run
 * that died, or IN_FLIGHT with no failure code), or a failure (FAILED, or
 * IN_FLIGHT from a retry, which keeps the code it failed with).
 */
export type CountedAs = "NOTHING" | "FAILED";

interface CountDelta {
  requested: number;
  succeeded: number;
  failed: number;
}

const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === "P2002";

/** The block's arrival batch for this action and UTC day, made on first use. */
export async function dayBatchId(
  userId: string,
  blockId: string,
  action: MailAction,
  now: Date,
): Promise<string> {
  const key = { userId, senderBlockId: blockId, action, dayKey: utcDayKey(now) };
  const where = { userId_senderBlockId_action_dayKey: key };
  try {
    const batch = await prisma.mailActionBatch.upsert({
      where,
      create: {
        ...key,
        source: BLOCK_BATCH_SOURCE,
        status: "DONE",
        requested: 0,
        undoExpiresAt: new Date(now.getTime() + MAIL_ACTION_RETENTION_MS),
      },
      update: {},
      select: { id: true },
    });
    return batch.id;
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const found = await prisma.mailActionBatch.findUnique({ where, select: { id: true } });
    if (!found) throw err;
    return found.id;
  }
}

function deltaFor(countedAs: CountedAs, ok: boolean): CountDelta {
  if (countedAs === "FAILED") return { requested: 0, succeeded: ok ? 1 : 0, failed: ok ? -1 : 0 };
  return { requested: 1, succeeded: ok ? 1 : 0, failed: ok ? 0 : 1 };
}

/** Apply the delta to an attached batch; false when an undo detached it. */
async function bump(
  db: Prisma.TransactionClient,
  userId: string,
  batchId: string,
  delta: CountDelta,
): Promise<boolean> {
  const updated = await db.$executeRaw(Prisma.sql`
    UPDATE "MailActionBatch"
    SET "requested" = "requested" + ${delta.requested}::int,
        "succeeded" = "succeeded" + ${delta.succeeded}::int,
        "failed" = "failed" + ${delta.failed}::int,
        "status" = CASE
          WHEN "failed" + ${delta.failed}::int = 0 THEN 'DONE'
          WHEN "succeeded" + ${delta.succeeded}::int = 0 THEN 'FAILED'
          ELSE 'PARTIAL' END,
        "updatedAt" = now()
    WHERE "id" = ${batchId} AND "userId" = ${userId} AND "dayKey" IS NOT NULL`);
  return updated === 1;
}

export interface RecordedItem {
  userId: string;
  blockId: string;
  batchId: string;
  itemId: string;
  action: MailAction;
  countedAs: CountedAs;
  now: Date;
}

/**
 * Its batch was detached by an undo: move the item to the day's fresh batch and
 * count it there, unless the undo already took it.
 */
async function recountInFreshBatch(item: RecordedItem, ok: boolean): Promise<void> {
  if (!item.blockId) return;
  const fresh = await dayBatchId(item.userId, item.blockId, item.action, item.now);
  const moved = await prisma.mailActionItem.updateMany({
    where: {
      id: item.itemId,
      userId: item.userId,
      batchId: item.batchId,
      status: { in: ["DONE", "FAILED"] },
    },
    data: { batchId: fresh },
  });
  if (moved.count === 1) await bump(prisma, item.userId, fresh, deltaFor("NOTHING", ok));
}

/** Count how an item ended that no run settled (the retry closed it). */
export async function countOutcome(item: RecordedItem, ok: boolean): Promise<void> {
  if (await bump(prisma, item.userId, item.batchId, deltaFor(item.countedAs, ok))) return;
  await recountInFreshBatch(item, ok);
}

/**
 * In the item's commit transaction: count the outcome on its batch and credit
 * the block. `onDetached` hears when an undo detached the batch meanwhile.
 */
function countOnSettle(item: RecordedItem, onDetached: () => void): ItemClaim["afterSettle"] {
  return async (db, outcome) => {
    const attached = await bump(
      db,
      item.userId,
      item.batchId,
      deltaFor(item.countedAs, outcome.ok),
    );
    if (!attached) onDetached();
    if (!outcome.ok) return;
    await db.senderBlock.updateMany({
      where: { id: item.blockId, userId: item.userId },
      data: { appliedCount: { increment: 1 }, lastAppliedAt: item.now },
    });
  };
}

/** After the commit: the fresh batch when detached, and a log line for a failure. */
async function afterRun(
  item: RecordedItem,
  emailId: string,
  outcome: RunOutcome,
  detached: boolean,
  message: string,
): Promise<boolean> {
  if (detached) await recountInFreshBatch(item, outcome.ok);
  if (outcome.ok) return true;
  logFailureFacts(message, `code=${outcome.code}`, {
    ids: { userId: item.userId, batchId: item.batchId, emailId },
  });
  return false;
}

/** Move one recorded item at its provider, count it, and credit the block; true when it moved. */
export async function moveRecorded(item: RecordedItem, target: LedgerTarget): Promise<boolean> {
  let detached = false;
  const outcome = await runClaimedItem(item.userId, item.batchId, item.action, target, {
    itemId: item.itemId,
    from: item.countedAs === "FAILED" ? "FAILED" : "PENDING",
    afterSettle: countOnSettle(item, () => {
      detached = true;
    }),
  });
  const message = "[SENDER-BLOCK] move failed; retried on a later tick";
  return afterRun(item, target.emailId, outcome, detached, message);
}

/**
 * Settle an item left IN_FLIGHT from what its provider shows, never moving it
 * again: DONE when the mail is at the destination, else FAILED
 * RECOVERY_UNCERTAIN, which no retry takes. True when it had moved.
 */
export async function recoverRecorded(
  item: RecordedItem,
  target: RecoveryTarget,
): Promise<boolean> {
  let detached = false;
  const outcome = await recoverClaimedItem(item.userId, item.batchId, item.action, target, {
    itemId: item.itemId,
    afterSettle: countOnSettle(item, () => {
      detached = true;
    }),
  });
  const message = "[SENDER-BLOCK] interrupted move could not be confirmed; left as it is";
  return afterRun(item, target.emailId, outcome, detached, message);
}
