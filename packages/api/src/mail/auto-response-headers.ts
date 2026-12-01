/**
 * RFC 3834 signals on a received mail: whether an unattended reply may answer
 * it at all (epic #1844, PR1b, the reply-loop guard).
 *
 * The headers are captured at ingest AS RECEIVED, into
 * EmailMessage.autoResponseHeaders, so the rule here can tighten later without
 * re-reading any mailbox. A row with nothing captured (an older row, or a
 * producer that does not read headers: IMAP, Outlook today) is UNKNOWN, and the
 * unattended guards treat unknown as "do not reply": a responder that cannot
 * see these headers cannot keep the RFC's promise not to answer machines.
 */

export interface AutoResponseHeaders {
  /** Auto-Submitted (RFC 3834 §5): anything but "no" is machine mail. */
  autoSubmitted: string | null;
  /** Precedence: bulk / list / junk / auto_reply (de facto, RFC 3834 §2). */
  precedence: string | null;
  /** List-Id (RFC 2919): mail to a list, never answered automatically. */
  listId: string | null;
  /** X-Autoreply / X-Autorespond: set by other responders on their replies. */
  xAutoreply: string | null;
  xAutorespond: string | null;
  /** X-Auto-Response-Suppress (Microsoft): the sender asked for no auto-reply. */
  xAutoResponseSuppress: string | null;
}

/** Longest header value kept (same ceiling as the v3 shadow signals). */
export const AUTO_RESPONSE_HEADER_MAX_CHARS = 500;

const FIELDS = {
  autoSubmitted: "Auto-Submitted",
  precedence: "Precedence",
  listId: "List-Id",
  xAutoreply: "X-Autoreply",
  xAutorespond: "X-Autorespond",
  xAutoResponseSuppress: "X-Auto-Response-Suppress",
} as const satisfies Record<keyof AutoResponseHeaders, string>;

const FIELD_KEYS = Object.keys(FIELDS) as (keyof AutoResponseHeaders)[];
const BULK_PRECEDENCE = new Set(["bulk", "list", "junk", "auto_reply"]);
// X-Auto-Response-Suppress values that cover an automatic reply. DR/NDR/RN/NRN
// only suppress delivery and read receipts, which an unattended reply is not.
const SUPPRESSES_AUTO_REPLY = new Set(["all", "autoreply", "oof"]);

/** Read the headers through the producer's own case-insensitive lookup. */
export function readAutoResponseHeaders(
  get: (headerName: string) => string | null | undefined,
): AutoResponseHeaders {
  const read = (name: string): string | null => {
    const value = get(name);
    return value ? value.slice(0, AUTO_RESPONSE_HEADER_MAX_CHARS) : null;
  };
  return {
    autoSubmitted: read(FIELDS.autoSubmitted),
    precedence: read(FIELDS.precedence),
    listId: read(FIELDS.listId),
    xAutoreply: read(FIELDS.xAutoreply),
    xAutorespond: read(FIELDS.xAutorespond),
    xAutoResponseSuppress: read(FIELDS.xAutoResponseSuppress),
  };
}

/**
 * The same headers from a Gmail payload. Every value of a repeated header is
 * kept, one per line.
 */
export function readGmailAutoResponseHeaders(
  headers: readonly { name?: string | null; value?: string | null }[],
): AutoResponseHeaders {
  return readAutoResponseHeaders((name) => {
    const values = headers
      .filter((h) => h.name?.toLowerCase() === name.toLowerCase() && h.value)
      .map((h) => h.value as string);
    return values.length > 0 ? values.join("\n") : null;
  });
}

/**
 * The stored column back as headers, or null (unknown) when nothing was
 * captured or the value is not exactly what readAutoResponseHeaders writes.
 */
export function parseStoredAutoResponseHeaders(value: unknown): AutoResponseHeaders | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const valid = FIELD_KEYS.every(
    (key) => key in record && (record[key] === null || typeof record[key] === "string"),
  );
  if (!valid) return null;
  const field = (key: keyof AutoResponseHeaders) => record[key] as string | null;
  return {
    autoSubmitted: field("autoSubmitted"),
    precedence: field("precedence"),
    listId: field("listId"),
    xAutoreply: field("xAutoreply"),
    xAutorespond: field("xAutorespond"),
    xAutoResponseSuppress: field("xAutoResponseSuppress"),
  };
}

/**
 * Every value of one header: a producer that saw the header more than once
 * (a relay or another responder appending its marker) stores them one per line.
 */
function valuesOf(field: string | null): string[] {
  return field === null ? [] : field.split("\n");
}

/** The first token of a structured header value, lowercased ("Auto-Replied; x" → "auto-replied"). */
function firstToken(value: string): string {
  return value.split(";")[0]?.trim().toLowerCase() ?? "";
}

/**
 * True when a machine sent this mail (RFC 3834 Auto-Submitted), whoever's
 * address it carries: on mail from the user's own address, the user did not
 * write it (Klorn's unattended reply, a vacation responder). Every value of a
 * repeated header counts. A stored blank value counts too, but the readers
 * here keep none: a header with no value reads as absent. Narrower than
 * forbidsAutoResponse: mail to a list is written by a person.
 */
export function isAutoSubmitted(headers: AutoResponseHeaders): boolean {
  return valuesOf(headers.autoSubmitted).some((value) => firstToken(value) !== "no");
}

/**
 * True when RFC 3834 (or the sender) says this mail must not get an automatic
 * reply. Every value of a repeated header counts, and a marker that is present
 * but blank is machine mail, not "absent": only a clear person-to-person mail
 * may be answered unattended.
 */
export function forbidsAutoResponse(headers: AutoResponseHeaders): boolean {
  if (isAutoSubmitted(headers)) return true;
  if (valuesOf(headers.precedence).some((value) => BULK_PRECEDENCE.has(firstToken(value)))) {
    return true;
  }
  if (headers.listId !== null || headers.xAutoreply !== null || headers.xAutorespond !== null) {
    return true;
  }
  return valuesOf(headers.xAutoResponseSuppress)
    .flatMap((value) => value.split(","))
    .some((token) => SUPPRESSES_AUTO_REPLY.has(token.trim().toLowerCase()));
}
