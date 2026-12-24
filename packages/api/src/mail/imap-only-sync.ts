/**
 * POST /api/email/sync for a user with no primary Google account whose mail is
 * in IMAP mailboxes. The route began with the primary Gmail sync, which throws
 * "Gmail not connected" for them, so the Sync button always failed.
 */

import { prisma } from "../db.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import {
  type ProviderFailureCode,
  type PublicFailure,
  providerFailureMessage,
} from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { summarizeUnsummarizedEmails, syncLinkedInboxesForUser } from "./email-sync.js";
import type { ImapPollNow } from "./imap-poll-now.js";

export interface ImapOnlySync {
  synced: number;
  newCount: number;
  source: "imap";
}

const FAILURE_CODE: Readonly<Record<NonNullable<ImapPollNow["failure"]>, ProviderFailureCode>> = {
  auth: "PROVIDER_AUTH_FAILED",
  unavailable: "PROVIDER_UNAVAILABLE",
};

/** Same floor as the Gmail path: mail stored earlier may still lack a summary. */
const SUMMARY_FLOOR = 10;

function summarizeInBackground(userId: string, newCount: number): void {
  summarizeUnsummarizedEmails(userId, Math.max(newCount, SUMMARY_FLOOR)).catch((err) => {
    logLlmFailure("[EMAIL-SYNC] background summarize failed", err, { ids: { userId } });
    // The daily budget line is expected back-pressure, not a fault.
    if (err instanceof Error && err.name === "DailyCostCapExceededError") return;
    captureLlmFailure("[EMAIL-SYNC] background summarize failed", err, {
      tags: { scope: "email.sync.summarize" },
      extra: { userId },
    });
  });
}

/**
 * The route's whole answer, or null when the user has a primary Google account
 * or no IMAP mailbox: the caller then runs the Gmail sync as before.
 */
export async function imapOnlySync(
  userId: string,
  poll: Promise<ImapPollNow>,
): Promise<ImapOnlySync | PublicFailure | null> {
  const primary = await prisma.userToken.findFirst({
    where: { userId, provider: "google" },
    select: { id: true },
  });
  if (primary) return null;
  const imap = await poll;
  if (imap.mailboxes === 0) return null;

  // A linked Google inbox beside the IMAP one keeps syncing as on the Gmail path.
  const linked = await syncLinkedInboxesForUser(userId).catch((err) => {
    logDbFailure("[EMAIL-SYNC] on-demand linked fan-out failed", err, { ids: { userId } });
    captureDbFailure("[EMAIL-SYNC] on-demand linked fan-out failed", err, {
      tags: { scope: "email.sync.linked" },
      extra: { userId },
    });
    return { newCount: 0 };
  });
  const newCount = imap.inserted + linked.newCount;
  summarizeInBackground(userId, newCount);

  if (imap.failure && newCount === 0) {
    const code = FAILURE_CODE[imap.failure];
    return { error: providerFailureMessage(code, "mail"), code };
  }
  return { synced: newCount, newCount, source: "imap" };
}
