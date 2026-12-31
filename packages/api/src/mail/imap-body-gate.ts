/**
 * Which messages of the IMAP poll's window need their body downloaded.
 *
 * The poll reads its newest 50 messages every five minutes. It used to download the
 * whole TEXT of each one every time, although a stored row's body almost never
 * changes. Now it lists the window without bodies (UID, flags, envelope) and asks
 * here which UIDs to download:
 *   - every message that has no row yet. The rows themselves are the memory, not a
 *     "last UID" mark: a message whose persist failed has no row, so the next poll
 *     downloads it again, and a renumbered mailbox (step B2b re-keys its rows) is
 *     read in full once, with no extra state to reset;
 *   - at most BODY_RECHECKS_PER_POLL stored messages this process has not read in
 *     full yet, the newest first. A full read is what repairs an older row (text
 *     stored as raw MIME, a missing HTML body, attachments never listed, missing
 *     List-Unsubscribe targets), so it still happens, a few messages per poll.
 *
 * A stored message whose body does not come back is tried MAX_RECHECKS times per
 * process, so one the server cannot serve does not take the place of the others.
 */

import { formatImapMessageId } from "./imap-message-id.js";
import { type StoredMail, storedMails } from "./stored-mails.js";

export const BODY_RECHECKS_PER_POLL = 5;
const MAX_RECHECKS = 3;
const MAX_REMEMBERED = 20_000;

/** Messages read in full by this process, or how often a read came back incomplete. */
const reads = new Map<string, number>();

export interface BodyGateScope {
  userId: string;
  idPrefix: string;
  email: string;
  /** The live INBOX UIDVALIDITY: the same UID under another value is another message. */
  uidValidity: string | null;
  /** The headers asked for: opening LIST_UNSUBSCRIBE_ALL_PROVIDERS reads each row once more. */
  withListUnsubscribe: boolean;
}

function readKey(scope: BodyGateScope, uid: number): string {
  const id = formatImapMessageId(scope.idPrefix, scope.email, uid);
  return [scope.userId, id, scope.uidValidity ?? "", scope.withListUnsubscribe].join("\u0000");
}

/** Note a full read of a message: `complete` when nothing of it was missing. */
export function rememberBodyRead(scope: BodyGateScope, uid: number, complete: boolean): void {
  const key = readKey(scope, uid);
  const next = complete ? MAX_RECHECKS : (reads.get(key) ?? 0) + 1;
  if (!reads.has(key) && reads.size >= MAX_REMEMBERED) {
    const oldest = reads.keys().next().value;
    if (oldest !== undefined) reads.delete(oldest);
  }
  reads.set(key, next);
}

/**
 * The window's UIDs split into those to download and those whose flags are enough,
 * the latter with their stored row.
 */
export async function splitWindow(
  scope: BodyGateScope,
  uids: readonly number[],
): Promise<{ download: Set<number>; flagsOnly: Map<number, StoredMail> }> {
  const idOf = (uid: number) => formatImapMessageId(scope.idPrefix, scope.email, uid);
  const stored = await storedMails(scope.userId, uids.map(idOf));
  const recheck = uids
    .filter((uid) => stored.has(idOf(uid)))
    .map((uid) => ({ uid, tries: reads.get(readKey(scope, uid)) ?? 0 }))
    .filter(({ tries }) => tries < MAX_RECHECKS)
    .sort((a, b) => a.tries - b.tries || b.uid - a.uid)
    .slice(0, BODY_RECHECKS_PER_POLL)
    .map(({ uid }) => uid);
  const download = new Set([...uids.filter((uid) => !stored.has(idOf(uid))), ...recheck]);
  const flagsOnly = new Map<number, StoredMail>();
  for (const uid of uids) {
    const row = stored.get(idOf(uid));
    if (row && !download.has(uid)) flagsOnly.set(uid, row);
  }
  return { download, flagsOnly };
}

/** Test hook. */
export function resetBodyReads(): void {
  reads.clear();
}
