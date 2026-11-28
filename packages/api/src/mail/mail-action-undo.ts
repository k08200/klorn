/**
 * Undo of a mail action batch (docs/design/mail-cleanup-actions.md, PR2, design §7):
 * trash → untrash, archive → unarchive, spam → not spam, not spam → spam, each in
 * the item's stored account.
 *
 * A restored mail comes back WITHOUT a fresh LLM judge: its row is re-created
 * under its old id (`restoreEmailId`), so the attention item this batch closed is
 * the one that re-opens, with the lane it had. At most RESYNC_LIMIT rows are
 * brought back in the request; the rest are restored at the provider and return
 * with the next sync (reported as `late`).
 */

import { prisma } from "../db.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import { LEAVES_INBOX, type MailAction, settleItems } from "./mail-action-ledger.js";
import { type RunOutcome, type RunTarget, runProviderStep } from "./mail-action-runners.js";
import { INLINE_LIMIT, relabelRows, UNDO_STEP_OF } from "./mail-actions.js";

const RESYNC_LIMIT = INLINE_LIMIT;

export type UndoResult =
  | { kind: "not_found" }
  | { kind: "refused"; code: "BATCH_RUNNING" | "ALREADY_UNDONE" | "UNDO_EXPIRED" }
  | { kind: "done"; restored: number; failed: Array<{ id: string; code: string }>; late: number };

interface RestoreTarget extends RunTarget {
  restoredMessageId?: string;
}

/** Bring one restored mail's row back under its old id. True when it is back. */
async function resyncOne(userId: string, target: RestoreTarget): Promise<boolean> {
  const options = { restoreEmailId: target.emailId };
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
  // IMAP returns under a NEW id; its own re-sync path judges it like new mail.
  return false;
}

async function resyncRestored(
  userId: string,
  targets: readonly RestoreTarget[],
): Promise<{ back: string[]; late: number }> {
  const back: string[] = [];
  let late = Math.max(0, targets.length - RESYNC_LIMIT);
  for (const target of targets.slice(0, RESYNC_LIMIT)) {
    try {
      if (await resyncOne(userId, target)) back.push(target.emailId);
      else late += 1;
    } catch (err) {
      late += 1;
      logDbFailure("[MAIL-ACTIONS] re-sync after an undo failed", err, { ids: { userId } });
    }
  }
  return { back, late };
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

async function restoreLocal(
  userId: string,
  action: MailAction,
  batchCreatedAt: Date,
  restored: RestoreTarget[],
): Promise<number> {
  if (!LEAVES_INBOX.has(action)) {
    // Not spam kept the row: put its labels back in the spam folder.
    await relabelRows(
      userId,
      restored.map((t) => t.emailId),
      { add: "SPAM", remove: "INBOX" },
    );
    return 0;
  }
  const { back, late } = await resyncRestored(userId, restored);
  await reopenAttention(userId, back, batchCreatedAt);
  return late;
}

export async function undoMailBatch(
  userId: string,
  batchId: string,
  now = new Date(),
): Promise<UndoResult> {
  const batch = await prisma.mailActionBatch.findFirst({
    where: { id: batchId, userId },
    select: { action: true, status: true, undoneAt: true, undoExpiresAt: true, createdAt: true },
  });
  if (!batch) return { kind: "not_found" };
  if (batch.status === "RUNNING") return { kind: "refused", code: "BATCH_RUNNING" };
  if (batch.undoneAt) return { kind: "refused", code: "ALREADY_UNDONE" };
  if (batch.undoExpiresAt <= now) return { kind: "refused", code: "UNDO_EXPIRED" };

  const action = batch.action as MailAction;
  const items = await prisma.mailActionItem.findMany({
    // UNDO_FAILED too: a partial undo can be tried again.
    where: { userId, batchId, status: { in: ["DONE", "UNDO_FAILED"] } },
    select: { emailId: true, providerMessageId: true, linkedInboxAccountId: true, provider: true },
  });
  const targets = items.map((item) => ({ ...item, provider: item.provider as InboxProviderName }));
  const outcomes = await runProviderStep(userId, UNDO_STEP_OF[action], targets);
  await settleItems(userId, batchId, outcomes, "UNDONE", "UNDO_FAILED");

  const restored = targets.flatMap((target) => {
    const outcome: RunOutcome | undefined = outcomes.get(target.emailId);
    return outcome?.ok ? [{ ...target, restoredMessageId: outcome.restoredMessageId }] : [];
  });
  const late = await restoreLocal(userId, action, batch.createdAt, restored);
  const failed = [...outcomes].flatMap(([id, o]) => (o.ok ? [] : [{ id, code: o.code }]));
  // Undone only when every item came back; otherwise the undo stays open for a retry.
  if (failed.length === 0) {
    await prisma.mailActionBatch.updateMany({
      where: { id: batchId, userId },
      data: { undoneAt: now, status: "UNDONE" },
    });
  }
  return { kind: "done", restored: restored.length, failed, late };
}
