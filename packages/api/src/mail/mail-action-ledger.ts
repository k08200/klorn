/**
 * The mail action ledger (docs/design/mail-cleanup-actions.md, PR2): one
 * MailActionBatch per action as asked for, one MailActionItem per mail. Every
 * read and write is scoped by the owner. Items are kept 30 days (Trash's own
 * window, which is also how long an undo can work): each new batch sweeps the
 * user's expired ones, and log-retention.ts sweeps everyone's.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { captureDbFailure } from "../report-db-failure.js";
import type { RunOutcome, RunTarget } from "./mail-action-runners.js";

export const MAIL_ACTIONS = ["trash", "archive", "spam", "not_spam"] as const;
export type MailAction = (typeof MAIL_ACTIONS)[number];
export const MAIL_ACTION_SOURCES = ["UI", "CHAT", "TELEGRAM", "MAC", "AUTOMATION"] as const;
export type MailActionSource = (typeof MAIL_ACTION_SOURCES)[number];

export const MAIL_ACTION_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
export const MAIL_ACTION_RETENTION_MS = MAIL_ACTION_RETENTION_DAYS * DAY_MS;

/** Actions after which the mail is out of the inbox (its row leaves Klorn). */
export const LEAVES_INBOX: ReadonlySet<MailAction> = new Set(["trash", "archive", "spam"]);

/** Items whose mail is where the action moved it: what an undo would try to bring back. */
export const UNDO_ITEM_STATUSES = ["DONE", "UNDO_FAILED"];

/** A background-sized action while another of the user's background batches runs. */
export class MailActionBusyError extends Error {
  readonly code = "BATCH_RUNNING";
  constructor() {
    super("A clean-up of this user is still running");
    this.name = "MailActionBusyError";
  }
}

/** The action failed before any batch was written: nothing ran, so a plan can be given back. */
export class MailActionNotStartedError extends Error {
  constructor(readonly cause: unknown) {
    super("The mail action failed before it started");
    this.name = "MailActionNotStartedError";
  }
}

/** An unused plan outlives its 15-minute expiry by this much, then goes. */
const UNUSED_PLAN_GRACE_MS = DAY_MS;

export interface LedgerTarget extends RunTarget {
  priorTier: string | null;
}

/** What an AUTOMATION item keeps of a mail whose row is gone. Never a body or snippet. */
export interface TidiedNote {
  reason: string;
  senderAddress: string;
  senderName: string | null;
  subject: string;
}

export interface NewBatch {
  userId: string;
  action: MailAction;
  source: MailActionSource;
  planId?: string | null;
  targets: readonly LedgerTarget[];
  /** The caller runs it now: claimed from the start, so a resume never runs it twice. */
  claimToken: string | null;
  /** Source AUTOMATION only: written on every item of the batch. */
  tidied?: TidiedNote;
}

/** Write the batch and its items (all PENDING). Sweeps the user's expired items first. */
export async function createBatch(input: NewBatch, now = new Date()): Promise<string> {
  await sweepExpired(input.userId, now);
  const batch = await prisma.mailActionBatch.create({
    data: {
      userId: input.userId,
      action: input.action,
      source: input.source,
      planId: input.planId ?? null,
      requested: input.targets.length,
      undoExpiresAt: new Date(now.getTime() + MAIL_ACTION_RETENTION_MS),
      claimedAt: input.claimToken ? now : null,
      claimToken: input.claimToken,
      items: {
        createMany: {
          data: input.targets.map((target) => ({
            userId: input.userId,
            emailId: target.emailId,
            providerMessageId: target.providerMessageId,
            linkedInboxAccountId: target.linkedInboxAccountId,
            provider: target.provider,
            priorTier: target.priorTier,
            ...input.tidied,
          })),
        },
      },
    },
    select: { id: true },
  });
  return batch.id;
}

/** Fail-soft: an old item left behind is swept by log-retention.ts. */
async function sweepExpired(userId: string, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - MAIL_ACTION_RETENTION_MS);
  try {
    await prisma.mailActionItem.deleteMany({ where: { userId, createdAt: { lt: cutoff } } });
    await prisma.mailActionBatch.deleteMany({ where: { userId, createdAt: { lt: cutoff } } });
    await prisma.mailActionPlan.deleteMany({
      where: {
        userId,
        OR: [
          { createdAt: { lt: cutoff } },
          { consumedAt: null, expiresAt: { lt: new Date(now.getTime() - UNUSED_PLAN_GRACE_MS) } },
        ],
      },
    });
  } catch (err) {
    captureDbFailure("[MAIL-ACTIONS] expired ledger sweep failed", err, {
      tags: { scope: "mail-actions.sweep" },
      extra: { userId },
    });
  }
}

/** The item columns one run outcome writes. */
export function outcomeData(
  outcome: RunOutcome,
  okStatus: "DONE" | "UNDONE",
  failStatus: "FAILED" | "UNDO_FAILED",
): Prisma.MailActionItemUpdateManyMutationInput {
  return outcome.ok
    ? {
        status: okStatus,
        failureCode: null,
        restoredMessageId: outcome.restoredMessageId ?? null,
      }
    : { status: failStatus, failureCode: outcome.code };
}

/** Record the outcome of a run: one write per (status, code) group. */
export async function settleItems(
  userId: string,
  batchId: string,
  outcomes: ReadonlyMap<string, RunOutcome>,
  okStatus: "DONE" | "UNDONE",
  failStatus: "FAILED" | "UNDO_FAILED",
  db: Prisma.TransactionClient = prisma,
): Promise<void> {
  const groups = new Map<
    string,
    { data: Prisma.MailActionItemUpdateManyMutationInput; ids: string[] }
  >();
  for (const [emailId, outcome] of outcomes) {
    const key = outcome.ok ? `ok:${outcome.restoredMessageId ?? ""}` : `fail:${outcome.code}`;
    const data = outcomeData(outcome, okStatus, failStatus);
    groups.set(key, { data, ids: [...(groups.get(key)?.ids ?? []), emailId] });
  }
  for (const { data, ids } of groups.values()) {
    await db.mailActionItem.updateMany({
      where: {
        userId,
        batchId,
        emailId: { in: ids },
        ...(okStatus === "DONE" ? { status: "IN_FLIGHT" } : {}),
      },
      data,
    });
  }
}

export type BatchStatus = "RUNNING" | "DONE" | "PARTIAL" | "FAILED" | "UNDONE";

/** Count the batch's items and set its status from them. */
export async function finishBatch(
  userId: string,
  batchId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<void> {
  const counts = await db.mailActionItem.groupBy({
    by: ["status"],
    where: { userId, batchId },
    _count: { _all: true },
  });
  const count = (status: string) => counts.find((row) => row.status === status)?._count._all ?? 0;
  const succeeded = count("DONE");
  const failed = count("FAILED");
  const pending = count("PENDING") + count("IN_FLIGHT");
  const status: BatchStatus =
    pending > 0 ? "RUNNING" : failed === 0 ? "DONE" : succeeded === 0 ? "FAILED" : "PARTIAL";
  await db.mailActionBatch.updateMany({
    where: { id: batchId, userId },
    data: {
      succeeded,
      failed,
      status,
      ...(pending > 0 ? {} : { claimedAt: null, claimToken: null }),
    },
  });
}

/** Lock the batch row before writing its items and renew the owner's claim. */
export async function assertActionClaim(
  db: Prisma.TransactionClient,
  userId: string,
  batchId: string,
  claimToken: string,
): Promise<void> {
  const result = await db.mailActionBatch.updateMany({
    where: { userId, id: batchId, status: "RUNNING", claimToken },
    data: { claimedAt: new Date() },
  });
  if (result.count !== 1) throw new Error("Mail action batch claim was lost");
}

/**
 * Of these provider message ids, the ones a live action took out of the inbox
 * in the last 30 days (not undone). The spam-lane sweep skips them so a mail the
 * user archived, trashed or reported is not read back in (design §5).
 */
export async function suppressedProviderIds(
  userId: string,
  providerMessageIds: readonly string[],
  now = new Date(),
): Promise<Set<string>> {
  if (providerMessageIds.length === 0) return new Set();
  const rows = await prisma.mailActionItem.findMany({
    where: {
      userId,
      providerMessageId: { in: [...providerMessageIds] },
      status: "DONE",
      createdAt: { gte: new Date(now.getTime() - MAIL_ACTION_RETENTION_MS) },
      batch: { action: { in: [...LEAVES_INBOX] }, undoneAt: null },
    },
    select: { providerMessageId: true },
  });
  return new Set(rows.map((row) => row.providerMessageId));
}
