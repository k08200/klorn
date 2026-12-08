/**
 * Sender block, the pure half (docs/design/mail-cleanup-actions.md, PR4): what a
 * block can name, which block a sender falls under, and the names it writes.
 *
 *   - A block names one exact address (the default, decision 3) or one domain;
 *     both are stored lowercased and matched by equality, never substring.
 *   - A domain block never names a public mailbox domain (gmail.com would block
 *     every stranger who mails from it), on write and again on read, as tier
 *     pins do (mail/pin-match.ts).
 *   - An exact address beats its domain, as for pins.
 *   - A block with no account applies to every connected account (decision 2).
 */

import { senderEmail } from "../notify/notification-format.js";
import type { MailAction } from "./mail-action-ledger.js";
import { isPublicMailboxDomain } from "./public-mailbox-domains.js";

export const SENDER_BLOCK_SCOPES = ["SENDER", "DOMAIN"] as const;
export type SenderBlockScope = (typeof SENDER_BLOCK_SCOPES)[number];

/** Where a blocked sender's mail goes: Spam by default (decision 1). */
export const SENDER_BLOCK_MODES = ["SPAM", "TRASH", "ARCHIVE"] as const;
export type SenderBlockMode = (typeof SENDER_BLOCK_MODES)[number];
export const DEFAULT_BLOCK_MODE: SenderBlockMode = "SPAM";

export const ACTION_OF_MODE: Record<SenderBlockMode, MailAction> = {
  SPAM: "spam",
  TRASH: "trash",
  ARCHIVE: "archive",
};

export type BlockValueRefusal = "INVALID_VALUE" | "PUBLIC_DOMAIN";
export type BlockRefusal = BlockValueRefusal | "OWN_ADDRESS" | "NOT_FOUND" | "TOO_MANY_BLOCKS";

/** The fixed sentence and status every route answers a refused block with. */
export const BLOCK_REFUSAL_TEXT: Record<BlockRefusal, string> = {
  NOT_FOUND: "Not found.",
  INVALID_VALUE: "That is not an address or domain Klorn can block.",
  PUBLIC_DOMAIN: "A whole public mailbox domain cannot be blocked. Block the sender instead.",
  OWN_ADDRESS: "You cannot block your own address or domain.",
  TOO_MANY_BLOCKS: "You have blocked the most senders Klorn keeps. Unblock one first.",
};

export const BLOCK_REFUSAL_STATUS: Record<BlockRefusal, 400 | 404 | 409> = {
  NOT_FOUND: 404,
  INVALID_VALUE: 400,
  PUBLIC_DOMAIN: 400,
  OWN_ADDRESS: 400,
  TOO_MANY_BLOCKS: 409,
};

const DOMAIN_SHAPE = /^[a-z0-9.-]+\.[a-z]{2,}$/;
const MAX_DOMAIN_LENGTH = 253;

export function isSenderBlockScope(value: unknown): value is SenderBlockScope {
  return (SENDER_BLOCK_SCOPES as readonly unknown[]).includes(value);
}

export function isSenderBlockMode(value: unknown): value is SenderBlockMode {
  return (SENDER_BLOCK_MODES as readonly unknown[]).includes(value);
}

/** The domain part of a lowercased address; "" when there is none. */
export function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at > 0 ? address.slice(at + 1) : "";
}

/** A domain as a block stores it, or null when it is not one. */
function normalizeDomain(raw: string): string | null {
  const domain = raw.trim().toLowerCase().replace(/^@/, "");
  if (!domain || domain.length > MAX_DOMAIN_LENGTH || !DOMAIN_SHAPE.test(domain)) return null;
  return domain;
}

/**
 * The value a block of this scope stores for what the user gave: the bare
 * lowercased address (a display name is dropped), or the bare domain.
 */
export function normalizeBlockValue(
  scope: SenderBlockScope,
  raw: string,
): { ok: true; value: string } | { ok: false; refused: BlockValueRefusal } {
  if (scope === "SENDER") {
    const address = senderEmail(raw);
    if (!address || !normalizeDomain(domainOf(address))) {
      return { ok: false, refused: "INVALID_VALUE" };
    }
    return { ok: true, value: address };
  }
  const domain = normalizeDomain(raw);
  if (!domain) return { ok: false, refused: "INVALID_VALUE" };
  if (isPublicMailboxDomain(domain)) return { ok: false, refused: "PUBLIC_DOMAIN" };
  return { ok: true, value: domain };
}

export interface BlockLike {
  scope: string;
  value: string;
  linkedInboxAccountId: string | null;
}

function coversAccount(block: BlockLike, accountId: string | null): boolean {
  return block.linkedInboxAccountId === null || block.linkedInboxAccountId === accountId;
}

/**
 * The block this sender's mail in this account falls under: the exact address
 * first, then its domain (never a public mailbox domain); null when none.
 */
export function matchingBlock<T extends BlockLike>(
  blocks: readonly T[],
  address: string,
  accountId: string | null,
): T | null {
  const sender = address.trim().toLowerCase();
  if (!sender) return null;
  const domain = domainOf(sender);
  const exact = blocks.find(
    (block) =>
      block.scope === "SENDER" && block.value === sender && coversAccount(block, accountId),
  );
  if (exact) return exact;
  if (!domain || isPublicMailboxDomain(domain)) return null;
  return (
    blocks.find(
      (block) =>
        block.scope === "DOMAIN" && block.value === domain && coversAccount(block, accountId),
    ) ?? null
  );
}

/** The name of the PIN_TIER rule a block writes; the Rules list shows it. */
export function blockPinName(scope: SenderBlockScope, value: string): string {
  return scope === "DOMAIN" ? `Block: @${value}` : `Block: ${value}`;
}

/** The pin's conditions, in the shape the judge's pin matcher reads. */
export function blockPinConditions(scope: SenderBlockScope, value: string) {
  return scope === "DOMAIN" ? { fromDomain: [value] } : { from: [value] };
}

/** The UTC day a block's arrival batch is keyed by, YYYY-MM-DD. */
export function utcDayKey(now: Date): string {
  return now.toISOString().slice(0, 10);
}
