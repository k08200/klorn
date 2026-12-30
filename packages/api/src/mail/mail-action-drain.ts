/**
 * Background execution and recovery of accepted mail actions. Pending items
 * have never been dispatched by this version; in-flight items are read back
 * from the provider and never sent again. No reader needs to reopen the app.
 */

import { randomUUID } from "node:crypto";
import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { Semaphore } from "../semaphore.js";
import { newWork } from "../work-context.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import { INLINE_LIMIT, recoverChunk, runChunk } from "./mail-action-apply.js";
import { assertActionClaim, finishBatch, type MailAction } from "./mail-action-ledger.js";

export const STALE_CLAIM_MS = 15 * 60_000;
const ABANDON_AFTER_MS = 24 * 60 * 60_000;
const RECOVERY_INTERVAL_MS = 60_000;
const RESUME_LIMIT = 5;
const drains = new Semaphore(2);
const queued = new Set<string>();

/** Run background clean-up work (a drain or a big undo) within the process-wide cap. */
export function runInBackground<T>(work: () => Promise<T>): Promise<T> {
  return drains.run(work);
}

const staleClaim = (now: Date) => ({
  OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
});

/** Take the claim and classify pre-checkpoint items only after the previous worker expires. */
async function claimBatch(userId: string, batchId: string, now: Date, claimToken: string) {
  return prisma.$transaction(async (db) => {
    const where = { id: batchId, userId, status: "RUNNING", ...staleClaim(now) };
    const batch = await db.mailActionBatch.findFirst({
      where,
      select: { action: true, createdAt: true, claimedAt: true, claimToken: true },
    });
    if (!batch) return null;
    const claimed = await db.mailActionBatch.updateMany({
      where,
      data: { claimedAt: now, claimToken },
    });
    if (claimed.count !== 1) return null;
    if (batch.claimToken === null && batch.claimedAt !== null) {
      // Old code did not distinguish sent work from unstarted work. Do not
      // reissue any provider write for these items.
      await db.mailActionItem.updateMany({
        where: { userId, batchId, status: "PENDING" },
        data: { status: "IN_FLIGHT", updatedAt: batch.createdAt },
      });
    }
    return batch;
  }, INTERACTIVE_TX_OPTIONS);
}

async function loadChunk(userId: string, batchId: string, status: "PENDING" | "IN_FLIGHT") {
  const items = await prisma.mailActionItem.findMany({
    where: { userId, batchId, status },
    select: {
      emailId: true,
      providerMessageId: true,
      linkedInboxAccountId: true,
      provider: true,
      priorTier: true,
      updatedAt: true,
    },
    take: INLINE_LIMIT,
  });
  return items.map((item) => ({ ...item, provider: item.provider as InboxProviderName }));
}

async function drainClaimed(
  userId: string,
  batchId: string,
  action: MailAction,
  claimToken: string,
  expired: boolean,
): Promise<void> {
  for (;;) {
    const uncertain = await loadChunk(userId, batchId, "IN_FLIGHT");
    if (uncertain.length === 0) break;
    await recoverChunk(userId, batchId, action, uncertain, claimToken);
  }
  while (!expired) {
    const pending = await loadChunk(userId, batchId, "PENDING");
    if (pending.length === 0) break;
    await runChunk(userId, batchId, action, pending, false, claimToken);
  }
  await finishClaimed(userId, batchId, claimToken, expired);
}

async function finishClaimed(
  userId: string,
  batchId: string,
  claimToken: string,
  expired: boolean,
) {
  await prisma.$transaction(async (db) => {
    await assertActionClaim(db, userId, batchId, claimToken);
    if (expired) {
      await db.mailActionItem.updateMany({
        where: { userId, batchId, status: "PENDING" },
        data: { status: "FAILED", failureCode: "ABANDONED" },
      });
    }
    await finishBatch(userId, batchId, db);
  }, INTERACTIVE_TX_OPTIONS);
}

/** Run a background batch to the end. Never rejects. */
export async function drainBatch(userId: string, batchId: string, now?: Date): Promise<void> {
  if (queued.has(batchId)) return;
  queued.add(batchId);
  try {
    await drains.run(async () => {
      const claimAt = now ?? new Date();
      const claimToken = randomUUID();
      const batch = await claimBatch(userId, batchId, claimAt, claimToken);
      if (!batch) return;
      const expired = claimAt.getTime() - batch.createdAt.getTime() > ABANDON_AFTER_MS;
      await drainClaimed(userId, batchId, batch.action as MailAction, claimToken, expired);
    });
  } catch (err) {
    reportRecoveryFailure(err, { userId, batchId });
  } finally {
    queued.delete(batchId);
  }
}

async function recoverStale(now?: Date, userId?: string): Promise<void> {
  const batches = await prisma.mailActionBatch.findMany({
    where: { userId, status: "RUNNING", ...staleClaim(now ?? new Date()) },
    select: { id: true, userId: true },
    orderBy: { claimedAt: { sort: "asc", nulls: "first" } },
    take: RESUME_LIMIT,
  });
  await Promise.all(batches.map((batch) => drainBatch(batch.userId, batch.id, now)));
}

export function resumeStaleBatches(userId: string, now?: Date): Promise<void> {
  return recoverStale(now, userId);
}

export function recoverStaleMailActions(now?: Date): Promise<void> {
  return recoverStale(now);
}

function reportRecoveryFailure(err: unknown, ids: { userId?: string; batchId?: string } = {}) {
  logDbFailure("[MAIL-ACTIONS] background recovery stopped", err, { level: "error", ids });
  captureDbFailure("[MAIL-ACTIONS] background recovery stopped", err, {
    tags: { scope: "mail-actions.drain" },
    extra: ids,
  });
}

let recovery: ReturnType<typeof setInterval> | null = null;

/** Sweep at boot and periodically; wait for the bounded scan to finish before scheduling another. */
export function startMailActionRecovery(): void {
  if (recovery) return;
  let running = false;
  const sweep = async () => {
    if (running) return;
    running = true;
    try {
      await recoverStaleMailActions();
    } catch (err) {
      reportRecoveryFailure(err);
    } finally {
      running = false;
    }
  };
  void newWork(sweep)();
  recovery = setInterval(newWork(sweep), RECOVERY_INTERVAL_MS);
  recovery.unref?.();
}

export function stopMailActionRecovery(): void {
  if (recovery) clearInterval(recovery);
  recovery = null;
}
