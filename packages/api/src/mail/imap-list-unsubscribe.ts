/**
 * The List-Unsubscribe headers of an IMAP message (docs/design/mail-cleanup-actions.md,
 * PR5, design §6), behind LIST_UNSUBSCRIBE_ALL_PROVIDERS.
 *
 * The poll already asks for two top-level header fields (Content-Type and
 * Content-Transfer-Encoding) with BODY.PEEK[HEADER.FIELDS (...)]; with the flag
 * open to the mailbox's user it asks for `list-unsubscribe` and
 * `list-unsubscribe-post` in the same fetch item, so no extra round trip and no
 * extra message is read. The answer is read through the same byte budget as the
 * other readers of that block (MAX_HEADER_BYTES of it, as imap-body.ts and the
 * attachment check do), then parsed by the one List-Unsubscribe parser every
 * provider uses (list-unsubscribe.ts: bracketed entries only, first of each
 * scheme, entries over 2048 characters dropped). The values are
 * sender-controlled: NUL is stripped before they reach Postgres.
 *
 * With the flag off the fetch and the persisted fields are exactly what they were.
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

/** The header fields one FETCH asks for: the List-Unsubscribe pair only when asked to. */
export function imapHeaderFields(withListUnsubscribe: boolean): string[] {
  return withListUnsubscribe
    ? [...MIME_HEADER_FIELDS, ...LIST_UNSUBSCRIBE_HEADER_FIELDS]
    : [...MIME_HEADER_FIELDS];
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
