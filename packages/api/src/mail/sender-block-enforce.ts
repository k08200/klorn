/**
 * Sender block enforcement (docs/design/mail-cleanup-actions.md, PR4, design §4).
 * Neither Google (no gmail.settings.basic) nor Microsoft (no
 * MailboxSettings.ReadWrite) lets Klorn write a filter, so a block is enforced
 * here, when mail arrives: the shared persist path (judge/email-firewall.ts,
 * every provider) calls `enforceSenderBlockOnArrival` once the judge settled a
 * NEW row.
 *
 *   - The mail is moved at its provider (Spam, Trash or Archive, the block's
 *     mode) in its row's stored account, through the action service's chunk
 *     runner with a claim on its own item (mail-action-apply.ts
 *     `runClaimedItem`), so its row leaves Klorn and its attention item closes
 *     as for any clean-up. Nothing is stamped on the learning ledger.
 *   - Every move is an item of the block's arrival batch for that UTC day
 *     (source BLOCK, mail/sender-block-batch.ts), written before the provider
 *     call: undo restores it like any clean-up, and the spam-lane sweep never
 *     reads it back in.
 *   - Never twice: a provider id the ledger already holds (acted on, or
 *     restored by an undo) is left alone.
 *   - Left where it is (decided for PR4): starred mail, mail already in spam
 *     or trash, and a sender whose own pin is a lane other than Silent: a star or
 *     an exact-address pin is the user's later, more specific word, the same
 *     precedence the judge gives an exact pin over a domain pin. The block's
 *     SILENT pin still keeps such mail from ringing unless that pin says
 *     otherwise.
 *   - A failed move logs its fixed code only and is retried on a later
 *     scheduler tick (mail/sender-block-retry.ts).
 */

import { senderBlockOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { senderEmail } from "../notify/notification-format.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import type { InboxProviderName } from "./inbox-credentials.js";
import type { LedgerTarget } from "./mail-action-ledger.js";
import { pinnedTierFromRules } from "./pin-match.js";
import { dayBatchId, moveRecorded } from "./sender-block-batch.js";
import {
  ACTION_OF_MODE,
  type BlockLike,
  domainOf,
  isSenderBlockMode,
  matchingBlock,
} from "./sender-block-match.js";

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
  if (mail.labels.includes("SPAM") || mail.labels.includes("TRASH")) return "SPAM_OR_TRASH";
  const rules = await prisma.emailRule.findMany({
    where: { userId, isActive: true, actionType: "PIN_TIER" },
    select: { conditions: true, actionValue: true },
    orderBy: { updatedAt: "desc" },
  });
  const pinned = pinnedTierFromRules(rules, address);
  return pinned && pinned !== "SILENT" ? "PINNED" : null;
}

/**
 * A provider id the ledger already acted on, or that an undo restored, is never
 * moved again. Provider ids are unique per user across accounts (EmailMessage's
 * own unique key), so no account filter is needed. Both columns are indexed.
 */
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
  // Written before the provider call, and reserved (IN_FLIGHT) by its own
  // compare-and-set: a crash before the call leaves a PENDING item the retry
  // sweep moves; one after it leaves an IN_FLIGHT item the sweep reads back from
  // the provider. Never a moved mail the ledger does not know.
  const item = await prisma.mailActionItem.create({
    data: { batchId, userId, ...target },
    select: { id: true },
  });
  const recorded = { userId, blockId: block.id, batchId, itemId: item.id, action, now };
  const moved = await moveRecorded({ ...recorded, countedAs: "NOTHING" }, target);
  return moved ? "moved" : "failed";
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
