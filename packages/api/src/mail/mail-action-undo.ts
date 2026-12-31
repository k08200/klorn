/**
 * Undo of a mail action batch (docs/design/mail-cleanup-actions.md, PR2, design §7):
 * trash → untrash, archive → unarchive, spam → not spam, not spam → spam, each in
 * the item's stored account.
 *
 *   - One undo per batch at a time: the batch is claimed (status UNDOING) before
 *     anything runs; a claim older than STALE_CLAIM_MS (a run that died) can be
 *     taken again.
 *   - At most INLINE_LIMIT mails run in the request; more run in the background,
 *     INLINE_LIMIT at a time, and the route answers 202.
 *   - A restored mail comes back WITHOUT a fresh LLM judge: its row is re-created
 *     under its old id (`restoreEmailId`), so the attention item this batch closed
 *     is the one that re-opens, with the lane it had. IMAP restores return under a
 *     new id and are judged like new mail (reported as `late`).
 *   - All undone → UNDONE. Anything left → PARTIAL and unclaimed, so a retry runs
 *     the rest (UNDO_FAILED items included).
 */

import { prisma } from "../db.js";
import { track } from "../handover/running-work.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import { takesKept } from "./kept-rows.js";
import { INLINE_LIMIT, relabelRows, UNDO_STEP_OF } from "./mail-action-apply.js";
import { runInBackground, STALE_CLAIM_MS } from "./mail-action-drain.js";
import { LEAVES_INBOX, MAIL_ACTIONS, type MailAction, settleItems } from "./mail-action-ledger.js";
import { type RunTarget, runProviderStep } from "./mail-action-runners.js";

export type UndoResult =
  | { kind: "not_found" }
  | {
      kind: "refused";
      code: "BATCH_RUNNING" | "UNDO_RUNNING" | "ALREADY_UNDONE" | "UNDO_EXPIRED" | "NOT_UNDOABLE";
    }
  | { kind: "running" }
  | { kind: "done"; restored: number; failed: Array<{ id: string; code: string }>; late: number };

export interface UndoOptions {
  /** False for an action the caller may not run now (its flag is off): answered as not found. */
  allow?: (action: MailAction) => boolean;
  now?: Date;
}

interface RestoreTarget extends RunTarget {
  restoredMessageId?: string;
}

interface UndoBatch {
  id: string;
  userId: string;
  action: MailAction;
  /** It took what was kept of its mails with them (kept-rows.ts). */
  tookKept: boolean;
  createdAt: Date;
}

/** The items an undo of their batch would try to bring back. */
export const UNDO_ITEM_STATUSES = ["DONE", "UNDO_FAILED"];

/** Bring one restored mail's row back under its old id. True when it is back. */
async function resyncOne(
  userId: string,
  target: RestoreTarget,
  keepAgain: boolean,
): Promise<boolean> {
  const options = {
    restoreEmailId: target.emailId,
    ...(keepAgain ? { keepAgain } : {}),
  };
  if (target.provider === "GOOGLE") {
    const { syncEmailByGmailId } = await import("./email-sync.js");
    await syncEmailByGmailId(
      userId,
      target.providerMessageId,
      target.linkedInboxAccountId,
      options,
    );
    return true;
  }
  if (target.provider === "OUTLOOK" && target.linkedInboxAccountId) {
    const { syncOutlookMessageForUser } = await import("./outlook-accounts.js");
    const synced = await syncOutlookMessageForUser(
      userId,
      target.linkedInboxAccountId,
      target.providerMessageId,
      options,
    );
    return synced !== null;
  }
  return false;
}

/** Re-open the attention items this batch closed (not ones the user had settled before). */
async function reopenAttention(userId: string, emailIds: string[], since: Date): Promise<void> {
  if (emailIds.length === 0) return;
  try {
    await prisma.attentionItem.updateMany({
      where: {
        userId,
        source: "EMAIL",
        sourceId: { in: emailIds },
        status: "RESOLVED",
        resolvedAt: { gte: since },
      },
      data: { status: "OPEN", resolvedAt: null },
    });
  } catch (err) {
    captureDbFailure("[MAIL-ACTIONS] attention re-open after an undo failed", err, {
      tags: { scope: "mail-actions.undo.reopen" },
      extra: { userId },
    });
  }
}

/** Rows back for the restored mails; how many could not be brought back now. */
async function restoreLocal(batch: UndoBatch, restored: RestoreTarget[]): Promise<number> {
  if (!LEAVES_INBOX.has(batch.action)) {
    // Not spam kept the row: put its labels back in the spam folder.
    await relabelRows(
      batch.userId,
      restored.map((t) => t.emailId),
      { add: "SPAM", remove: "INBOX" },
    );
    return 0;
  }
  const back: string[] = [];
  let late = 0;
  for (const target of restored) {
    try {
      if (await resyncOne(batch.userId, target, batch.tookKept)) back.push(target.emailId);
      else late += 1;
    } catch (err) {
      late += 1;
      logDbFailure("[MAIL-ACTIONS] re-sync after an undo failed", err, {
        ids: { userId: batch.userId },
      });
    }
  }
  await reopenAttention(batch.userId, back, batch.createdAt);
  return late;
}

async function itemsToUndo(batch: UndoBatch, take: number, tried: readonly string[] = []) {
  const items = await prisma.mailActionItem.findMany({
    where: {
      userId: batch.userId,
      batchId: batch.id,
      status: { in: UNDO_ITEM_STATUSES },
      ...(tried.length > 0 ? { emailId: { notIn: [...tried] } } : {}),
    },
    select: { emailId: true, providerMessageId: true, linkedInboxAccountId: true, provider: true },
    take,
  });
  return items.map((item) => ({ ...item, provider: item.provider as InboxProviderName }));
}

/** Undo one chunk at the providers and locally. */
async function undoChunk(batch: UndoBatch, targets: RunTarget[]) {
  const outcomes = await runProviderStep(batch.userId, UNDO_STEP_OF[batch.action], targets);
  await settleItems(batch.userId, batch.id, outcomes, "UNDONE", "UNDO_FAILED");
  const restored = targets.flatMap((target) => {
    const outcome = outcomes.get(target.emailId);
    return outcome?.ok ? [{ ...target, restoredMessageId: outcome.restoredMessageId }] : [];
  });
  const late = await restoreLocal(batch, restored);
  const failed = [...outcomes].flatMap(([id, o]) => (o.ok ? [] : [{ id, code: o.code }]));
  return { restored: restored.length, failed, late };
}

async function finishUndo(batch: UndoBatch, allUndone: boolean, now: Date): Promise<void> {
  await prisma.mailActionBatch.updateMany({
    where: { id: batch.id, userId: batch.userId },
    data: allUndone
      ? { undoneAt: now, status: "UNDONE", claimedAt: null }
      : { status: "PARTIAL", claimedAt: null },
  });
}

/** The background undo: chunk by chunk; a chunk's failures are left for a retry. Never rejects. */
async function undoInBackground(batch: UndoBatch, now: Date): Promise<void> {
  try {
    let anyFailed = false;
    const tried: string[] = [];
    for (;;) {
      // Skip what this run already tried: a failed item stays UNDO_FAILED for a retry.
      const chunk = await itemsToUndo(batch, INLINE_LIMIT, tried);
      if (chunk.length === 0) break;
      tried.push(...chunk.map((target) => target.emailId));
      const result = await undoChunk(batch, chunk);
      anyFailed ||= result.failed.length > 0;
      await prisma.mailActionBatch.updateMany({
        where: { id: batch.id, userId: batch.userId },
        data: { claimedAt: new Date() },
      });
    }
    await finishUndo(batch, !anyFailed, now);
  } catch (err) {
    logDbFailure("[MAIL-ACTIONS] background undo stopped", err, {
      level: "error",
      ids: { userId: batch.userId, batchId: batch.id },
    });
    captureDbFailure("[MAIL-ACTIONS] background undo stopped", err, {
      tags: { scope: "mail-actions.undo.background" },
      extra: { userId: batch.userId, batchId: batch.id },
    });
    await releaseUndo(batch, now);
  }
}

/** Give the claim back after a failed run, so the user can retry now, not in 15 minutes. Fail-soft. */
async function releaseUndo(batch: UndoBatch, now: Date): Promise<void> {
  try {
    await finishUndo(batch, false, now);
  } catch (err) {
    logDbFailure("[MAIL-ACTIONS] could not release an undo claim", err, {
      ids: { userId: batch.userId, batchId: batch.id },
    });
  }
}

/** Claim the batch for this undo: false when another undo holds a fresh claim. */
async function claimUndo(userId: string, batchId: string, now: Date): Promise<boolean> {
  const claimed = await prisma.mailActionBatch.updateMany({
    where: {
      id: batchId,
      userId,
      undoneAt: null,
      OR: [
        { status: { in: ["DONE", "PARTIAL", "FAILED"] } },
        { status: "UNDOING", claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
      ],
    },
    // dayKey: a sender block's arrival batch is detached once its undo starts,
    // so mail the block moves later that day goes to a fresh batch (PR4).
    data: { status: "UNDOING", claimedAt: now, dayKey: null },
  });
  return claimed.count === 1;
}

export async function undoMailBatch(
  userId: string,
  batchId: string,
  options: UndoOptions = {},
): Promise<UndoResult> {
  const now = options.now ?? new Date();
  const found = await prisma.mailActionBatch.findFirst({
    where: { id: batchId, userId },
    select: {
      action: true,
      source: true,
      status: true,
      undoneAt: true,
      undoExpiresAt: true,
      createdAt: true,
    },
  });
  if (!found) return { kind: "not_found" };
  const batch: UndoBatch = {
    id: batchId,
    userId,
    action: found.action as MailAction,
    tookKept: takesKept(found.action, found.source),
    createdAt: found.createdAt,
  };
  // An unsubscribe is in the ledger too (unsubscribe-ledger.ts), but nothing undoes it.
  if (!(MAIL_ACTIONS as readonly string[]).includes(found.action)) {
    return { kind: "refused", code: "NOT_UNDOABLE" };
  }
  if (options.allow && !options.allow(batch.action)) return { kind: "not_found" };
  if (found.status === "RUNNING") return { kind: "refused", code: "BATCH_RUNNING" };
  if (found.undoneAt) return { kind: "refused", code: "ALREADY_UNDONE" };
  if (found.undoExpiresAt <= now) return { kind: "refused", code: "UNDO_EXPIRED" };
  if (!(await claimUndo(userId, batchId, now))) return { kind: "refused", code: "UNDO_RUNNING" };

  try {
    const first = await itemsToUndo(batch, INLINE_LIMIT + 1);
    if (first.length > INLINE_LIMIT) {
      // Within the same process-wide cap as background clean-ups.
      void track(
        "mail-action-undo",
        runInBackground(() => undoInBackground(batch, now)),
        "request",
      );
      return { kind: "running" };
    }
    const result = await undoChunk(batch, first);
    await finishUndo(batch, result.failed.length === 0, now);
    return { kind: "done", ...result };
  } catch (err) {
    await releaseUndo(batch, now);
    throw err;
  }
}
