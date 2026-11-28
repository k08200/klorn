/**
 * The mail cleanup action service (docs/design/mail-cleanup-actions.md, PR2,
 * design §1): trash | archive | spam | not_spam over the caller's own mail, and
 * the undo of a batch. One path for every surface; the routes and, later, chat
 * and the Mac app call it.
 *
 *   - Each mail is acted on in its row's stored account (`linkedInboxAccountId`),
 *     never the primary by assumption.
 *   - Every action is a ledger batch with one item per mail (mail-action-ledger.ts),
 *     so it can be undone, listed as "recently cleaned", and suppressed in the
 *     spam lane.
 *   - Mail that left the inbox (trash, archive, spam) leaves Klorn: its row goes
 *     and its attention items close, as the single routes do (left-inbox.ts).
 *     Not spam keeps the row and moves its labels back to the inbox.
 *   - The learning ledger is stamped only when the user picked the mails one by
 *     one (`explicit`), never for a selector: a sender-wide clean-up is not a
 *     reaction to each mail (judge/decision-label.ts rules).
 *   - More than INLINE_LIMIT mails run in the background in chunks (Render's 0.1
 *     CPU and request timeouts): the batch answers RUNNING and finishes on its
 *     own; a batch whose run died is picked up again (resumeStaleBatches).
 */

import { prisma } from "../db.js";
import { resolveAttentionForEmails } from "../judge/attention-resolve.js";
import { noteEmailOutcomes } from "../judge/user-outcome.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import {
  createBatch,
  finishBatch,
  LEAVES_INBOX,
  type LedgerTarget,
  type MailAction,
  type MailActionSource,
  settleItems,
} from "./mail-action-ledger.js";
import { type ProviderStep, type RunOutcome, runProviderStep } from "./mail-action-runners.js";

/** At most this many mails run inside the request; more run in the background. */
export const INLINE_LIMIT = 100;
/** A RUNNING batch untouched this long has lost its run; the next look resumes it. */
const STALE_CLAIM_MS = 5 * 60_000;

const STEP_OF: Record<MailAction, ProviderStep> = {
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

export interface ExecuteInput {
  userId: string;
  action: MailAction;
  source: MailActionSource;
  /** EmailMessage ids, already resolved for this user (by id) by the caller. */
  emailIds: readonly string[];
  /** True when the user picked these mails one by one (stamps the learning ledger). */
  explicit: boolean;
  planId?: string | null;
}

export interface ActionFailure {
  id: string;
  code: string;
}

export interface ExecuteResult {
  batchId: string;
  status: "RUNNING" | "DONE" | "PARTIAL" | "FAILED";
  requested: number;
  succeeded: number;
  failed: ActionFailure[];
}

/** The caller's own rows for these ids, as ledger targets (ids of other users match nothing). */
async function loadTargets(userId: string, emailIds: readonly string[]): Promise<LedgerTarget[]> {
  if (emailIds.length === 0) return [];
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: [...emailIds] } },
    select: { id: true, gmailId: true, linkedInboxAccountId: true },
  });
  const accountIds = [...new Set(rows.flatMap((row) => row.linkedInboxAccountId ?? []))];
  const [accounts, items] = await Promise.all([
    accountIds.length
      ? prisma.linkedInboxAccount.findMany({
          where: { userId, id: { in: accountIds } },
          select: { id: true, provider: true },
        })
      : Promise.resolve([]),
    prisma.attentionItem.findMany({
      where: { userId, source: "EMAIL", sourceId: { in: rows.map((row) => row.id) } },
      select: { sourceId: true, tier: true },
    }),
  ]);
  const providerOf = new Map(accounts.map((a) => [a.id, a.provider as InboxProviderName]));
  const tierOf = new Map(items.map((item) => [item.sourceId, item.tier]));
  return rows.map((row) => ({
    emailId: row.id,
    providerMessageId: row.gmailId,
    linkedInboxAccountId: row.linkedInboxAccountId,
    // A stale linked id resolves to GOOGLE, whose not-connected answer fails the item.
    provider: row.linkedInboxAccountId
      ? (providerOf.get(row.linkedInboxAccountId) ?? "GOOGLE")
      : "GOOGLE",
    priorTier: tierOf.get(row.id) ?? null,
  }));
}

/** Rows and attention items after the mails that went out. Fail-soft: the mail moved already. */
async function applyLocal(userId: string, action: MailAction, doneIds: string[]): Promise<void> {
  if (doneIds.length === 0) return;
  try {
    if (LEAVES_INBOX.has(action)) {
      await prisma.emailMessage.deleteMany({ where: { userId, id: { in: doneIds } } });
      await resolveAttentionForEmails(userId, doneIds);
    } else {
      await relabelRows(userId, doneIds, { add: "INBOX", remove: "SPAM" });
    }
  } catch (err) {
    logDbFailure("[MAIL-ACTIONS] local update after the provider failed", err, {
      level: "error",
      ids: { userId },
    });
    captureDbFailure("[MAIL-ACTIONS] local update after the provider failed", err, {
      tags: { scope: "mail-actions.local" },
      extra: { userId },
    });
  }
}

/** Move one label for each row (Not spam, and its undo): read, then write each row's new set. */
export async function relabelRows(
  userId: string,
  emailIds: readonly string[],
  change: { add: string; remove: string },
): Promise<void> {
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: [...emailIds] } },
    select: { id: true, labels: true },
  });
  for (const row of rows) {
    const labels = [
      ...row.labels.filter((l) => l !== change.remove && l !== change.add),
      change.add,
    ];
    await prisma.emailMessage.updateMany({ where: { userId, id: row.id }, data: { labels } });
  }
}

async function runChunk(
  userId: string,
  batchId: string,
  action: MailAction,
  targets: readonly LedgerTarget[],
  explicit: boolean,
): Promise<Map<string, RunOutcome>> {
  const outcomes = await runProviderStep(userId, STEP_OF[action], targets);
  await settleItems(userId, batchId, outcomes, "DONE", "FAILED");
  const done = [...outcomes].filter(([, outcome]) => outcome.ok).map(([id]) => id);
  await applyLocal(userId, action, done);
  if (explicit && (action === "trash" || action === "archive")) {
    // Trash counts as ARCHIVED, as on the single routes: the mail left the inbox.
    noteEmailOutcomes(userId, done, "ARCHIVED");
  }
  return outcomes;
}

function failuresOf(outcomes: ReadonlyMap<string, RunOutcome>): ActionFailure[] {
  return [...outcomes].flatMap(([id, outcome]) => (outcome.ok ? [] : [{ id, code: outcome.code }]));
}

/**
 * Act on these mails. Ids that are not the caller's own mail are not acted on
 * and come back as NOT_FOUND failures (never a hint that they exist elsewhere).
 */
export async function executeMailAction(input: ExecuteInput): Promise<ExecuteResult> {
  const targets = await loadTargets(input.userId, input.emailIds);
  const found = new Set(targets.map((target) => target.emailId));
  const missing = input.emailIds
    .filter((id) => !found.has(id))
    .map((id) => ({ id, code: "NOT_FOUND" }));
  const inline = targets.length <= INLINE_LIMIT;
  const batchId = await createBatch({ ...input, targets, claimed: inline });

  if (!inline) {
    void drainBatch(input.userId, batchId);
    return { batchId, status: "RUNNING", requested: targets.length, succeeded: 0, failed: missing };
  }
  const outcomes = await runChunk(input.userId, batchId, input.action, targets, input.explicit);
  await finishBatch(input.userId, batchId);
  const failed = [...failuresOf(outcomes), ...missing];
  const succeeded = targets.length - failuresOf(outcomes).length;
  return {
    batchId,
    status: failed.length === 0 ? "DONE" : succeeded === 0 ? "FAILED" : "PARTIAL",
    requested: targets.length,
    succeeded,
    failed,
  };
}

/** Take the batch's run: false when another run holds a fresh claim. */
async function claimBatch(userId: string, batchId: string, now = new Date()): Promise<boolean> {
  const claimed = await prisma.mailActionBatch.updateMany({
    where: {
      id: batchId,
      userId,
      status: "RUNNING",
      OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
    },
    data: { claimedAt: now },
  });
  return claimed.count === 1;
}

/** Run a background batch to the end, INLINE_LIMIT mails at a time. Never rejects. */
export async function drainBatch(userId: string, batchId: string): Promise<void> {
  try {
    if (!(await claimBatch(userId, batchId))) return;
    const batch = await prisma.mailActionBatch.findFirst({
      where: { id: batchId, userId },
      select: { action: true },
    });
    if (!batch) return;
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
      await runChunk(userId, batchId, batch.action as MailAction, targets, false);
      await prisma.mailActionBatch.updateMany({
        where: { id: batchId, userId },
        data: { claimedAt: new Date() },
      });
    }
    await finishBatch(userId, batchId);
  } catch (err) {
    logDbFailure("[MAIL-ACTIONS] background batch stopped", err, {
      level: "error",
      ids: { userId, batchId },
    });
    captureDbFailure("[MAIL-ACTIONS] background batch stopped", err, {
      tags: { scope: "mail-actions.drain" },
      extra: { userId, batchId },
    });
  }
}

/** Pick up this user's background batches whose run died (a restart). Fire-and-forget. */
export async function resumeStaleBatches(userId: string, now = new Date()): Promise<void> {
  const stale = await prisma.mailActionBatch.findMany({
    where: {
      userId,
      status: "RUNNING",
      OR: [{ claimedAt: null }, { claimedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } }],
    },
    select: { id: true },
    take: 5,
  });
  for (const batch of stale) void drainBatch(userId, batch.id);
}
