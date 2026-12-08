/**
 * "Also block this sender" on an unsubscribe (docs/design/mail-cleanup-actions.md,
 * PR4 + PR5 follow-up). Called by sender-unsubscribe.ts; the block itself is the
 * sender-blocks service, exactly as POST /api/email/senders/blocks writes one.
 *
 *   - Only while the block is open to the user (SENDER_BLOCK_ENABLED with
 *     MAIL_CLEANUP_ENABLED and MAIL_SPAM_ACTIONS_ENABLED, cohort-aware). Otherwise
 *     the whole request is refused (400 BLOCK_UNAVAILABLE) before anything is sent,
 *     so a client can never believe it blocked when it did not.
 *   - Checked before the unsubscribe, which cannot be undone: the same refusals as
 *     the blocks route (a public mailbox domain as a whole, the user's own address
 *     or domain, the 500-block cap). The cap is checked again under the write lock.
 *   - Written after the unsubscribe and the archive, in the mode a block takes by
 *     default (Spam, decision 1), for every account (decision 2), with
 *     applyToExisting off: the mail already here is the archive's to move (or the
 *     user's to keep, when they unticked it), so no mail is ever moved twice. The
 *     block moves what arrives from now on.
 *   - A sender the user already blocked keeps that block as it is (its mode, and
 *     any pin the user wrote over it since): the answer names it, nothing is
 *     rewritten.
 *   - A write that fails after the unsubscribe is reported inside the success
 *     answer (BLOCK_FAILED), never as a failed request: the unsubscribe happened.
 */

import type { SenderUnsubscribeBlockOutcome } from "@klorn/contract";
import { senderBlockOpenTo } from "../config.js";
import { senderEmail } from "../notify/notification-format.js";
import { logDbFailure } from "../report-db-failure.js";
import type { MailActionSource } from "./mail-action-ledger.js";
import {
  BLOCK_REFUSAL_STATUS,
  BLOCK_REFUSAL_TEXT,
  type BlockRefusal,
  DEFAULT_BLOCK_MODE,
  domainOf,
  type SenderBlockScope,
} from "./sender-block-match.js";
import {
  blockCapReached,
  blockValueFor,
  createSenderBlock,
  findSenderBlock,
  type SenderBlockWire,
} from "./sender-blocks.js";

export interface AlsoBlockRequest {
  scope: SenderBlockScope;
}

/** What the block will store, checked before anything irreversible happens. */
export interface AlsoBlockPlan {
  scope: SenderBlockScope;
  value: string;
}

export type AlsoBlockRefusal = BlockRefusal | "BLOCK_UNAVAILABLE";

export type AlsoBlockCheck =
  | { ok: true; plan: AlsoBlockPlan }
  | { ok: false; statusCode: 400 | 404 | 409; code: AlsoBlockRefusal; error: string };

const BLOCK_UNAVAILABLE =
  "Blocking a sender is not available for this account. Nothing was sent; try without blocking.";

/** Refuse before the unsubscribe when the block is closed to this user (no DB read). */
export function alsoBlockClosed(userId: string): AlsoBlockCheck | null {
  if (senderBlockOpenTo(userId)) return null;
  return { ok: false, statusCode: 400, code: "BLOCK_UNAVAILABLE", error: BLOCK_UNAVAILABLE };
}

function refused(code: BlockRefusal): AlsoBlockCheck {
  return {
    ok: false,
    statusCode: BLOCK_REFUSAL_STATUS[code],
    code,
    error: BLOCK_REFUSAL_TEXT[code],
  };
}

/** The block this unsubscribe's mail asks for, with the blocks route's refusals. */
export async function checkAlsoBlock(
  userId: string,
  target: { from: string | null; fromAddress: string | null },
  request: AlsoBlockRequest,
): Promise<AlsoBlockCheck> {
  const address = target.fromAddress ?? senderEmail(target.from);
  if (!address) return refused("INVALID_VALUE");
  const raw = request.scope === "DOMAIN" ? domainOf(address) : address;
  const value = await blockValueFor(userId, request.scope, { value: raw });
  if (!value.ok) return refused(value.refused);
  if (await blockCapReached(userId, request.scope, value.value)) return refused("TOO_MANY_BLOCKS");
  return { ok: true, plan: { scope: request.scope, value: value.value } };
}

const blocked = ({ id, scope, value, mode }: SenderBlockWire): SenderUnsubscribeBlockOutcome => ({
  status: "BLOCKED",
  id,
  scope,
  value,
  mode,
});

/** Write the block (never over existing mail), or keep the one already there. Never rejects. */
export async function blockAfterUnsubscribe(
  userId: string,
  plan: AlsoBlockPlan,
  source: MailActionSource,
): Promise<SenderUnsubscribeBlockOutcome> {
  try {
    const existing = await findSenderBlock(userId, plan.scope, plan.value);
    if (existing) return blocked(existing);
    const created = await createSenderBlock({
      userId,
      scope: plan.scope,
      value: plan.value,
      mode: DEFAULT_BLOCK_MODE,
      source,
      // The archive (or the user's choice to keep it) owns the mail already here.
      applyToExisting: false,
    });
    if (!created.ok) return { status: "FAILED", code: created.refused };
    return blocked(created.block);
  } catch (err) {
    logDbFailure("[UNSUBSCRIBE] block after unsubscribe failed", err, { ids: { userId } });
    return { status: "FAILED", code: "BLOCK_FAILED" };
  }
}
