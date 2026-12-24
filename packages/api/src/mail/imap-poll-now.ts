/**
 * Poll one user's app-password IMAP mailboxes (Naver, iCloud, presets, generic)
 * now, for the Sync button (POST /api/email/sync). The button used to reach
 * Gmail only, so a Naver or iCloud user pressed it and nothing was fetched until
 * the next scheduler tick (imap-scheduler.ts, 5 min).
 *
 * It is the scheduler's own per-mailbox poll, so every guard still holds: the
 * in-flight lock, the login backoff, the host checks and the session deadline.
 * Two more keep the button from hammering a provider: a mailbox synced within
 * MIN_POLL_GAP_MS is left alone, and the caller waits POLL_WAIT_MS at most (the
 * poll then finishes on its own and wakes the clients). Like the first poll
 * after a connect it only runs in a process that also runs the scheduler,
 * because the in-flight lock is per process.
 */

import { featureOpenTo, IMAP_PRESETS_FLAGS } from "../config.js";
import { prisma } from "../db.js";
import { notifyConversationsUpdated } from "../notify/conversations-updated.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { isBackgroundAgentsDisabled } from "../scheduler-heartbeat.js";
import { syncImapAccountsForUser } from "./imap-accounts.js";
import { isImapPresetKey } from "./imap-preset-keys.js";
import { enabledImapProviderKeys, IMAP_PROVIDERS, type ImapProviderKey } from "./imap-providers.js";

/** A mailbox synced this recently is not logged into again by the button. */
export const MIN_POLL_GAP_MS = 30_000;
/** The longest the request waits; a slow mailbox finishes in the background. */
export const POLL_WAIT_MS = 20_000;

export interface ImapPollNow {
  /** The user's IMAP mailboxes of an enabled provider. */
  mailboxes: number;
  /** New mail stored before the caller stopped waiting. */
  inserted: number;
  /**
   * Why there is nothing to show, when NO mailbox could be read: every password
   * was refused ("auth"), or every poll failed ("unavailable"). Else null.
   */
  failure: "auth" | "unavailable" | null;
}

interface MailboxRow {
  id: string;
  provider: string;
  lastSyncedAt: Date | null;
}

const NOTHING: ImapPollNow = { mailboxes: 0, inserted: 0, failure: null };

/** Is this provider's poll open to the user (the scheduler's own rule)? */
export function imapPollOpenTo(userId: string, provider: string): boolean {
  return !isImapPresetKey(provider) || featureOpenTo(userId, IMAP_PRESETS_FLAGS);
}

interface Progress {
  inserted: number;
  failed: number;
}

async function pollRows(userId: string, rows: readonly MailboxRow[], progress: Progress) {
  // Serially, as the scheduler does: providers limit parallel logins from one IP.
  for (const row of rows) {
    if (row.lastSyncedAt && Date.now() - row.lastSyncedAt.getTime() < MIN_POLL_GAP_MS) continue;
    const provider = IMAP_PROVIDERS[row.provider as ImapProviderKey];
    if (!provider) continue;
    const result = await syncImapAccountsForUser(userId, provider, { rowId: row.id });
    if (!result) continue;
    progress.inserted += result.inserted;
    if (result.errors > 0 && result.fetched === 0) progress.failed += 1;
    if (result.inserted > 0) notifyConversationsUpdated(userId);
  }
}

function reportPollFailure(userId: string, err: unknown): void {
  logDbFailure("[imap] on-demand poll failed", err, { ids: { userId } });
  captureDbFailure("[imap] on-demand poll failed", err, {
    tags: { scope: "imap-poll-now" },
    extra: { userId },
  });
}

/** Never rejects: a failure is logged, reported and answered as `failure`. */
export async function pollImapMailboxesNow(userId: string): Promise<ImapPollNow> {
  let rows: MailboxRow[] = [];
  try {
    const found = await prisma.linkedInboxAccount.findMany({
      where: { userId, provider: { in: enabledImapProviderKeys() } },
      orderBy: { createdAt: "asc" },
      select: { id: true, provider: true, lastSyncedAt: true },
    });
    rows = found.filter((row) => imapPollOpenTo(userId, row.provider));
    if (rows.length === 0) return NOTHING;
    if (isBackgroundAgentsDisabled()) return { ...NOTHING, mailboxes: rows.length };

    const progress: Progress = { inserted: 0, failed: 0 };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = pollRows(userId, rows, progress);
    // Past the wait nobody awaits the poll any more: its failure is reported here.
    let waiting = true;
    poll.catch((err) => {
      if (!waiting) reportPollFailure(userId, err);
    });
    try {
      await Promise.race([
        poll,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, POLL_WAIT_MS);
        }),
      ]);
    } finally {
      waiting = false;
      clearTimeout(timer);
    }

    // A refused password pauses the poll without an error, so ask the rows.
    const refused = await prisma.linkedInboxAccount.count({
      where: { userId, id: { in: rows.map(({ id }) => id) }, needsReconnect: true },
    });
    const unreadable = Math.max(refused, progress.failed) >= rows.length;
    const failure = !unreadable ? null : refused >= rows.length ? "auth" : "unavailable";
    return { mailboxes: rows.length, inserted: progress.inserted, failure };
  } catch (err) {
    reportPollFailure(userId, err);
    return { mailboxes: rows.length, inserted: 0, failure: "unavailable" };
  }
}
