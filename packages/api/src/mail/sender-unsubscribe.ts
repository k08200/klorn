/**
 * Unsubscribe from a sender, and by default archive its existing mail
 * (docs/design/mail-cleanup-actions.md, PR5, decision 5), behind
 * MAIL_CLEANUP_ENABLED + LIST_UNSUBSCRIBE_ALL_PROVIDERS. Called by
 * routes/email-senders.ts; the steps of the unsubscribe itself are the shared
 * mail/unsubscribe-action.ts (one-click, else a mailto from the mail's own
 * account behind the send-receipt floor, else the list's page handed back).
 *
 *   - The target is one mail of the caller's: the given one, or the sender's
 *     newest in one account that names a list. An Outlook mail's headers are read
 *     then, once (outlook-list-unsubscribe.ts). Nothing of another user's is ever
 *     looked at: a foreign id is "not found", like a missing one.
 *   - A mailto goes out only to the recipient the user confirmed
 *     (`confirmedRecipient`, shown by the preview): without it, or when the mail's
 *     target is now another address, the mailto step is not taken (the link, if
 *     any, comes back instead). The preview never promises a mailto the account
 *     cannot send (canSendFrom).
 *   - Order: the unsubscribe first, then the archive. A failed unsubscribe archives
 *     nothing; a handed-back link still archives, as the Subscriptions page always
 *     has (the user asked for both, and the link is their way out). An archive
 *     that throws after the unsubscribe is reported as ARCHIVE_FAILED inside the
 *     success answer: the unsubscribe happened and cannot be retried blindly.
 *   - The single, user-confirmed unsubscribe is not under the daily caps of
 *     unsubscribe-quota.ts, exactly like POST /api/email/:id/unsubscribe (only its
 *     rate limit applies); the bulk one is (sender-unsubscribe-bulk.ts).
 *   - An unsubscribe Klorn carried out is a non-undoable ledger batch
 *     (unsubscribe-ledger.ts); the archive is its own, undoable one.
 *   - `alsoBlock` (unsubscribe-also-block.ts): checked before the unsubscribe
 *     (refused while the block is closed to the user, and with the blocks route's
 *     refusals), written last, and never over the mail already here.
 */

import type {
  EmailUnsubscribeMethod,
  SenderArchiveOutcome,
  SenderUnsubscribePreview,
  SenderUnsubscribeResult,
} from "@klorn/contract";
import { prisma } from "../db.js";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { captureDbFailure } from "../report-db-failure.js";
import { parseMailtoTarget } from "./list-unsubscribe.js";
import type { MailActionSource } from "./mail-action-ledger.js";
import { withLazyListUnsubscribe } from "./outlook-list-unsubscribe.js";
import { canSendFrom } from "./providers/dispatch.js";
import { archivableIds, archiveSendersMail, skippedArchive } from "./sender-archive.js";
import { NO_UNSUBSCRIBE_INFO, unsubscribeFromEmail } from "./unsubscribe-action.js";
import {
  type AlsoBlockRefusal,
  type AlsoBlockRequest,
  alsoBlockClosed,
  blockAfterUnsubscribe,
  checkAlsoBlock,
} from "./unsubscribe-also-block.js";
import { recordUnsubscribeBatch } from "./unsubscribe-ledger.js";

/** One mail by id, or a sender in one account (null = the primary account). */
export type SenderRef =
  | { emailId: string }
  | { sender: string; linkedInboxAccountId: string | null };

const TARGET_SELECT = {
  id: true,
  gmailId: true,
  from: true,
  fromAddress: true,
  linkedInboxAccountId: true,
  listUnsubscribeMailto: true,
  listUnsubscribeUrl: true,
  listUnsubscribeOneClick: true,
} as const;

export interface UnsubscribeTarget {
  id: string;
  gmailId: string;
  from: string | null;
  fromAddress: string | null;
  linkedInboxAccountId: string | null;
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
  listUnsubscribeOneClick: boolean;
}

/** Mail that offers an unsubscribe target of any kind. */
const HAS_UNSUBSCRIBE = {
  OR: [{ listUnsubscribeUrl: { not: null } }, { listUnsubscribeMailto: { not: null } }],
};

async function findTarget(userId: string, ref: SenderRef): Promise<UnsubscribeTarget | null> {
  if ("emailId" in ref) {
    return prisma.emailMessage.findFirst({
      where: { userId, OR: [{ id: ref.emailId }, { gmailId: ref.emailId }] },
      select: TARGET_SELECT,
    });
  }
  const scope = { userId, fromAddress: ref.sender, linkedInboxAccountId: ref.linkedInboxAccountId };
  const withTargets = await prisma.emailMessage.findFirst({
    where: { ...scope, ...HAS_UNSUBSCRIBE },
    orderBy: { receivedAt: "desc" },
    select: TARGET_SELECT,
  });
  if (withTargets || ref.linkedInboxAccountId === null) return withTargets;
  // An Outlook mailbox's headers are read lazily: its newest mail may simply not
  // have been read yet.
  return prisma.emailMessage.findFirst({
    where: { ...scope, gmailId: { startsWith: "outlook:" } },
    orderBy: { receivedAt: "desc" },
    select: TARGET_SELECT,
  });
}

/** The caller's mail this unsubscribe acts through, its headers read if they never were. */
export async function resolveUnsubscribeTarget(
  userId: string,
  ref: SenderRef,
  headerTimeoutMs?: number,
): Promise<UnsubscribeTarget | null> {
  const found = await findTarget(userId, ref);
  return found ? withLazyListUnsubscribe(userId, found, headerTimeoutMs) : null;
}

/** The address a stored mailto target would be sent to, or null when it names none. */
const recipientOf = (target: UnsubscribeTarget): string | null =>
  target.listUnsubscribeMailto
    ? (parseMailtoTarget(target.listUnsubscribeMailto)?.to ?? null)
    : null;

export function unsubscribeMethodOf(target: UnsubscribeTarget): EmailUnsubscribeMethod | null {
  if (target.listUnsubscribeOneClick && target.listUnsubscribeUrl) return "one-click";
  if (target.listUnsubscribeMailto) return "mailto";
  return target.listUnsubscribeUrl ? "link" : null;
}

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** "Acme News <news@acme.com>" → "Acme News"; null when the header has no name. */
function displayNameOf(from: string | null): string | null {
  if (!from) return null;
  const at = from.indexOf("<");
  if (at <= 0) return null;
  const name = from
    .slice(0, at)
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();
  return name ? name.slice(0, 200) : null;
}

async function accountLabelOf(userId: string, linkedInboxAccountId: string | null) {
  if (linkedInboxAccountId) {
    const account = await prisma.linkedInboxAccount.findFirst({
      where: { id: linkedInboxAccountId, userId },
      select: { email: true },
    });
    return account?.email ?? null;
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true } });
  return user?.email ?? null;
}

const scopeOf = (target: UnsubscribeTarget) =>
  target.fromAddress
    ? { from: target.fromAddress, linkedInboxAccountId: target.linkedInboxAccountId }
    : null;

export type PreviewOutcome =
  | { ok: true; preview: SenderUnsubscribePreview }
  | { ok: false; code: "NOT_FOUND" | "NO_UNSUBSCRIBE_INFO" | "CANNOT_SEND" };

/** What one confirmation will do. Reads only; sends and archives nothing. */
export async function previewSenderUnsubscribe(
  userId: string,
  ref: SenderRef,
): Promise<PreviewOutcome> {
  const target = await resolveUnsubscribeTarget(userId, ref);
  if (!target) return { ok: false, code: "NOT_FOUND" };
  const stored = unsubscribeMethodOf(target);
  if (!stored) return { ok: false, code: "NO_UNSUBSCRIBE_INFO" };
  // Never promise a mailto the account cannot send: it would come back unsupported.
  const sendable =
    recipientOf(target) !== null && (await canSendFrom(userId, target.linkedInboxAccountId));
  const method =
    stored === "mailto" && !sendable ? (target.listUnsubscribeUrl ? "link" : null) : stored;
  if (!method) return { ok: false, code: "CANNOT_SEND" };
  const scope = scopeOf(target);
  const [accountLabel, counted] = await Promise.all([
    accountLabelOf(userId, target.linkedInboxAccountId),
    scope ? archivableIds(userId, [scope]) : Promise.resolve({ ok: true as const, ids: [] }),
  ]);
  return {
    ok: true,
    preview: {
      emailId: target.id,
      sender: target.fromAddress,
      displayName: displayNameOf(target.from),
      linkedInboxAccountId: target.linkedInboxAccountId,
      accountLabel,
      method,
      mailtoRecipient: sendable ? recipientOf(target) : null,
      linkHost: hostOf(target.listUnsubscribeUrl),
      archivable: counted.ok ? counted.ids.length : 0,
      archiveTooMany: !counted.ok && counted.code === "TOO_MANY",
    },
  };
}

export type SenderUnsubscribeOutcome =
  | { ok: true; result: SenderUnsubscribeResult }
  | {
      ok: false;
      statusCode: 400 | 404 | 409 | 502 | 503;
      code:
        | "NOT_FOUND"
        | "NO_UNSUBSCRIBE_INFO"
        | "RECIPIENT_CHANGED"
        | "UNSUBSCRIBE_FAILED"
        | "RECEIPT_UNAVAILABLE"
        | AlsoBlockRefusal;
      error: string;
    };

const RECIPIENT_CHANGED =
  "This list now unsubscribes by email to an address you have not confirmed. Review it again.";

const FAILURE_CODE = {
  400: "NO_UNSUBSCRIBE_INFO",
  502: "UNSUBSCRIBE_FAILED",
  503: "RECEIPT_UNAVAILABLE",
} as const;

/** Archive after the unsubscribe; a throw is reported, never turned into a failed request. */
async function archiveAfter(
  userId: string,
  target: UnsubscribeTarget,
  source: MailActionSource,
): Promise<SenderArchiveOutcome> {
  const scope = scopeOf(target);
  if (!scope) return skippedArchive("NO_SENDER");
  try {
    return await archiveSendersMail(userId, [scope], source);
  } catch (err) {
    captureDbFailure("[UNSUBSCRIBE] archive after unsubscribe failed", err, {
      tags: { scope: "email.unsubscribe.archive" },
      extra: { userId },
    });
    return skippedArchive("ARCHIVE_FAILED");
  }
}

/** The target with its mailto dropped unless the user confirmed exactly that recipient. */
function withConfirmedMailto(
  target: UnsubscribeTarget,
  confirmedRecipient: string | null | undefined,
): UnsubscribeTarget {
  const recipient = recipientOf(target);
  // No sendable address: the mailto step refuses it on its own (invalid-target).
  if (recipient === null || confirmedRecipient?.trim().toLowerCase() === recipient) return target;
  return { ...target, listUnsubscribeMailto: null };
}

/** Unsubscribe through one mail, then (by default) archive the sender's existing mail. */
export async function unsubscribeSender(
  userId: string,
  ref: SenderRef,
  options: {
    alsoArchive: boolean;
    source: MailActionSource;
    /** The mailto recipient the user saw and confirmed; no mailto goes anywhere else. */
    confirmedRecipient?: string | null;
    /** Also block the sender (or its domain) for mail that arrives from now on. */
    alsoBlock?: AlsoBlockRequest | null;
  },
): Promise<SenderUnsubscribeOutcome> {
  if (options.alsoBlock) {
    const closed = alsoBlockClosed(userId);
    if (closed && !closed.ok) return closed;
  }
  const found = await resolveUnsubscribeTarget(userId, ref);
  if (!found) return { ok: false, statusCode: 404, code: "NOT_FOUND", error: "Not found." };
  if (!unsubscribeMethodOf(found)) {
    return { ok: false, statusCode: 400, code: "NO_UNSUBSCRIBE_INFO", error: NO_UNSUBSCRIBE_INFO };
  }
  const target = withConfirmedMailto(found, options.confirmedRecipient);
  if (!unsubscribeMethodOf(target)) {
    // Only a mailto, and not to the recipient the user confirmed: nothing is sent.
    return { ok: false, statusCode: 409, code: "RECIPIENT_CHANGED", error: RECIPIENT_CHANGED };
  }
  // Every block refusal comes before the unsubscribe, which cannot be undone.
  const blockCheck = options.alsoBlock
    ? await checkAlsoBlock(userId, target, options.alsoBlock)
    : null;
  if (blockCheck && !blockCheck.ok) return blockCheck;
  const outcome = await unsubscribeFromEmail(userId, target);
  if (!outcome.ok) {
    const code = FAILURE_CODE[outcome.statusCode];
    return { ok: false, statusCode: outcome.statusCode, code, error: outcome.error };
  }
  let ledgerBatchId: string | null = null;
  if (outcome.body.done) {
    noteEmailOutcome(userId, target.id, "UNSUBSCRIBED");
    ledgerBatchId = await recordUnsubscribeBatch(userId, options.source, [
      {
        emailId: target.id,
        providerMessageId: target.gmailId,
        linkedInboxAccountId: target.linkedInboxAccountId,
        ok: true,
      },
    ]);
  }
  const archive = options.alsoArchive ? await archiveAfter(userId, target, options.source) : null;
  // Last, and never over the mail already here: the archive above owns that.
  const block = blockCheck?.ok
    ? await blockAfterUnsubscribe(userId, blockCheck.plan, options.source)
    : null;
  return { ok: true, result: { unsubscribe: outcome.body, ledgerBatchId, archive, block } };
}
