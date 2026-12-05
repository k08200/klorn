/**
 * Background runs of large mail actions (docs/design/mail-cleanup-actions.md,
 * PR2): more than INLINE_LIMIT mails run outside the request, INLINE_LIMIT at a
 * time (Render's 0.1 CPU and request timeouts). One run per batch (a claim on
 * `claimedAt`, refreshed after each chunk), at most MAX_CONCURRENT_DRAINS runs in
 * the process, one running batch per user (mail-actions.ts refuses a second).
 * A run that died with a restart is resumed by the user's next look at the list;
 * one older than ABANDON_AFTER_MS is closed instead, its unrun mails FAILED.
 */

import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { Semaphore } from "../semaphore.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import { INLINE_LIMIT, runChunk } from "./mail-action-apply.js";
import { finishBatch, type MailAction } from "./mail-action-ledger.js";

/** A RUNNING batch untouched this long has lost its run; the next look resumes it. */
export const STALE_CLAIM_MS = 15 * 60_000;
/** A run still unfinished this long after the batch was made is given up. */
const ABANDON_AFTER_MS = 24 * 60 * 60_000;
const MAX_CONCURRENT_DRAINS = 2;
const RESUME_PER_LOOK = 5;

const drains = new Semaphore(MAX_CONCURRENT_DRAINS);
/** Batches queued or running in this process: a look at the list never queues one twice. */
const queued = new Set<string>();

/** Run background clean-up work (a drain or a big undo) within the process-wide cap. */
export function runInBackground<T>(work: () => Promise<T>): Promise<T> {
  return drains.run(work);
}

const staleBefore = (now: Date) => new Date(now.getTime() - STALE_CLAIM_MS);

/** Take the batch's run: false when another run holds a fresh claim. */
async function claimBatch(userId: string, batchId: string, now = new Date()): Promise<boolean> {
  const claimed = await prisma.mailActionBatch.updateMany({
    where: {
      id: batchId,
      userId,
      status: "RUNNING",
      OR: [{ claimedAt: null }, { claimedAt: { lt: staleBefore(now) } }],
    },
    data: { claimedAt: now },
  });
  return claimed.count === 1;
}

async function drainClaimed(userId: string, batchId: string, action: MailAction): Promise<void> {
  for (;;) {
    const pending = await prisma.mailActionItem.findMany({
      where: { userId, batchId, status: "PENDING" },
      select: {
        emailId: true,
        providerMessageId: true,
        linkedInboxAccountId: true,
        provider: true,
        priorTier: true,
      },
      take: INLINE_LIMIT,
    });
    if (pending.length === 0) break;
    const targets = pending.map((item) => ({
      ...item,
      provider: item.provider as InboxProviderName,
    }));
    await runChunk(userId, batchId, action, targets, false);
    await prisma.mailActionBatch.updateMany({
      where: { id: batchId, userId },
      data: { claimedAt: new Date() },
    });
  }
  await finishBatch(userId, batchId);
}

/** Run a background batch to the end. Never rejects. */
export async function drainBatch(userId: string, batchId: string): Promise<void> {
  if (queued.has(batchId)) return;
  queued.add(batchId);
  try {
    await drains.run(async () => {
      if (!(await claimBatch(userId, batchId))) return;
      const batch = await prisma.mailActionBatch.findFirst({
        where: { id: batchId, userId },
        select: { action: true },
      });
      if (batch) await drainClaimed(userId, batchId, batch.action as MailAction);
    });
  } catch (err) {
    logDbFailure("[MAIL-ACTIONS] background batch stopped", err, {
      level: "error",
      ids: { userId, batchId },
    });
    captureDbFailure("[MAIL-ACTIONS] background batch stopped", err, {
      tags: { scope: "mail-actions.drain" },
      extra: { userId, batchId },
    });
  } finally {
    queued.delete(batchId);
  }
}

/** Close a batch whose run never finished: its unrun mails are FAILED, then its counts are set. */
async function abandon(userId: string, batchId: string): Promise<void> {
  await prisma.mailActionItem.updateMany({
    where: { userId, batchId, status: "PENDING" },
    data: { status: "FAILED", failureCode: "ABANDONED" },
  });
  await finishBatch(userId, batchId);
}

/** Pick up this user's background batches whose run died (a restart). */
export async function resumeStaleBatches(userId: string, now = new Date()): Promise<void> {
  const stale = await prisma.mailActionBatch.findMany({
    where: {
      userId,
      status: "RUNNING",
      OR: [{ claimedAt: null }, { claimedAt: { lt: staleBefore(now) } }],
    },
    select: { id: true, createdAt: true },
    take: RESUME_PER_LOOK,
  });
  for (const batch of stale) {
    if (now.getTime() - batch.createdAt.getTime() > ABANDON_AFTER_MS) {
      await abandon(userId, batch.id);
    } else {
      void drainBatch(userId, batch.id);
    }
  }
}
