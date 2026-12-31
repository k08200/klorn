/**
 * The mail cleanup action service (docs/design/mail-cleanup-actions.md, PR2,
 * design §1): trash | archive | spam | not_spam over the caller's own mail. One
 * path for every surface; the routes and, later, chat and the Mac app call it.
 *
 *   - Each mail is acted on in its row's stored account (`linkedInboxAccountId`),
 *     never the primary by assumption. Ids that are not the caller's mail are not
 *     acted on and come back as NOT_FOUND (never a hint they exist elsewhere).
 *   - Every action is a ledger batch with one item per mail (mail-action-ledger.ts),
 *     so it can be undone (mail-action-undo.ts), listed as "recently cleaned", and
 *     suppressed in the spam lane. The batch status is what ran; ids that were
 *     not run (NOT_FOUND, CHANGED) are reported in `failed` only.
 *   - A plan's pinned mails are re-checked when it runs: one starred since the
 *     dry run (unless the plan included starred mail) or no longer on the side of
 *     the spam folder the action needs is skipped as CHANGED.
 *   - More than INLINE_LIMIT mails run in the background (mail-action-drain.ts);
 *     one background batch per user at a time.
 */

import { randomUUID } from "node:crypto";
import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import { track } from "../handover/running-work.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import { INLINE_LIMIT, runChunk } from "./mail-action-apply.js";
import { drainBatch } from "./mail-action-drain.js";
import {
  assertActionClaim,
  createBatch,
  finishBatch,
  type LedgerTarget,
  type MailAction,
  MailActionBusyError,
  MailActionNotStartedError,
  type MailActionSource,
  type TidiedNote,
} from "./mail-action-ledger.js";
import type { RunOutcome } from "./mail-action-runners.js";

export { drainBatch, resumeStaleBatches } from "./mail-action-drain.js";
export { MailActionBusyError, MailActionNotStartedError };

export interface ExecuteInput {
  userId: string;
  action: MailAction;
  source: MailActionSource;
  /** EmailMessage ids; only the caller's own rows are acted on. */
  emailIds: readonly string[];
  /** True when the user picked these mails one by one (stamps the learning ledger). */
  explicit: boolean;
  planId?: string | null;
  /** Set for a plan: re-check its pinned mails against the selector's own rules. */
  planGuard?: { includeStarred: boolean };
  /** Source AUTOMATION: what the ledger keeps of the one mail moved. */
  tidied?: TidiedNote;
}

export interface ActionFailure {
  id: string;
  code: string;
}

export interface ExecuteResult {
  /** null when nothing was the caller's mail: no batch is written. */
  batchId: string | null;
  status: "RUNNING" | "DONE" | "PARTIAL" | "FAILED";
  requested: number;
  succeeded: number;
  failed: ActionFailure[];
}

interface TargetRow extends LedgerTarget {
  isStarred: boolean;
  labels: string[];
}

/** The caller's own rows for these ids, as ledger targets (ids of other users match nothing). */
async function loadTargets(userId: string, emailIds: readonly string[]): Promise<TargetRow[]> {
  if (emailIds.length === 0) return [];
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: [...emailIds] } },
    select: { id: true, gmailId: true, linkedInboxAccountId: true, isStarred: true, labels: true },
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
    isStarred: row.isStarred === true,
    labels: row.labels ?? [],
  }));
}

/** Still what the plan selected: the selector's starred and spam-folder rules, re-applied. */
function stillMatches(row: TargetRow, action: MailAction, guard: ExecuteInput["planGuard"]) {
  if (!guard) return true;
  if (!guard.includeStarred && row.isStarred) return false;
  const inSpam = row.labels.includes("SPAM");
  return action === "not_spam" ? inSpam : !inSpam;
}

function toLedger({ isStarred: _s, labels: _l, ...target }: TargetRow): LedgerTarget {
  return target;
}

function failuresOf(outcomes: ReadonlyMap<string, RunOutcome>): ActionFailure[] {
  return [...outcomes].flatMap(([id, outcome]) => (outcome.ok ? [] : [{ id, code: outcome.code }]));
}

/** One background batch at a time; a small inline run never blocks. */
export async function hasBackgroundRun(userId: string): Promise<boolean> {
  const running = await prisma.mailActionBatch.count({
    where: { userId, status: "RUNNING", requested: { gt: INLINE_LIMIT } },
  });
  return running > 0;
}

/**
 * Refuses a background batch while the user already has one running. The partial
 * unique index "MailActionBatch_one_background_run" closes the race between two
 * requests that both pass this check (createBackgroundBatch).
 */
async function assertNoRunningBatch(userId: string): Promise<void> {
  if (await hasBackgroundRun(userId)) throw new MailActionBusyError();
}

const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === "P2002";

/** The batch row and its items, before anything runs. A lost race for the one background run is busy. */
async function writeBatch(input: ExecuteInput, targets: LedgerTarget[], claimToken: string | null) {
  try {
    if (!claimToken) await assertNoRunningBatch(input.userId);
    return await createBatch({
      userId: input.userId,
      action: input.action,
      source: input.source,
      planId: input.planId,
      targets,
      claimToken,
      ...(input.tidied ? { tidied: input.tidied } : {}),
    });
  } catch (err) {
    if (err instanceof MailActionBusyError || isUniqueViolation(err))
      throw new MailActionBusyError();
    throw new MailActionNotStartedError(err);
  }
}

async function loadTargetsOrNotStarted(input: ExecuteInput): Promise<TargetRow[]> {
  try {
    return await loadTargets(input.userId, input.emailIds);
  } catch (err) {
    throw new MailActionNotStartedError(err);
  }
}

/**
 * Act on these mails. Throws MailActionBusyError for a background-sized action
 * while another of the user's background batches still runs, and
 * MailActionNotStartedError when it failed before any batch was written.
 */
export async function executeMailAction(input: ExecuteInput): Promise<ExecuteResult> {
  const rows = await loadTargetsOrNotStarted(input);
  const found = new Set(rows.map((row) => row.emailId));
  const skipped: ActionFailure[] = [
    ...input.emailIds.filter((id) => !found.has(id)).map((id) => ({ id, code: "NOT_FOUND" })),
    ...rows
      .filter((row) => !stillMatches(row, input.action, input.planGuard))
      .map((row) => ({ id: row.emailId, code: "CHANGED" })),
  ];
  const targets = rows
    .filter((row) => stillMatches(row, input.action, input.planGuard))
    .map(toLedger);
  if (targets.length === 0) {
    return { batchId: null, status: "FAILED", requested: 0, succeeded: 0, failed: skipped };
  }

  const claimToken = targets.length <= INLINE_LIMIT ? randomUUID() : null;
  const batchId = await writeBatch(input, targets, claimToken);
  const running = {
    batchId,
    status: "RUNNING" as const,
    requested: targets.length,
    succeeded: 0,
    failed: skipped,
  };
  if (!claimToken) {
    void track("mail-action", drainBatch(input.userId, batchId), "request");
    return running;
  }
  let outcomes: Map<string, RunOutcome>;
  try {
    outcomes = await runChunk(
      input.userId,
      batchId,
      input.action,
      targets,
      input.explicit,
      claimToken,
    );
    await prisma.$transaction(async (db) => {
      await assertActionClaim(db, input.userId, batchId, claimToken);
      await finishBatch(input.userId, batchId, db);
    }, INTERACTIVE_TX_OPTIONS);
  } catch (err) {
    // The request was accepted and may already have changed the mailbox.
    // Return its existing batch id so the client can wait for recovery.
    const ids = { userId: input.userId, batchId };
    logDbFailure("[MAIL-ACTIONS] inline action awaiting recovery", err, { level: "error", ids });
    captureDbFailure("[MAIL-ACTIONS] inline action awaiting recovery", err, {
      tags: { scope: "mail-actions.inline" },
      extra: ids,
    });
    return running;
  }
  const providerFailed = failuresOf(outcomes);
  const succeeded = targets.length - providerFailed.length;
  return {
    batchId,
    status: providerFailed.length === 0 ? "DONE" : succeeded === 0 ? "FAILED" : "PARTIAL",
    requested: targets.length,
    succeeded,
    failed: [...providerFailed, ...skipped],
  };
}
