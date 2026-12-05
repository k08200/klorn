/**
 * Sender block enforcement (docs/design/mail-cleanup-actions.md, PR4, design §4).
 * Neither Google (no gmail.settings.basic) nor Microsoft (no
 * MailboxSettings.ReadWrite) lets Klorn write a filter, so a block is enforced
 * here, when mail arrives: the shared persist path (judge/email-firewall.ts,
 * every provider) calls `enforceSenderBlockOnArrival` once the judge settled a
 * NEW row.
 *
 *   - The mail is moved at its provider (Spam, Trash or Archive, the block's
 *     mode) in its row's stored account, through the action service's own chunk
 *     runner, so its row leaves Klorn and its attention item closes as for any
 *     clean-up. Nothing is stamped on the learning ledger.
 *   - Every move is an item of the block's arrival batch for that UTC day
 *     (source BLOCK), written before the provider call: undo restores it like
 *     any clean-up, and the spam-lane sweep never reads it back in.
 *   - Never twice: a provider id the ledger already holds (acted on, or
 *     restored by an undo) is left alone.
 *   - Left where it is (decided for PR4): starred mail, mail already out of the
 *     inbox, and a sender whose own pin is a lane other than Silent: a star or
 *     an exact-address pin is the user's later, more specific word, the same
 *     precedence the judge gives an exact pin over a domain pin. The block's
 *     SILENT pin still keeps such mail from ringing unless that pin says
 *     otherwise.
 *   - A failed move logs its fixed code only and is retried on a later
 *     scheduler tick (mail/sender-block-retry.ts).
 * The batch is never RUNNING, so no background drain or resume ever runs it.
 */

import { senderBlockOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { senderEmail } from "../notify/notification-format.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { logFailureFacts } from "../report-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import { runChunk } from "./mail-action-apply.js";
import {
  type LedgerTarget,
  MAIL_ACTION_RETENTION_MS,
  type MailAction,
} from "./mail-action-ledger.js";
import { pinnedTierFromRules } from "./pin-match.js";
import {
  ACTION_OF_MODE,
  type BlockLike,
  domainOf,
  isSenderBlockMode,
  matchingBlock,
  utcDayKey,
} from "./sender-block-match.js";

export const BLOCK_BATCH_SOURCE = "BLOCK";

export interface ArrivedMail {
  emailId: string;
  providerMessageId: string;
  from: string;
  labels: readonly string[];
  isStarred: boolean;
  linkedInboxAccountId: string | null;
}

export type EnforceOutcome = "off" | "not_blocked" | "exempt" | "seen" | "moved" | "failed";

type BlockRow = BlockLike & { id: string; mode: string };

const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === "P2002";

/** The user's block for this sender's mail in this account, or null. */
export async function senderBlockFor(
  userId: string,
  address: string,
  accountId: string | null,
): Promise<BlockRow | null> {
  const blocks = await prisma.senderBlock.findMany({
    where: {
      userId,
      OR: [
        { scope: "SENDER", value: address },
        { scope: "DOMAIN", value: domainOf(address) },
      ],
    },
    select: { id: true, scope: true, value: true, mode: true, linkedInboxAccountId: true },
  });
  return matchingBlock(blocks, address, accountId);
}

/** Why a blocked sender's mail stays where it is, or null to move it. */
export async function senderBlockExemption(
  userId: string,
  mail: { isStarred: boolean; labels: readonly string[] },
  address: string,
): Promise<string | null> {
  if (mail.isStarred) return "STARRED";
  if (mail.labels.includes("SPAM") || mail.labels.includes("TRASH")) return "NOT_IN_INBOX";
  const rules = await prisma.emailRule.findMany({
    where: { userId, isActive: true, actionType: "PIN_TIER" },
    select: { conditions: true, actionValue: true },
    orderBy: { updatedAt: "desc" },
  });
  const pinned = pinnedTierFromRules(rules, address);
  return pinned && pinned !== "SILENT" ? "PINNED" : null;
}

/** A provider id the ledger already acted on, or that an undo restored, is never moved again. */
async function seenInLedger(userId: string, providerMessageId: string): Promise<boolean> {
  const seen = await prisma.mailActionItem.count({
    where: {
      userId,
      OR: [{ providerMessageId }, { restoredMessageId: providerMessageId }],
    },
    take: 1,
  });
  return seen > 0;
}

/** A stale linked id resolves to GOOGLE, whose not-connected answer fails the item (as PR2). */
async function providerOf(userId: string, accountId: string | null): Promise<InboxProviderName> {
  if (!accountId) return "GOOGLE";
  const account = await prisma.linkedInboxAccount.findFirst({
    where: { id: accountId, userId },
    select: { provider: true },
  });
  return (account?.provider as InboxProviderName | undefined) ?? "GOOGLE";
}

/** The block's arrival batch for this action and UTC day, made on first use. */
async function dayBatchId(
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

/**
 * Counts and status of an arrival batch, from its items. Never RUNNING: a move
 * in flight is not counted. Only while attached (an undo clears dayKey and owns
 * the status from then on).
 */
export async function settleBlockBatch(userId: string, batchId: string): Promise<void> {
  const counts = await prisma.mailActionItem.groupBy({
    by: ["status"],
    where: { userId, batchId },
    _count: { _all: true },
  });
  const count = (status: string) => counts.find((row) => row.status === status)?._count._all ?? 0;
  const requested = counts.reduce((sum, row) => sum + row._count._all, 0);
  const succeeded = count("DONE");
  const failed = count("FAILED");
  const status = failed === 0 ? "DONE" : succeeded === 0 ? "FAILED" : "PARTIAL";
  await prisma.mailActionBatch.updateMany({
    where: { id: batchId, userId, dayKey: { not: null } },
    data: { requested, succeeded, failed, status },
  });
}

/** Move one recorded item at its provider and settle it; true when it moved. */
export async function moveRecorded(
  userId: string,
  blockId: string,
  batchId: string,
  action: MailAction,
  target: LedgerTarget,
  now: Date,
): Promise<boolean> {
  const outcomes = await runChunk(userId, batchId, action, [target], false);
  await settleBlockBatch(userId, batchId);
  const outcome = outcomes.get(target.emailId);
  if (outcome?.ok) {
    await prisma.senderBlock.updateMany({
      where: { id: blockId, userId },
      data: { appliedCount: { increment: 1 }, lastAppliedAt: now },
    });
    return true;
  }
  logFailureFacts(
    "[SENDER-BLOCK] move failed; retried on a later tick",
    `code=${outcome?.code ?? "NO_OUTCOME"}`,
    { ids: { userId, batchId, emailId: target.emailId } },
  );
  return false;
}

async function enforce(
  userId: string,
  mail: ArrivedMail,
  tier: string | null,
  now: Date,
): Promise<EnforceOutcome> {
  const address = senderEmail(mail.from);
  if (!address) return "not_blocked";
  const block = await senderBlockFor(userId, address, mail.linkedInboxAccountId);
  if (!block || !isSenderBlockMode(block.mode)) return "not_blocked";
  if (await senderBlockExemption(userId, mail, address)) return "exempt";
  if (await seenInLedger(userId, mail.providerMessageId)) return "seen";
  const action = ACTION_OF_MODE[block.mode];
  const target: LedgerTarget = {
    emailId: mail.emailId,
    providerMessageId: mail.providerMessageId,
    linkedInboxAccountId: mail.linkedInboxAccountId,
    provider: await providerOf(userId, mail.linkedInboxAccountId),
    priorTier: tier,
  };
  const batchId = await dayBatchId(userId, block.id, action, now);
  // Written before the provider call: a crash in between leaves a PENDING item
  // the retry sweep picks up, never a moved mail the ledger does not know.
  await prisma.mailActionItem.create({ data: { batchId, userId, ...target } });
  return (await moveRecorded(userId, block.id, batchId, action, target, now)) ? "moved" : "failed";
}

/**
 * Called once the judge settled a NEW mail (its `tier`, or null when the judge
 * failed). A no-op, with no query at all, while the feature is not open to the
 * user. Never throws.
 */
export async function enforceSenderBlockOnArrival(
  userId: string,
  mail: ArrivedMail,
  tier: string | null,
  now = new Date(),
): Promise<EnforceOutcome> {
  if (!senderBlockOpenTo(userId)) return "off";
  try {
    return await enforce(userId, mail, tier, now);
  } catch (err) {
    logDbFailure("[SENDER-BLOCK] arrival check failed", err, {
      ids: { userId, emailId: mail.emailId },
    });
    captureDbFailure("[SENDER-BLOCK] arrival check failed", err, {
      tags: { scope: "sender-block.arrival" },
      extra: { userId, emailId: mail.emailId },
    });
    return "failed";
  }
}

/**
 * A matcher for the spam-lane sweep: true for mail of a sender the user
 * blocked, which the sweep then never reads in. Null when the feature is not
 * open to the user or there is no block. Fail-open: a failed read keeps the
 * sweep as it was.
 */
export async function blockedSenderMatcher(
  userId: string,
  accountId: string | null,
): Promise<((from: string) => boolean) | null> {
  if (!senderBlockOpenTo(userId)) return null;
  try {
    const blocks = await prisma.senderBlock.findMany({
      where: { userId },
      select: { scope: true, value: true, linkedInboxAccountId: true },
    });
    if (blocks.length === 0) return null;
    return (from) => {
      const address = senderEmail(from);
      return address !== "" && matchingBlock(blocks, address, accountId) !== null;
    };
  } catch (err) {
    logDbFailure("[SENDER-BLOCK] spam-lane block read failed", err, { ids: { userId } });
    return null;
  }
}
