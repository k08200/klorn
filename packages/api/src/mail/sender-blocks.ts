/**
 * Sender blocks (docs/design/mail-cleanup-actions.md, PR4, design §4): preview,
 * create, list and remove. The routes call these (chat and the Mac app later).
 *
 *   - A block is written only from the user's own confirmation, and so is the
 *     PIN_TIER -> SILENT rule "Block: …" it writes in the same transaction
 *     (learning pollution: nothing automated writes a rank-0 pin, and nothing
 *     here touches an attention item's manual override). The pin replaces any
 *     other pin for exactly that address or domain, as every pin write does.
 *   - Apply to existing mail (decision 4) is a PR2 plan over `from` /
 *     `fromDomain` in every account, starred mail left out, run in the same
 *     request: more than 100 mails run in the background (RUNNING). Its batch
 *     carries the block's id, so unblock can restore it.
 *   - A domain block leaves out the mail of an address in that domain the user
 *     pinned to a lane other than Silent: the exact pin wins, as in the judge.
 *   - Unblock deletes the block and its own pin; `restoreMoved` undoes the
 *     block's batches in the background.
 *   - The user's own addresses (sign-in and every connected mailbox) and their
 *     domains cannot be blocked.
 */

import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import { track } from "../handover/running-work.js";
import { isNoReplySender } from "../judge/keyword-policy.js";
import { pinnedTierReason } from "../judge/tier-reason-strings.js";
import { senderEmail } from "../notify/notification-format.js";
import { logDbFailure } from "../report-db-failure.js";
import { runInBackground } from "./mail-action-drain.js";
import {
  type MailAction,
  MailActionBusyError,
  MailActionNotStartedError,
  type MailActionSource,
  UNDO_ITEM_STATUSES,
} from "./mail-action-ledger.js";
import {
  consumePlan,
  createPlan,
  linkPlanBatch,
  type MailSelector,
  releasePlan,
  resolveSelector,
} from "./mail-action-plan.js";
import { undoMailBatch } from "./mail-action-undo.js";
import { type ExecuteResult, executeMailAction } from "./mail-actions.js";
import { isNoReplyAddress } from "./outbound-message.js";
import { pinnedTierFromRules } from "./pin-match.js";
import { listTierPins, pinRuleIdsFor } from "./pin-rules.js";
import {
  ACTION_OF_MODE,
  type BlockRefusal,
  blockPinConditions,
  blockPinName,
  domainOf,
  normalizeBlockValue,
  type SenderBlockMode,
  type SenderBlockScope,
} from "./sender-block-match.js";
import { looksLikeCustomer } from "./today-customer-replies.js";

/** A user's blocks are capped: every one is a pin the judge reads for each mail. */
export const MAX_BLOCKS_PER_USER = 500;
/** Batches one unblock restores at most (a month of arrival batches and apply runs). */
const MAX_RESTORE_BATCHES = 40;

export type { BlockRefusal } from "./sender-block-match.js";

export interface SenderBlockWire {
  id: string;
  scope: SenderBlockScope;
  value: string;
  mode: SenderBlockMode;
  source: string;
  appliedCount: number;
  lastAppliedAt: string | null;
  createdAt: string;
  /** How many mails an unblock with `restoreMoved` would try to bring back (the list only). */
  restorable?: number;
}

const WIRE_SELECT = {
  id: true,
  scope: true,
  value: true,
  mode: true,
  source: true,
  appliedCount: true,
  lastAppliedAt: true,
  createdAt: true,
} as const;

type WireRow = {
  id: string;
  scope: string;
  value: string;
  mode: string;
  source: string;
  appliedCount: number;
  lastAppliedAt: Date | null;
  createdAt: Date;
};

function toWire(row: WireRow): SenderBlockWire {
  return {
    ...row,
    scope: row.scope as SenderBlockScope,
    mode: row.mode as SenderBlockMode,
    lastAppliedAt: row.lastAppliedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

type ValueResult = { ok: true; value: string } | { ok: false; refused: BlockRefusal };

/** The user's own addresses: the sign-in address and every connected mailbox. */
async function ownAddresses(userId: string): Promise<string[]> {
  const [user, accounts] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    prisma.linkedInboxAccount.findMany({ where: { userId }, select: { email: true } }),
  ]);
  return [user?.email, ...accounts.map((account) => account.email)].flatMap((address) =>
    address ? [address.trim().toLowerCase()] : [],
  );
}

async function isOwn(userId: string, scope: SenderBlockScope, value: string): Promise<boolean> {
  const own = await ownAddresses(userId);
  return scope === "SENDER" ? own.includes(value) : own.some((a) => domainOf(a) === value);
}

/** The sender address of one of the caller's mails; NOT_FOUND for another user's or a missing one. */
async function senderOfEmail(userId: string, emailId: string): Promise<ValueResult> {
  const row = await prisma.emailMessage.findFirst({
    where: { id: emailId, userId },
    select: { from: true },
  });
  if (!row) return { ok: false, refused: "NOT_FOUND" };
  const address = senderEmail(row.from);
  return address ? { ok: true, value: address } : { ok: false, refused: "INVALID_VALUE" };
}

/** What a block of this scope would store: given directly, or taken from one of the caller's mails. */
export async function blockValueFor(
  userId: string,
  scope: SenderBlockScope,
  input: { value?: string; emailId?: string },
): Promise<ValueResult> {
  let raw = input.value;
  if (input.emailId) {
    const sender = await senderOfEmail(userId, input.emailId);
    if (!sender.ok) return sender;
    raw = scope === "DOMAIN" ? domainOf(sender.value) : sender.value;
  }
  if (!raw) return { ok: false, refused: "INVALID_VALUE" };
  const normalized = normalizeBlockValue(scope, raw);
  if (!normalized.ok) return normalized;
  if (await isOwn(userId, scope, normalized.value)) return { ok: false, refused: "OWN_ADDRESS" };
  return normalized;
}

function selectorOf(scope: SenderBlockScope, value: string): MailSelector {
  return scope === "DOMAIN"
    ? { fromDomain: value, account: "all" }
    : { from: value, account: "all" };
}

/** Of a domain block's mails, drop those of an address the user pinned to a lane other than Silent. */
async function withoutPinnedSenders(userId: string, domain: string, ids: string[]) {
  if (ids.length === 0) return ids;
  const pinned = (await listTierPins(userId)).filter(
    (pin) => pin.scope === "sender" && domainOf(pin.value) === domain && pin.tier !== "SILENT",
  );
  if (pinned.length === 0) return ids;
  const exempt = await prisma.emailMessage.findMany({
    where: { userId, id: { in: ids }, fromAddress: { in: pinned.map((pin) => pin.value) } },
    select: { id: true },
  });
  const drop = new Set(exempt.map((row) => row.id));
  return ids.filter((id) => !drop.has(id));
}

/** The caller's mail a block would move now: newest first, at most 1000 (`truncated` past that). */
export async function blockExistingMail(
  userId: string,
  scope: SenderBlockScope,
  value: string,
  action: MailAction,
): Promise<{ ids: string[]; truncated: boolean }> {
  const resolved = await resolveSelector(userId, selectorOf(scope, value), action, new Date(), {
    truncate: true,
    // A domain block matches new mail by equality (sender-block-match.ts), so it
    // must not move the subdomains' existing mail either.
    exactDomain: true,
  });
  if (!resolved.ok) return { ids: [], truncated: false };
  const ids =
    scope === "DOMAIN" ? await withoutPinnedSenders(userId, value, resolved.ids) : resolved.ids;
  return { ids, truncated: resolved.truncated === true };
}

export interface BlockPreviewSide {
  value: string;
  count: number;
  truncated: boolean;
  /** The block that already covers it, if any. */
  blockId: string | null;
  /** The sender, or someone at the domain, looks like a customer: the sheet warns. */
  customer: boolean;
}

export interface BlockPreview {
  sender: BlockPreviewSide;
  /** Null when the domain cannot be blocked (a public mailbox domain, or the user's own). */
  domain: BlockPreviewSide | null;
  /** An address many kinds of mail share (noreply@…): the sheet warns. */
  sharedAddress: boolean;
}

/** Spam, Trash and Archive select the same mail (anything not in spam), so one count serves every mode. */
async function previewSide(
  userId: string,
  scope: SenderBlockScope,
  value: string,
): Promise<BlockPreviewSide> {
  const [mail, existing, customer] = await Promise.all([
    blockExistingMail(userId, scope, value, ACTION_OF_MODE.SPAM),
    prisma.senderBlock.findFirst({ where: { userId, scope, value }, select: { id: true } }),
    looksLikeCustomer(userId, scope === "DOMAIN" ? { domain: value } : { address: value }),
  ]);
  return {
    value,
    count: mail.ids.length,
    truncated: mail.truncated,
    blockId: existing?.id ?? null,
    customer,
  };
}

/** Both choices the confirm sheet offers for a sender, with how much existing mail each would move. */
export async function previewSenderBlock(
  userId: string,
  input: { value?: string; emailId?: string },
): Promise<{ ok: true; preview: BlockPreview } | { ok: false; refused: BlockRefusal }> {
  const sender = await blockValueFor(userId, "SENDER", input);
  if (!sender.ok) return sender;
  const domain = await blockValueFor(userId, "DOMAIN", { value: domainOf(sender.value) });
  const [senderSide, domainSide] = await Promise.all([
    previewSide(userId, "SENDER", sender.value),
    domain.ok ? previewSide(userId, "DOMAIN", domain.value) : Promise.resolve(null),
  ]);
  const sharedAddress = isNoReplyAddress(sender.value) || isNoReplySender(sender.value);
  return { ok: true, preview: { sender: senderSide, domain: domainSide, sharedAddress } };
}

export type ExistingOutcome =
  | (ExecuteResult & { truncated: boolean })
  | { status: "NONE" | "BUSY" | "ERROR" };

/**
 * Run the block over the mail Klorn already holds: a plan made and confirmed in
 * one step. `onlyIds` (a chat plan, PR6) narrows it to the mails the user's card
 * showed that the block still selects now.
 */
async function applyToExisting(
  userId: string,
  block: { id: string; scope: SenderBlockScope; value: string; mode: SenderBlockMode },
  options: { source: MailActionSource; onlyIds?: readonly string[] },
): Promise<ExistingOutcome> {
  const action = ACTION_OF_MODE[block.mode];
  const found = await blockExistingMail(userId, block.scope, block.value, action);
  const shown = options.onlyIds ? new Set(options.onlyIds) : null;
  const ids = shown ? found.ids.filter((id) => shown.has(id)) : found.ids;
  const truncated = shown ? false : found.truncated;
  if (ids.length === 0) return { status: "NONE" };
  const selector = selectorOf(block.scope, block.value);
  const plan = await createPlan({ userId, action, source: options.source, selector, ids });
  const claim = await consumePlan(userId, plan.planId, plan.idsHash, () => true);
  if (!claim.ok) return { status: "ERROR" };
  try {
    const result = await executeMailAction({
      userId,
      action,
      source: claim.source,
      emailIds: claim.ids,
      explicit: false,
      planId: plan.planId,
      planGuard: { includeStarred: false },
    });
    if (result.batchId) {
      await linkPlanBatch(userId, plan.planId, result.batchId);
      await prisma.mailActionBatch.updateMany({
        where: { id: result.batchId, userId },
        data: { senderBlockId: block.id },
      });
    }
    return { ...result, truncated };
  } catch (err) {
    if (err instanceof MailActionBusyError || err instanceof MailActionNotStartedError) {
      await releasePlan(userId, plan.planId, claim.consumedAt);
    }
    if (err instanceof MailActionBusyError) return { status: "BUSY" };
    logDbFailure("[SENDER-BLOCK] apply to existing mail failed", err, {
      ids: { userId, senderBlockId: block.id },
    });
    return { status: "ERROR" };
  }
}

export interface CreateBlockInput {
  userId: string;
  scope: SenderBlockScope;
  /** Already through blockValueFor. */
  value: string;
  mode: SenderBlockMode;
  source: MailActionSource;
  applyToExisting: boolean;
  /** A chat plan's pinned mails: apply-to-existing moves only these (still selected). */
  onlyIds?: readonly string[];
}

/** Write the block and its pin together, replacing any other pin for exactly this address or domain. */
async function writeBlock(input: CreateBlockInput): Promise<WireRow | null> {
  const { userId, scope, value, mode, source } = input;
  return prisma.$transaction(async (tx) => {
    // One block write per user at a time (released at commit): two confirms for
    // the same sender never leave a second SILENT pin behind, and the cap holds.
    await tx.$executeRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`sender-block:${userId}`}))`;
    const existing = await tx.senderBlock.findFirst({
      where: { userId, scope, value },
      select: { id: true },
    });
    if (!existing && (await tx.senderBlock.count({ where: { userId } })) >= MAX_BLOCKS_PER_USER) {
      return null;
    }
    const pins = await tx.emailRule.findMany({
      where: { userId, actionType: "PIN_TIER" },
      select: { id: true, conditions: true },
    });
    const stale = pinRuleIdsFor(pins, { scope: scope === "DOMAIN" ? "domain" : "sender", value });
    if (stale.length > 0) {
      await tx.emailRule.deleteMany({ where: { userId, id: { in: stale } } });
    }
    const pinRuleId = randomUUID();
    await tx.emailRule.create({
      data: {
        id: pinRuleId,
        userId,
        name: blockPinName(scope, value),
        description: "Written when you blocked this sender. Unblocking removes it.",
        conditions: blockPinConditions(scope, value),
        actionType: "PIN_TIER",
        actionValue: "SILENT",
      },
    });
    return tx.senderBlock.upsert({
      where: { userId_scope_value: { userId, scope, value } },
      create: { userId, scope, value, mode, source, pinRuleId },
      update: { mode, pinRuleId },
      select: WIRE_SELECT,
    });
  });
}

/**
 * Whether one more block would pass the cap now: a block that already exists is
 * rewritten, never counted twice. A read-only early answer for callers that must
 * refuse before an irreversible step; writeBlock checks again under its lock.
 */
export async function blockCapReached(
  userId: string,
  scope: SenderBlockScope,
  value: string,
): Promise<boolean> {
  const existing = await prisma.senderBlock.findFirst({
    where: { userId, scope, value },
    select: { id: true },
  });
  if (existing) return false;
  return (await prisma.senderBlock.count({ where: { userId } })) >= MAX_BLOCKS_PER_USER;
}

export async function createSenderBlock(
  input: CreateBlockInput,
): Promise<
  | { ok: true; block: SenderBlockWire; existing: ExistingOutcome | null }
  | { ok: false; refused: "TOO_MANY_BLOCKS" }
> {
  const row = await writeBlock(input);
  if (!row) return { ok: false, refused: "TOO_MANY_BLOCKS" };
  const block = toWire(row);
  const existing = input.applyToExisting
    ? await applyToExisting(input.userId, block, {
        source: input.source,
        ...(input.onlyIds ? { onlyIds: input.onlyIds } : {}),
      })
    : null;
  return { ok: true, block, existing };
}

/** The user's block of exactly this scope and value, or null. */
export async function findSenderBlock(
  userId: string,
  scope: SenderBlockScope,
  value: string,
): Promise<SenderBlockWire | null> {
  const row = await prisma.senderBlock.findFirst({
    where: { userId, scope, value },
    select: WIRE_SELECT,
  });
  return row ? toWire(row) : null;
}

/** The batches of a user's blocks that can still be undone. */
const restorableBatches = (userId: string, now: Date) => ({
  userId,
  undoneAt: null,
  status: { in: ["DONE", "PARTIAL"] },
  undoExpiresAt: { gt: now },
});

/** Per block, how many mails its batches can still bring back. */
async function restorableCounts(userId: string, blockIds: string[]): Promise<Map<string, number>> {
  const batches = await prisma.mailActionBatch.findMany({
    where: { ...restorableBatches(userId, new Date()), senderBlockId: { in: blockIds } },
    select: {
      senderBlockId: true,
      _count: { select: { items: { where: { status: { in: UNDO_ITEM_STATUSES } } } } },
    },
  });
  const counts = new Map<string, number>();
  for (const { senderBlockId, _count } of batches) {
    if (senderBlockId) counts.set(senderBlockId, (counts.get(senderBlockId) ?? 0) + _count.items);
  }
  return counts;
}

export async function listSenderBlocks(userId: string): Promise<SenderBlockWire[]> {
  const rows = await prisma.senderBlock.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: MAX_BLOCKS_PER_USER,
    select: WIRE_SELECT,
  });
  if (rows.length === 0) return [];
  const restorable = await restorableCounts(
    userId,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({ ...toWire(row), restorable: restorable.get(row.id) ?? 0 }));
}

/**
 * Mail that arrived under the block was never judged: its pin said Silent. Once
 * it is back and no pin of the user covers its sender, it waits in Queue to be
 * looked at, instead of sitting in Silent for a pin that is gone. A lane the
 * user chose by hand stays.
 */
async function releaseSilencedLanes(userId: string, batchIds: string[]): Promise<void> {
  const items = await prisma.mailActionItem.findMany({
    where: { userId, batchId: { in: batchIds } },
    select: { emailId: true },
  });
  const rows = await prisma.emailMessage.findMany({
    where: { userId, id: { in: items.map((item) => item.emailId) } },
    select: { id: true, fromAddress: true },
  });
  const rules = await prisma.emailRule.findMany({
    where: { userId, isActive: true, actionType: "PIN_TIER" },
    select: { conditions: true, actionValue: true },
    orderBy: { updatedAt: "desc" },
  });
  const free = rows.filter((row) => pinnedTierFromRules(rules, row.fromAddress ?? "") === null);
  if (free.length === 0) return;
  await prisma.attentionItem.updateMany({
    where: {
      userId,
      source: "EMAIL",
      sourceId: { in: free.map((row) => row.id) },
      tier: "SILENT",
      tierReason: pinnedTierReason("SILENT"),
      isManualOverride: false,
    },
    data: { tier: "QUEUE", tierReason: "Visible in queue for manual review" },
  });
}

/** Undo the batches one at a time; each failure is logged and the rest still run. Never rejects. */
async function restoreBatches(userId: string, batchIds: string[]): Promise<void> {
  for (const batchId of batchIds) {
    try {
      await undoMailBatch(userId, batchId);
    } catch (err) {
      logDbFailure("[SENDER-BLOCK] restore of a block's batch failed", err, {
        ids: { userId, batchId },
      });
    }
  }
  try {
    await releaseSilencedLanes(userId, batchIds);
  } catch (err) {
    logDbFailure("[SENDER-BLOCK] lanes of restored mail not released", err, { ids: { userId } });
  }
}

/**
 * Unblock: the block and its own pin go (a pin the user wrote over it since is
 * theirs and stays). With `restoreMoved`, the block's batches that can still be
 * undone are undone in the background; answers how many were started.
 */
export async function removeSenderBlock(
  userId: string,
  id: string,
  options: { restoreMoved: boolean; now?: Date },
): Promise<{ ok: false } | { ok: true; restoring: number }> {
  const block = await prisma.senderBlock.findFirst({
    where: { id, userId },
    select: { id: true, pinRuleId: true },
  });
  if (!block) return { ok: false };
  await prisma.$transaction([
    prisma.senderBlock.deleteMany({ where: { id, userId } }),
    ...(block.pinRuleId
      ? [
          prisma.emailRule.deleteMany({
            where: { id: block.pinRuleId, userId, actionType: "PIN_TIER" },
          }),
        ]
      : []),
  ]);
  if (!options.restoreMoved) return { ok: true, restoring: 0 };
  const batches = await prisma.mailActionBatch.findMany({
    where: {
      ...restorableBatches(userId, options.now ?? new Date()),
      senderBlockId: id,
    },
    orderBy: { createdAt: "desc" },
    take: MAX_RESTORE_BATCHES,
    select: { id: true },
  });
  if (batches.length > 0) {
    void track(
      "block-restore",
      runInBackground(() =>
        restoreBatches(
          userId,
          batches.map((batch) => batch.id),
        ),
      ),
      "request",
    );
  }
  return { ok: true, restoring: batches.length };
}
