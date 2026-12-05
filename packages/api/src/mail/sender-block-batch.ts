/**
 * The ledger side of a sender block's arrival moves
 * (docs/design/mail-cleanup-actions.md, PR4): one MailActionBatch per block,
 * action and UTC day (source BLOCK), never RUNNING, so no background drain or
 * resume ever runs it.
 *
 *   - Counts move by atomic increments in one UPDATE that also sets the status:
 *     constant cost per mail however many a blocked sender sends in a day, and
 *     no read-then-write race between two arrivals (or an arrival and a retry).
 *   - An undo clears the batch's dayKey as it starts (mail-action-undo.ts) and
 *     owns its counts from then on. A mail that finished moving after that is put
 *     in the day's fresh batch, so it stays undoable.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { logFailureFacts } from "../report-failure.js";
import { runChunk } from "./mail-action-apply.js";
import {
  type LedgerTarget,
  MAIL_ACTION_RETENTION_MS,
  type MailAction,
} from "./mail-action-ledger.js";
import { utcDayKey } from "./sender-block-match.js";

export const BLOCK_BATCH_SOURCE = "BLOCK";

/** What an item counted as before this run: nothing yet (new, or PENDING from a run that died), or a failure. */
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
async function bump(userId: string, batchId: string, delta: CountDelta): Promise<boolean> {
  const updated = await prisma.$executeRaw(Prisma.sql`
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
 * Count how the item ended. If an undo detached its batch meanwhile, move the
 * item to the day's fresh batch and count it there, unless the undo already
 * took it.
 */
export async function countOutcome(item: RecordedItem, ok: boolean): Promise<void> {
  if (await bump(item.userId, item.batchId, deltaFor(item.countedAs, ok))) return;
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
  if (moved.count === 1) await bump(item.userId, fresh, deltaFor("NOTHING", ok));
}

/** Move one recorded item at its provider, count it, and credit the block; true when it moved. */
export async function moveRecorded(item: RecordedItem, target: LedgerTarget): Promise<boolean> {
  const outcomes = await runChunk(item.userId, item.batchId, item.action, [target], false);
  const outcome = outcomes.get(target.emailId);
  const ok = outcome?.ok === true;
  await countOutcome(item, ok);
  if (ok) {
    await prisma.senderBlock.updateMany({
      where: { id: item.blockId, userId: item.userId },
      data: { appliedCount: { increment: 1 }, lastAppliedAt: item.now },
    });
    return true;
  }
  logFailureFacts(
    "[SENDER-BLOCK] move failed; retried on a later tick",
    `code=${outcome && !outcome.ok ? outcome.code : "NO_OUTCOME"}`,
    { ids: { userId: item.userId, batchId: item.batchId, emailId: target.emailId } },
  );
  return false;
}
