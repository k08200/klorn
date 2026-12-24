/**
 * The List-Unsubscribe headers of an IMAP message (docs/design/mail-cleanup-actions.md,
 * PR5, design §6), behind LIST_UNSUBSCRIBE_ALL_PROVIDERS.
 *
 * The poll already asks for two top-level header fields (Content-Type and
 * Content-Transfer-Encoding) with BODY.PEEK[HEADER.FIELDS (...)]; it asks for
 * `list-unsubscribe` and
 * `list-unsubscribe-post` in the same fetch item, so no extra round trip and no
 * extra message is read. The answer is read through the same byte budget as the
 * other readers of that block (MAX_HEADER_BYTES of it, as imap-body.ts and the
 * attachment check do), then parsed by the one List-Unsubscribe parser every
 * provider uses (list-unsubscribe.ts: bracketed entries only, first of each
 * scheme, entries over 2048 characters dropped). The values are
 * sender-controlled: NUL is stripped before they reach Postgres.
 *
 * With the flag closed to the mailbox's user, only whether the header was there is
 * stored (EmailMessage.hasListHeader, evidence for auto-tidy): no unsubscribe
 * target is, so the judge and every unsubscribe action stay as they were.
 */

import { MAX_HEADER_BYTES, parseHeaderLines } from "./imap-body.js";
import { parseListUnsubscribe } from "./list-unsubscribe.js";
import { stripNul } from "./text-normalize.js";

/** What a MIME decoder needs: BODY[TEXT] carries no top-level headers (imap-body.ts). */
export const MIME_HEADER_FIELDS = ["content-type", "content-transfer-encoding"] as const;
/** RFC 2369 and RFC 8058. */
export const LIST_UNSUBSCRIBE_HEADER_FIELDS = [
  "list-unsubscribe",
  "list-unsubscribe-post",
] as const;

/** The header fields one FETCH asks for: always the List-Unsubscribe pair too. */
export function imapHeaderFields(): string[] {
  return [...MIME_HEADER_FIELDS, ...LIST_UNSUBSCRIBE_HEADER_FIELDS];
}

export interface ImapListUnsubscribeFields {
  hasListUnsubscribe: boolean;
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
  listUnsubscribeOneClick: boolean;
}

const nulFree = (value: string | null): string | null => (value === null ? null : stripNul(value));

/**
 * The persisted List-Unsubscribe fields of one fetched message's header block, or
 * null when the block is missing (the fetch lost it): the caller then leaves the
 * stored columns alone rather than clearing them.
 */
export function listUnsubscribeFromImapHeaders(
  headers: Buffer | undefined,
): ImapListUnsubscribeFields | null {
  if (!headers?.length) return null;
  const fields = parseHeaderLines(headers.subarray(0, MAX_HEADER_BYTES).toString("latin1"));
  const header = fields.get("list-unsubscribe") ?? null;
  const parsed = parseListUnsubscribe(header, fields.get("list-unsubscribe-post") ?? null);
  return {
    hasListUnsubscribe: Boolean(header),
    listUnsubscribeMailto: nulFree(parsed.mailto),
    listUnsubscribeUrl: nulFree(parsed.url),
    listUnsubscribeOneClick: parsed.oneClick,
  };
}
