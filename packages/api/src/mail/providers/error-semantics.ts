/**
 * What a provider's `{ error }` means to a caller that falls back on it.
 *
 * Gmail and Outlook answer `{ error }` for the NOT-CONNECTED class only (missing
 * linked id, no usable token, a 401 or 403) and throw for everything else. The
 * trash and archive routes rely on that: on `{ error }` they remove the local row,
 * because the account cannot be reached and the row is all Klorn has.
 *
 * The IMAP providers (Naver, iCloud, generic IMAP) answer `{ error }` for EVERY
 * failure: a refused or unconfirmed MOVE, a UID that no longer names the message, a
 * renumbered mailbox, a busy or unreachable server. The message is still in the
 * mailbox, so a caller must not hide or delete its row on that answer (step B2).
 */

import { IMAP_PRESET_KEYS } from "../imap-preset-keys.js";
import type { InboxProviderName } from "../inbox-credentials.js";

const IMAP_FAMILY: ReadonlySet<InboxProviderName> = new Set<InboxProviderName>([
  "NAVER",
  "ICLOUD",
  "IMAP",
  ...IMAP_PRESET_KEYS,
]);

export function isImapFamily(provider: InboxProviderName): boolean {
  return IMAP_FAMILY.has(provider);
}

/**
 * Why an IMAP mailbox did not take a read or star change, or null. These
 * providers answer `{ error }` for every failure (refused, unconfirmed, a dead
 * password), and saying "done" then left Klorn and the mailbox apart until the
 * next poll put the old state back. Gmail's `{ error }` means "not connected",
 * which keeps its local-only update; `unsupported` does too.
 */
export function imapRefusal(provider: InboxProviderName, result: unknown): string | null {
  if (!isImapFamily(provider) || typeof result !== "object" || result === null) return null;
  const { error, unsupported } = result as { error?: unknown; unsupported?: unknown };
  return unsupported !== true && typeof error === "string" ? error : null;
}
