/**
 * Unlinking an inbox (or disconnecting the primary Google account) ends the
 * per-contact approvals given on it (epic #1844, "per-contact consent"):
 * revokedReason INBOX_UNLINKED, rows kept for the audit trail.
 *
 * Called BEFORE the inbox is deleted, and strict: a failure is thrown, so the
 * unlink stops and the user retries. An approval can therefore never survive
 * a disconnect (and revive if the same account is reconnected as primary).
 * Revoking an inbox that then fails to delete is the safe direction: the user
 * can approve again.
 *
 * By connection, not by mailbox: when the same mailbox is also connected
 * another way (autonomy-inboxes.ts), the approvals given there stay, because
 * the user still has that inbox in Klorn. Removing a person is per mailbox
 * (revokeGrant).
 */

import { revokeInboxGrants } from "./autonomy-grants.js";

export async function revokeGrantsBeforeUnlink(
  userId: string,
  inboxes: readonly string[],
): Promise<void> {
  await revokeInboxGrants(userId, inboxes);
}
