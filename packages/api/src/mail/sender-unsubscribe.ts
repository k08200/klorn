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
 *   - Order: the unsubscribe first, then the archive. A failed unsubscribe archives
 *     nothing (NOT_UNSUBSCRIBED); a handed-back link still archives, as the
 *     Subscriptions page always has (the user asked for both, and the link is
 *     their way out).
 *   - An unsubscribe Klorn carried out is a non-undoable ledger batch
 *     (unsubscribe-ledger.ts); the archive is its own, undoable one.
 */

import type {
  EmailUnsubscribeMethod,
  SenderArchiveOutcome,
  SenderUnsubscribePreview,
  SenderUnsubscribeResult,
} from "@klorn/contract";
import { prisma } from "../db.js";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { parseMailtoTarget } from "./list-unsubscribe.js";
import type { MailActionSource } from "./mail-action-ledger.js";
import { withLazyListUnsubscribe } from "./outlook-list-unsubscribe.js";
import { archivableIds, archiveSendersMail, skippedArchive } from "./sender-archive.js";
import { NO_UNSUBSCRIBE_INFO, unsubscribeFromEmail } from "./unsubscribe-action.js";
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
): Promise<UnsubscribeTarget | null> {
  const found = await findTarget(userId, ref);
  return found ? withLazyListUnsubscribe(userId, found) : null;
}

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
  | { ok: false; code: "NOT_FOUND" | "NO_UNSUBSCRIBE_INFO" };

/** What one confirmation will do. Reads only; sends and archives nothing. */
export async function previewSenderUnsubscribe(
  userId: string,
  ref: SenderRef,
): Promise<PreviewOutcome> {
  const target = await resolveUnsubscribeTarget(userId, ref);
  if (!target) return { ok: false, code: "NOT_FOUND" };
  const method = unsubscribeMethodOf(target);
  if (!method) return { ok: false, code: "NO_UNSUBSCRIBE_INFO" };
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
      mailtoRecipient: target.listUnsubscribeMailto
        ? (parseMailtoTarget(target.listUnsubscribeMailto)?.to ?? null)
        : null,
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
      statusCode: 400 | 404 | 502 | 503;
      code: "NOT_FOUND" | "NO_UNSUBSCRIBE_INFO" | "UNSUBSCRIBE_FAILED" | "RECEIPT_UNAVAILABLE";
      error: string;
    };

const FAILURE_CODE = {
  400: "NO_UNSUBSCRIBE_INFO",
  502: "UNSUBSCRIBE_FAILED",
  503: "RECEIPT_UNAVAILABLE",
} as const;

/** Unsubscribe through one mail, then (by default) archive the sender's existing mail. */
export async function unsubscribeSender(
  userId: string,
  ref: SenderRef,
  options: { alsoArchive: boolean; source: MailActionSource },
): Promise<SenderUnsubscribeOutcome> {
  const target = await resolveUnsubscribeTarget(userId, ref);
  if (!target) return { ok: false, statusCode: 404, code: "NOT_FOUND", error: "Not found." };
  if (!unsubscribeMethodOf(target)) {
    return { ok: false, statusCode: 400, code: "NO_UNSUBSCRIBE_INFO", error: NO_UNSUBSCRIBE_INFO };
  }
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
  let archive: SenderArchiveOutcome | null = null;
  if (options.alsoArchive) {
    const scope = scopeOf(target);
    archive = scope
      ? await archiveSendersMail(userId, [scope], options.source)
      : skippedArchive("NO_SENDER");
  }
  return { ok: true, result: { unsubscribe: outcome.body, ledgerBatchId, archive } };
}
