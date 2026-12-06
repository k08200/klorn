import { setTimeout as delay } from "node:timers/promises";
import { logDbFailure } from "../report-db-failure.js";
import { readGmailLabels } from "./gmail-label-actions.js";
import type { LedgerTarget, MailAction } from "./mail-action-ledger.js";
import type { RunOutcome } from "./mail-action-runners.js";
import { findMove, type MoveRoleName } from "./providers/imap-moved.js";
import { outlookActionAtDestination } from "./providers/outlook.js";

export interface RecoveryTarget extends LedgerTarget {
  updatedAt: Date;
}

const IMAP_ROLE: Partial<Record<MailAction, MoveRoleName>> = {
  trash: "TRASH",
  archive: "ARCHIVE",
  spam: "JUNK",
};
const READ_CONCURRENCY = 4;
const READ_RETRY_DELAY_MS = 500;
const UNCERTAIN: RunOutcome = { ok: false, code: "RECOVERY_UNCERTAIN" };

function gmailAtDestination(action: MailAction, labels: readonly string[]): boolean {
  const inbox = labels.includes("INBOX");
  const spam = labels.includes("SPAM");
  const trash = labels.includes("TRASH");
  switch (action) {
    case "trash":
      return trash;
    case "archive":
      return !inbox && !spam && !trash;
    case "spam":
      return spam && !inbox && !trash;
    case "not_spam":
      return inbox && !spam && !trash;
  }
}

async function atDestination(
  userId: string,
  action: MailAction,
  target: RecoveryTarget,
): Promise<boolean> {
  const { linkedInboxAccountId, providerMessageId, provider } = target;
  if (provider === "GOOGLE") {
    const labels = await readGmailLabels(userId, providerMessageId, linkedInboxAccountId);
    return labels !== null && gmailAtDestination(action, labels);
  }
  if (provider === "OUTLOOK") {
    return outlookActionAtDestination(userId, providerMessageId, linkedInboxAccountId, action);
  }
  const role = IMAP_ROLE[action];
  if (provider === "KLORN" || !role || !linkedInboxAccountId) return false;
  // IMAP UIDs change at MOVE. Only a receipt written since this attempt pins
  // the destination UID. Absence from the source (or a matching header) is not proof.
  return Boolean(
    await findMove({ userId, linkedInboxAccountId }, providerMessageId, role, target.updatedAt),
  );
}

async function reconcileOne(
  userId: string,
  action: MailAction,
  target: RecoveryTarget,
): Promise<RunOutcome> {
  try {
    const verified = await atDestination(userId, action, target).catch(async (err) => {
      const status =
        (err as { graphStatus?: unknown; response?: { status?: unknown } } | null)?.graphStatus ??
        (err as { response?: { status?: unknown } } | null)?.response?.status;
      if (typeof status === "number" && status < 500 && status !== 429) throw err;
      await delay(READ_RETRY_DELAY_MS);
      return atDestination(userId, action, target);
    });
    return verified ? { ok: true } : UNCERTAIN;
  } catch (err) {
    logDbFailure("[MAIL-ACTIONS] could not verify interrupted move", err, {
      ids: { userId, emailId: target.emailId, provider: target.provider },
    });
    return UNCERTAIN;
  }
}

/** A previous write may have reached the provider. Recovery only reads its outcome. */
export async function reconcileAction(
  userId: string,
  action: MailAction,
  targets: readonly RecoveryTarget[],
): Promise<Map<string, RunOutcome>> {
  const outcomes = new Map<string, RunOutcome>();
  for (let i = 0; i < targets.length; i += READ_CONCURRENCY) {
    const group = targets.slice(i, i + READ_CONCURRENCY);
    const results = await Promise.all(group.map((target) => reconcileOne(userId, action, target)));
    for (const [index, target] of group.entries()) outcomes.set(target.emailId, results[index]);
  }
  return outcomes;
}
