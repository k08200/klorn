/**
 * Bulk unsubscribe from the Subscriptions page (docs/design/mail-cleanup-actions.md,
 * PR5, decision 11), behind BULK_UNSUBSCRIBE_ENABLED + MAIL_CLEANUP_ENABLED +
 * LIST_UNSUBSCRIBE_ALL_PROVIDERS.
 *
 *   - At most MAX_BULK_SENDERS senders per confirmation; one-click only. A sender
 *     whose newest list mail has no RFC 8058 target is not acted on and comes back
 *     NEEDS_CONFIRMATION: a mailto sends mail from the user's account, so it is
 *     confirmed per sender (with its recipient and account shown), never in bulk.
 *     There is no fallback to mailto or a link here.
 *   - Each POST takes one slot of the same daily caps as the automatic path
 *     (unsubscribe-quota.ts: per user, per target domain across all users, and
 *     fleet-wide) before it is made: a bulk selection is still Klorn's server
 *     POSTing to hosts that senders chose. A refused slot is reported by its code.
 *   - The POSTs run a few at a time (each has its own 10 s timeout).
 *   - The unsubscribes Klorn made are one non-undoable ledger batch; the existing
 *     mail of every sender that was unsubscribed is one undoable archive.
 */

import type {
  BulkUnsubscribeItemResult,
  BulkUnsubscribeResult,
  SenderArchiveOutcome,
} from "@klorn/contract";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { captureDbFailure } from "../report-db-failure.js";
import { executeOneClickUnsubscribe, isKnownOneClickFailure } from "./list-unsubscribe.js";
import type { MailActionSource } from "./mail-action-ledger.js";
import { READER_HEADERS_TIMEOUT_MS } from "./outlook-list-unsubscribe.js";
import { archiveSendersMail, type SenderScope, skippedArchive } from "./sender-archive.js";
import { resolveUnsubscribeTarget, type UnsubscribeTarget } from "./sender-unsubscribe.js";
import { recordUnsubscribeBatch, type UnsubscribeLedgerEntry } from "./unsubscribe-ledger.js";
import { reserveAutoUnsubscribe } from "./unsubscribe-quota.js";

/** Decision 11: at most 20 senders per confirmation. */
export const MAX_BULK_SENDERS = 20;
/** POSTs in flight at once: 20 senders finish in about four timeouts at worst. */
const BULK_CONCURRENCY = 5;

export interface BulkSender {
  sender: string;
  linkedInboxAccountId: string | null;
}

interface SenderRun {
  item: BulkUnsubscribeItemResult;
  /** Present when a POST was made: what the ledger records. */
  ledger?: UnsubscribeLedgerEntry;
  /** Present when it was unsubscribed: whose mail the archive moves. */
  archive?: SenderScope;
}

const ledgerEntry = (target: UnsubscribeTarget, ok: boolean, code?: string) => ({
  emailId: target.id,
  providerMessageId: target.gmailId,
  linkedInboxAccountId: target.linkedInboxAccountId,
  ok,
  ...(code ? { code } : {}),
});

/** A slot of each cap, or the cap that refused. A database error refuses too (fewer POSTs, never more). */
async function reserveSlot(userId: string, url: string): Promise<string | null> {
  try {
    const quota = await reserveAutoUnsubscribe(userId, url);
    return quota.ok ? null : quota.reason;
  } catch (err) {
    captureDbFailure("[UNSUBSCRIBE] bulk quota check failed", err, {
      tags: { scope: "email.unsubscribe.bulk.quota" },
      extra: { userId },
    });
    return "quota-unavailable";
  }
}

/** One sender; anything that throws is that sender's failure, never the whole request's. */
async function runOne(userId: string, entry: BulkSender): Promise<SenderRun> {
  const base = { sender: entry.sender, linkedInboxAccountId: entry.linkedInboxAccountId };
  try {
    return await runOneUnsafe(userId, base);
  } catch (err) {
    captureDbFailure("[UNSUBSCRIBE] bulk sender failed", err, {
      tags: { scope: "email.unsubscribe.bulk.sender" },
      extra: { userId },
    });
    return { item: { ...base, status: "failed", code: "INTERNAL" } };
  }
}

async function runOneUnsafe(userId: string, base: BulkSender): Promise<SenderRun> {
  // A short lazy Outlook read: twenty of them share one request.
  const target = await resolveUnsubscribeTarget(userId, base, READER_HEADERS_TIMEOUT_MS);
  if (!target) return { item: { ...base, status: "skipped", code: "NOT_FOUND" } };
  const url = target.listUnsubscribeUrl;
  if (!url && !target.listUnsubscribeMailto) {
    return { item: { ...base, status: "skipped", code: "NO_UNSUBSCRIBE_INFO" } };
  }
  if (!target.listUnsubscribeOneClick || !url) {
    return { item: { ...base, status: "skipped", code: "NEEDS_CONFIRMATION" } };
  }
  const refused = await reserveSlot(userId, url);
  if (refused) return { item: { ...base, status: "skipped", code: refused } };
  const result = await executeOneClickUnsubscribe(url);
  if (!result.ok) {
    const code = isKnownOneClickFailure(result.reason) ? result.reason : "request-error";
    console.warn(`[UNSUBSCRIBE] bulk one-click failed: ${code}`);
    return { item: { ...base, status: "failed", code }, ledger: ledgerEntry(target, false, code) };
  }
  noteEmailOutcome(userId, target.id, "UNSUBSCRIBED");
  return {
    item: { ...base, status: "done" },
    ledger: ledgerEntry(target, true),
    ...(target.fromAddress
      ? {
          archive: {
            from: target.fromAddress,
            linkedInboxAccountId: target.linkedInboxAccountId,
          },
        }
      : {}),
  };
}

/** Run every sender, a few at a time, results in the order asked. */
async function runAll(userId: string, senders: readonly BulkSender[]): Promise<SenderRun[]> {
  const runs: SenderRun[] = new Array(senders.length);
  let next = 0;
  const worker = async () => {
    while (next < senders.length) {
      const index = next;
      next += 1;
      runs[index] = await runOne(userId, senders[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(BULK_CONCURRENCY, senders.length) }, worker));
  return runs;
}

/** Same sender and account named twice is one sender. */
function distinct(senders: readonly BulkSender[]): BulkSender[] {
  const seen = new Set<string>();
  return senders.filter((entry) => {
    const key = `${entry.linkedInboxAccountId ?? ""}\u0000${entry.sender}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function bulkUnsubscribeSenders(
  userId: string,
  senders: readonly BulkSender[],
  options: { alsoArchive: boolean; source?: MailActionSource },
): Promise<BulkUnsubscribeResult> {
  // A chat card (PR6) records its own source; the Subscriptions page is UI.
  const source = options.source ?? "UI";
  const runs = await runAll(userId, distinct(senders).slice(0, MAX_BULK_SENDERS));
  const ledgerBatchId = await recordUnsubscribeBatch(
    userId,
    source,
    runs.flatMap((run) => run.ledger ?? []),
  );
  const archive = options.alsoArchive
    ? await archiveUnsubscribed(
        userId,
        runs.flatMap((run) => run.archive ?? []),
        source,
      )
    : null;
  return { items: runs.map((run) => run.item), ledgerBatchId, archive };
}

/** One archive for every unsubscribed sender; a throw is reported, the POSTs already ran. */
async function archiveUnsubscribed(
  userId: string,
  scopes: SenderScope[],
  source: MailActionSource,
): Promise<SenderArchiveOutcome> {
  if (scopes.length === 0) return skippedArchive("NOT_UNSUBSCRIBED");
  try {
    return await archiveSendersMail(userId, scopes, source);
  } catch (err) {
    captureDbFailure("[UNSUBSCRIBE] bulk archive failed", err, {
      tags: { scope: "email.unsubscribe.bulk.archive" },
      extra: { userId },
    });
    return skippedArchive("ARCHIVE_FAILED");
  }
}
