/**
 * One chunk of a mail action, and what it leaves behind in Klorn
 * (docs/design/mail-cleanup-actions.md, PR2). Shared by the inline run
 * (mail-actions.ts), the background drain (mail-action-drain.ts) and undo.
 *
 *   - Mail that left the inbox (trash, archive, spam) leaves Klorn: its row goes
 *     and its attention items close, as the single routes do (left-inbox.ts).
 *   - Not spam keeps the row and moves its labels back to the inbox.
 *   - The learning ledger is stamped only when the user picked the mails one by
 *     one (`explicit`), and only for trash and archive.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { resolveAttentionForEmails } from "../judge/attention-resolve.js";
import { noteEmailOutcomes } from "../judge/user-outcome.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  LEAVES_INBOX,
  type LedgerTarget,
  type MailAction,
  settleItems,
} from "./mail-action-ledger.js";
import { type ProviderStep, type RunOutcome, runProviderStep } from "./mail-action-runners.js";

/** At most this many mails run inside a request; more run in the background, this many at a time. */
export const INLINE_LIMIT = 100;

export const STEP_OF: Record<MailAction, ProviderStep> = {
  trash: "trash",
  archive: "archive",
  spam: "markSpam",
  not_spam: "unmarkSpam",
};

export const UNDO_STEP_OF: Record<MailAction, ProviderStep> = {
  trash: "untrash",
  archive: "unarchive",
  spam: "unmarkSpam",
  not_spam: "markSpam",
};

/**
 * Move one label on many rows in ONE statement (not spam, and its undo): no
 * read-modify-write per row, so a concurrent sync's label write is not lost.
 */
export async function relabelRows(
  userId: string,
  emailIds: readonly string[],
  change: { add: string; remove: string },
): Promise<void> {
  if (emailIds.length === 0) return;
  await prisma.$executeRaw(Prisma.sql`
    UPDATE "EmailMessage"
    SET "labels" = array_append(array_remove(array_remove("labels", ${change.remove}), ${change.add}), ${change.add}),
        "updatedAt" = now()
    WHERE "userId" = ${userId} AND "id" IN (${Prisma.join([...emailIds])})`);
}

/** Rows and attention items after the mails that went out. Fail-soft: the mail moved already. */
async function applyLocal(userId: string, action: MailAction, doneIds: string[]): Promise<void> {
  if (doneIds.length === 0) return;
  try {
    if (LEAVES_INBOX.has(action)) {
      await prisma.emailMessage.deleteMany({ where: { userId, id: { in: doneIds } } });
      await resolveAttentionForEmails(userId, doneIds);
    } else {
      await relabelRows(userId, doneIds, { add: "INBOX", remove: "SPAM" });
    }
  } catch (err) {
    logDbFailure("[MAIL-ACTIONS] local update after the provider failed", err, {
      level: "error",
      ids: { userId },
    });
    captureDbFailure("[MAIL-ACTIONS] local update after the provider failed", err, {
      tags: { scope: "mail-actions.local" },
      extra: { userId },
    });
  }
}

/** Run one chunk at the providers, record it, and apply it locally. */
export async function runChunk(
  userId: string,
  batchId: string,
  action: MailAction,
  targets: readonly LedgerTarget[],
  explicit: boolean,
): Promise<Map<string, RunOutcome>> {
  const outcomes = await runProviderStep(userId, STEP_OF[action], targets);
  await settleItems(userId, batchId, outcomes, "DONE", "FAILED");
  const done = [...outcomes].filter(([, outcome]) => outcome.ok).map(([id]) => id);
  await applyLocal(userId, action, done);
  if (explicit && (action === "trash" || action === "archive")) {
    // Trash counts as ARCHIVED, as on the single routes: the mail left the inbox.
    noteEmailOutcomes(userId, done, "ARCHIVED");
  }
  return outcomes;
}
