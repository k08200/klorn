/**
 * One chunk of a mail action, and what it leaves behind in Klorn
 * (docs/design/mail-cleanup-actions.md, PR2). Shared by the inline run
 * (mail-actions.ts), the background drain (mail-action-drain.ts) and undo.
 *
 *   - Mail that left the inbox (trash, archive, spam) leaves Klorn: its row goes
 *     and its attention items close, as the single routes do (left-inbox.ts).
 *   - Not spam keeps the row and moves its labels back to the inbox.
 *   - The learning ledger is stamped only when the user picked the mails one by
 *     one (`explicit`), and only for trash and archive.
 */

import { Prisma } from "@prisma/client";
import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import { resolveAttentionForEmails } from "../judge/attention-resolve.js";
import { noteEmailOutcomes } from "../judge/user-outcome.js";
import { logDbFailure } from "../report-db-failure.js";
import {
  assertActionClaim,
  LEAVES_INBOX,
  type LedgerTarget,
  type MailAction,
  settleItems,
} from "./mail-action-ledger.js";
import { type RecoveryTarget, reconcileAction } from "./mail-action-reconcile.js";
import { type ProviderStep, type RunOutcome, runProviderStep } from "./mail-action-runners.js";

/** At most this many mails run inside a request; more run in the background, this many at a time. */
export const INLINE_LIMIT = 100;
const HEARTBEAT_MS = 60_000;

export const STEP_OF: Record<MailAction, ProviderStep> = {
  trash: "trash",
  archive: "archive",
  spam: "markSpam",
  not_spam: "unmarkSpam",
};

export const UNDO_STEP_OF: Record<MailAction, ProviderStep> = {
  trash: "untrash",
  archive: "unarchive",
  spam: "unmarkSpam",
  not_spam: "markSpam",
};

/**
 * Move one label on many rows in ONE statement (not spam, and its undo): no
 * read-modify-write per row, so a concurrent sync's label write is not lost.
 */
export async function relabelRows(
  userId: string,
  emailIds: readonly string[],
  change: { add: string; remove: string },
  db: Prisma.TransactionClient = prisma,
): Promise<void> {
  if (emailIds.length === 0) return;
  await db.$executeRaw(Prisma.sql`
    UPDATE "EmailMessage"
    SET "labels" = array_append(array_remove(array_remove("labels", ${change.remove}), ${change.add}), ${change.add}),
        "updatedAt" = now()
    WHERE "userId" = ${userId} AND "id" IN (${Prisma.join([...emailIds])})`);
}

/** Local projections and their ledger outcomes are committed together. */
async function applyLocal(
  db: Prisma.TransactionClient,
  userId: string,
  action: MailAction,
  doneIds: string[],
): Promise<void> {
  if (doneIds.length === 0) return;
  if (LEAVES_INBOX.has(action)) {
    await db.emailMessage.deleteMany({ where: { userId, id: { in: doneIds } } });
    await resolveAttentionForEmails(userId, doneIds, db);
  } else {
    await relabelRows(userId, doneIds, { add: "INBOX", remove: "SPAM" }, db);
  }
}

async function reserveTargets(
  userId: string,
  batchId: string,
  targets: readonly LedgerTarget[],
  claimToken: string,
): Promise<void> {
  await prisma.$transaction(async (db) => {
    await assertActionClaim(db, userId, batchId, claimToken);
    const reserved = await db.mailActionItem.updateMany({
      where: { userId, batchId, emailId: { in: targets.map((t) => t.emailId) }, status: "PENDING" },
      data: { status: "IN_FLIGHT" },
    });
    if (reserved.count !== targets.length) throw new Error("Mail action item was already reserved");
  }, INTERACTIVE_TX_OPTIONS);
}

async function commitChunk(
  userId: string,
  batchId: string,
  action: MailAction,
  outcomes: ReadonlyMap<string, RunOutcome>,
  claimToken: string,
): Promise<string[]> {
  const done = [...outcomes].filter(([, outcome]) => outcome.ok).map(([id]) => id);
  await prisma.$transaction(async (db) => {
    await assertActionClaim(db, userId, batchId, claimToken);
    await settleItems(userId, batchId, outcomes, "DONE", "FAILED", db);
    await applyLocal(db, userId, action, done);
  }, INTERACTIVE_TX_OPTIONS);
  return done;
}

export async function recoverChunk(
  userId: string,
  batchId: string,
  action: MailAction,
  targets: readonly RecoveryTarget[],
  claimToken: string,
): Promise<void> {
  const outcomes = await reconcileAction(userId, action, targets);
  await commitChunk(userId, batchId, action, outcomes, claimToken);
}

/** A long provider chunk can outlive the stale window. Keep its claim fresh while it runs. */
async function runWithHeartbeat(
  userId: string,
  batchId: string,
  claimToken: string,
  work: () => Promise<Map<string, RunOutcome>>,
): Promise<Map<string, RunOutcome>> {
  let stopped = false;
  let timer: NodeJS.Timeout;
  const renew = async () => {
    try {
      await assertActionClaim(prisma, userId, batchId, claimToken);
    } catch (err) {
      logDbFailure("[MAIL-ACTIONS] could not renew claim", err, { ids: { userId, batchId } });
    } finally {
      if (!stopped) timer = setTimeout(() => void renew(), HEARTBEAT_MS).unref();
    }
  };
  // A heartbeat belongs to the original action's work context.
  timer = setTimeout(() => void renew(), HEARTBEAT_MS).unref();
  try {
    return await work();
  } finally {
    stopped = true;
    clearTimeout(timer);
  }
}

/** Run one chunk at the providers, record it, and apply it locally. */
export async function runChunk(
  userId: string,
  batchId: string,
  action: MailAction,
  targets: readonly LedgerTarget[],
  explicit: boolean,
  claimToken: string,
): Promise<Map<string, RunOutcome>> {
  await reserveTargets(userId, batchId, targets, claimToken);
  const outcomes = await runWithHeartbeat(userId, batchId, claimToken, () =>
    runProviderStep(userId, STEP_OF[action], targets),
  );
  const done = await commitChunk(userId, batchId, action, outcomes, claimToken);
  if (explicit && (action === "trash" || action === "archive")) {
    // Trash counts as ARCHIVED, as on the single routes: the mail left the inbox.
    noteEmailOutcomes(userId, done, "ARCHIVED");
  }
  return outcomes;
}
