/**
 * Unsubscribes in the mail action ledger (docs/design/mail-cleanup-actions.md,
 * PR5, design §6 and §7): every unsubscribe Klorn carried out — an RFC 8058
 * one-click POST or a mailto sent from the user's account — is one
 * MailActionBatch with action "unsubscribe", so "recently cleaned" shows it next
 * to the archive it came with. It is NOT undoable: no list takes a POST back, and
 * a sent mail is sent. The batch is written settled (never RUNNING, so no
 * background run picks it up) with its undo window already closed, and
 * undoMailBatch refuses it as NOT_UNDOABLE. An item is not a "left the inbox"
 * action, so the spam-lane suppression ignores it.
 *
 * A handed-back browser link is not recorded: Klorn did not unsubscribe, the user
 * may on the list's page. Recording is fail-soft: the unsubscribe already
 * happened, and a ledger write that fails must not turn it into an error.
 */

import { unsubscribeActionsOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { captureDbFailure } from "../report-db-failure.js";
import type { MailActionSource } from "./mail-action-ledger.js";

export const UNSUBSCRIBE_LEDGER_ACTION = "unsubscribe";

/** One unsubscribe as tried: the mail whose header named the list, and how it went. */
export interface UnsubscribeLedgerEntry {
  emailId: string;
  providerMessageId: string;
  linkedInboxAccountId: string | null;
  ok: boolean;
  /** A fixed code for a refusal or failure (a cap, an HTTP status); never free text. */
  code?: string;
}

async function providersOf(userId: string, entries: readonly UnsubscribeLedgerEntry[]) {
  const ids = [...new Set(entries.flatMap((entry) => entry.linkedInboxAccountId ?? []))];
  if (ids.length === 0) return new Map<string, string>();
  const rows = await prisma.linkedInboxAccount.findMany({
    where: { userId, id: { in: ids } },
    select: { id: true, provider: true },
  });
  return new Map(rows.map((row) => [row.id, String(row.provider)]));
}

/**
 * Write one settled, non-undoable batch for these unsubscribes. The batch id, or
 * null when there was nothing to record or the write failed.
 */
export async function recordUnsubscribeBatch(
  userId: string,
  source: MailActionSource,
  entries: readonly UnsubscribeLedgerEntry[],
  now = new Date(),
): Promise<string | null> {
  if (entries.length === 0) return null;
  const succeeded = entries.filter((entry) => entry.ok).length;
  const failed = entries.length - succeeded;
  try {
    const providerOf = await providersOf(userId, entries);
    // One statement (the items nested): a batch is never left without its items.
    const batch = await prisma.mailActionBatch.create({
      data: {
        userId,
        action: UNSUBSCRIBE_LEDGER_ACTION,
        source,
        status: failed === 0 ? "DONE" : succeeded === 0 ? "FAILED" : "PARTIAL",
        requested: entries.length,
        succeeded,
        failed,
        // Closed from the start: there is nothing to undo.
        undoExpiresAt: now,
        items: {
          createMany: {
            data: entries.map((entry) => ({
              userId,
              emailId: entry.emailId,
              providerMessageId: entry.providerMessageId,
              linkedInboxAccountId: entry.linkedInboxAccountId,
              provider: entry.linkedInboxAccountId
                ? (providerOf.get(entry.linkedInboxAccountId) ?? "GOOGLE")
                : "GOOGLE",
              status: entry.ok ? "DONE" : "FAILED",
              failureCode: entry.ok ? null : (entry.code ?? "FAILED"),
            })),
          },
        },
      },
      select: { id: true },
    });
    return batch.id;
  } catch (err) {
    captureDbFailure("[UNSUBSCRIBE] ledger write failed", err, {
      tags: { scope: "email.unsubscribe.ledger" },
      extra: { userId },
    });
    return null;
  }
}

/**
 * For the routes that predate PR5 (POST /api/email/:id/unsubscribe and the
 * Subscriptions page's per-sender one): record a done unsubscribe too, but only
 * while the combined feature is open to the user, so with its flags off nothing
 * new is written.
 */
export async function recordUnsubscribeIfOpen(
  userId: string,
  email: { id: string; gmailId: string; linkedInboxAccountId: string | null },
): Promise<void> {
  if (!unsubscribeActionsOpenTo(userId)) return;
  await recordUnsubscribeBatch(userId, "UI", [
    {
      emailId: email.id,
      providerMessageId: email.gmailId,
      linkedInboxAccountId: email.linkedInboxAccountId,
      ok: true,
    },
  ]);
}
