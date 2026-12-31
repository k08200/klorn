/**
 * One chunk of a mail action, and what it leaves behind in Klorn
 * (docs/design/mail-cleanup-actions.md, PR2). Shared by the inline run
 * (mail-actions.ts), the background drain (mail-action-drain.ts), undo, and a
 * sender block's arrival moves (sender-block-batch.ts).
 *
 *   - Every chunk runs reserve (PENDING → IN_FLIGHT) → provider step → commit
 *     (IN_FLIGHT → DONE / FAILED, with the local projection, in one transaction).
 *     Who may reserve and commit is the chunk's claim: the claim on its RUNNING
 *     batch (inline runs and the drain), or, for a sender block's arrival move,
 *     the claim on its one item, whose batch is never RUNNING (arrivals of one
 *     block and day share it and must not wait on each other).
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
import { dropKeptOfDeleted } from "./kept-rows.js";
import {
  assertActionClaim,
  LEAVES_INBOX,
  type LedgerTarget,
  type MailAction,
  outcomeData,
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

/** Who may reserve and commit a chunk's items, and how that right is kept fresh. */
interface ChunkClaim {
  /**
   * In the reserve transaction: the targets PENDING → IN_FLIGHT, or throw. An
   * item claim knows its one target already and ignores the argument.
   */
  reserve(db: Prisma.TransactionClient, targets: readonly LedgerTarget[]): Promise<void>;
  /** In the commit transaction: the outcomes onto the IN_FLIGHT items, or throw. */
  settle(db: Prisma.TransactionClient, outcomes: ReadonlyMap<string, RunOutcome>): Promise<void>;
  /** Last in the commit transaction, after the local projection. */
  finish?(db: Prisma.TransactionClient, outcomes: ReadonlyMap<string, RunOutcome>): Promise<void>;
  /** Called while the provider step runs; throws when the claim was lost. */
  renew(): Promise<void>;
  ids: { userId: string; batchId: string };
}

/** The claim on a RUNNING batch (inline runs and the drain): exactly as before item claims. */
function batchClaim(userId: string, batchId: string, claimToken: string): ChunkClaim {
  return {
    async reserve(db, targets) {
      await assertActionClaim(db, userId, batchId, claimToken);
      const reserved = await db.mailActionItem.updateMany({
        where: {
          userId,
          batchId,
          emailId: { in: targets.map((t) => t.emailId) },
          status: "PENDING",
        },
        data: { status: "IN_FLIGHT" },
      });
      if (reserved.count !== targets.length) {
        throw new Error("Mail action item was already reserved");
      }
    },
    async settle(db, outcomes) {
      await assertActionClaim(db, userId, batchId, claimToken);
      await settleItems(userId, batchId, outcomes, "DONE", "FAILED", db);
    },
    renew: () => assertActionClaim(prisma, userId, batchId, claimToken),
    ids: { userId, batchId },
  };
}

/**
 * A sender block's arrival move: one item of a batch that is never RUNNING.
 * The item itself is the claim: compare-and-set on its status at reserve, at
 * commit and at every renewal (renewal moves its updatedAt, which is what the
 * retry sweep's stale window reads).
 */
export interface ItemClaim {
  itemId: string;
  /**
   * Runs last in the commit transaction (the block batch's counters, the
   * block's credit): those rows are shared by every arrival of the block, so
   * their locks are taken after the local projection and held only to commit.
   */
  afterSettle?: (db: Prisma.TransactionClient, outcome: RunOutcome) => Promise<void>;
}

/**
 * The status an item is reserved from: PENDING (never dispatched) or FAILED (a
 * retry). A FAILED item keeps its failure code while in flight, so a recovery
 * knows it is still counted as a failure.
 */
export type ReserveFrom = "PENDING" | "FAILED";

/** `from` is null for a recovery, which never reserves. */
function itemClaim(
  userId: string,
  batchId: string,
  target: LedgerTarget,
  claim: ItemClaim,
  from: ReserveFrom | null,
): ChunkClaim {
  const item = { id: claim.itemId, userId };
  return {
    async reserve(db) {
      if (!from) throw new Error("A recovered mail action item is never reserved again");
      const reserved = await db.mailActionItem.updateMany({
        where: { ...item, status: from },
        data: { status: "IN_FLIGHT" },
      });
      if (reserved.count !== 1) throw new Error("Mail action item was already reserved");
    },
    async settle(db, outcomes) {
      const outcome = outcomes.get(target.emailId);
      // No outcome: leave it in flight for a recovery to read back, never guess.
      if (!outcome) throw new Error("Mail action item has no outcome");
      const settled = await db.mailActionItem.updateMany({
        where: { ...item, status: "IN_FLIGHT" },
        data: outcomeData(outcome, "DONE", "FAILED"),
      });
      if (settled.count !== 1) throw new Error("Mail action item claim was lost");
    },
    async finish(db, outcomes) {
      const outcome = outcomes.get(target.emailId);
      if (outcome) await claim.afterSettle?.(db, outcome);
    },
    async renew() {
      const renewed = await prisma.mailActionItem.updateMany({
        where: { ...item, status: "IN_FLIGHT" },
        data: { updatedAt: new Date() },
      });
      if (renewed.count !== 1) throw new Error("Mail action item claim was lost");
    },
    ids: { userId, batchId },
  };
}

async function commitChunk(
  claim: ChunkClaim,
  action: MailAction,
  outcomes: ReadonlyMap<string, RunOutcome>,
): Promise<string[]> {
  const done = [...outcomes].filter(([, outcome]) => outcome.ok).map(([id]) => id);
  await prisma.$transaction(async (db) => {
    await claim.settle(db, outcomes);
    await applyLocal(db, claim.ids.userId, action, done);
    await claim.finish?.(db, outcomes);
  }, INTERACTIVE_TX_OPTIONS);
  if (action === "trash" || action === "spam") {
    await dropKeptOfDeleted(claim.ids.userId, done, claim.ids.batchId);
  }
  return done;
}

/** A long provider chunk can outlive the stale window. Keep its claim fresh while it runs. */
async function runWithHeartbeat(
  claim: ChunkClaim,
  work: () => Promise<Map<string, RunOutcome>>,
): Promise<Map<string, RunOutcome>> {
  let stopped = false;
  let timer: NodeJS.Timeout;
  const renew = async () => {
    try {
      await claim.renew();
    } catch (err) {
      logDbFailure("[MAIL-ACTIONS] could not renew claim", err, { ids: claim.ids });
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

/** Reserve, run at the providers, then record and apply locally in one transaction. */
async function runClaimed(
  claim: ChunkClaim,
  action: MailAction,
  targets: readonly LedgerTarget[],
): Promise<{ outcomes: Map<string, RunOutcome>; done: string[] }> {
  await prisma.$transaction((db) => claim.reserve(db, targets), INTERACTIVE_TX_OPTIONS);
  const outcomes = await runWithHeartbeat(claim, () =>
    runProviderStep(claim.ids.userId, STEP_OF[action], targets),
  );
  const done = await commitChunk(claim, action, outcomes);
  return { outcomes, done };
}

export async function recoverChunk(
  userId: string,
  batchId: string,
  action: MailAction,
  targets: readonly RecoveryTarget[],
  claimToken: string,
): Promise<void> {
  const outcomes = await reconcileAction(userId, action, targets);
  await commitChunk(batchClaim(userId, batchId, claimToken), action, outcomes);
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
  const claim = batchClaim(userId, batchId, claimToken);
  const { outcomes, done } = await runClaimed(claim, action, targets);
  if (explicit && (action === "trash" || action === "archive")) {
    // Trash counts as ARCHIVED, as on the single routes: the mail left the inbox.
    noteEmailOutcomes(userId, done, "ARCHIVED");
  }
  return outcomes;
}

function outcomeOf(outcomes: ReadonlyMap<string, RunOutcome>, target: LedgerTarget): RunOutcome {
  const outcome = outcomes.get(target.emailId);
  // Unreachable once committed: settle refuses an item with no outcome.
  if (!outcome) throw new Error("Mail action item has no outcome");
  return outcome;
}

/** Move one claimed item at its provider, record it, and apply it locally. */
export async function runClaimedItem(
  userId: string,
  batchId: string,
  action: MailAction,
  target: LedgerTarget,
  claim: ItemClaim & { from: ReserveFrom },
): Promise<RunOutcome> {
  const chunk = itemClaim(userId, batchId, target, claim, claim.from);
  const { outcomes } = await runClaimed(chunk, action, [target]);
  return outcomeOf(outcomes, target);
}

/**
 * An item left IN_FLIGHT (its run died between reserve and commit): read its
 * outcome back from the provider and record that. Never sends the move again.
 * The caller already holds the item (the retry sweep's claim).
 */
export async function recoverClaimedItem(
  userId: string,
  batchId: string,
  action: MailAction,
  target: RecoveryTarget,
  claim: ItemClaim,
): Promise<RunOutcome> {
  const outcomes = await reconcileAction(userId, action, [target]);
  await commitChunk(itemClaim(userId, batchId, target, claim, null), action, outcomes);
  return outcomeOf(outcomes, target);
}
