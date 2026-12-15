/**
 * Readable text out of a Gmail API message payload, for the assistant's
 * read_email / read_thread tools.
 *
 * Gmail's `format: "full"` hands back the MIME tree with each leaf's
 * Content-Transfer-Encoding already undone, but the bytes are still in the
 * part's own charset and wrapped in base64url. Real mail nests the text
 * arbitrarily (multipart/mixed → multipart/related → multipart/alternative →
 * text/*), and plenty of it is HTML-only, so a top-level `text/plain` lookup
 * returns nothing for a large share of legitimate mail. This walks the whole
 * tree: inside an alternative it picks ONE rendition (plain over HTML); inside
 * any other multipart it joins every inline text leaf in order. Attachments are
 * reported by name and never read as body text.
 *
 * Pure: no I/O, no Gmail client, so the walk is unit-testable from fixtures.
 */

import type { gmail_v1 } from "googleapis";
import { coercePlainBody, htmlToPlainText, trimBlanksBeforeNewlines } from "./email-text.js";

type Part = gmail_v1.Schema$MessagePart;
type HeaderList = ReadonlyArray<{ name?: string | null; value?: string | null }> | null | undefined;

/** Deeper than any real mail; a crafted message can't recurse us without bound. */
export const MAX_MIME_DEPTH = 12;
/** Attachment names reported per message (the rest are counted, not listed). */
const MAX_ATTACHMENT_NAMES = 30;

export type BodyFormat = "plain" | "html" | "none";

export interface ExtractedMessageText {
  /** Readable text, whitespace-normalized; "" when the message has none. */
  text: string;
  /** Where `text` came from: a text/plain leaf, HTML converted to text, or nothing. */
  format: BodyFormat;
  /** Filenames of attachment parts (inline images without a name are skipped). */
  attachments: string[];
}

/** Case-insensitive header lookup; "" when absent. */
export function headerValue(headers: HeaderList, name: string): string {
  const lower = name.toLowerCase();
  return headers?.find((h) => h.name?.toLowerCase() === lower)?.value ?? "";
}

/** The `charset` parameter of a part's Content-Type, lowercased; null when absent. */
export function partCharset(part: Part): string | null {
  const contentType = headerValue(part.headers, "Content-Type");
  const match = /;\s*charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType);
  return match?.[1] ? match[1].toLowerCase() : null;
}

/** Gmail's base64url body data → bytes. Tolerates standard base64 and missing padding. */
export function decodeBase64UrlBytes(data: string): Buffer {
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/**
 * Bytes → string in the declared charset (euc-kr, iso-2022-jp, shift_jis,
 * windows-1252, …, via WHATWG TextDecoder labels). An unknown or missing label
 * falls back to UTF-8, which is what nearly all modern mail is anyway.
 */
export function decodeBytes(bytes: Uint8Array, charset: string | null): string {
  const label = charset && charset !== "us-ascii" ? charset : "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    // RangeError: a label TextDecoder doesn't know (e.g. "x-unknown").
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * Collapse the whitespace HTML conversion and quoted-printable soft breaks
 * leave behind: CRLF → LF, runs of spaces/tabs/nbsp → one space, no blanks at
 * line ends or starts, at most one empty line in a row. Every pattern is a
 * single-character class, so the cost stays linear in the input.
 */
export function normalizeWhitespace(text: string): string {
  const spaced = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t ​]+/g, " ")
    .replace(/\n /g, "\n");
  return trimBlanksBeforeNewlines(spaced)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** `text` cut at `max` characters (on a line or word break when one is near). */
export function capText(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  let cut = text.slice(0, max);
  const lastBreak = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
  if (lastBreak > max * 0.8) cut = cut.slice(0, lastBreak);
  return { text: `${cut.trimEnd()}\n[…truncated]`, truncated: true };
}

function isAttachment(part: Part): boolean {
  if (part.filename?.trim()) return true;
  return /^\s*attachment\b/i.test(headerValue(part.headers, "Content-Disposition"));
}

function mimeOf(part: Part): string {
  return (part.mimeType ?? "").toLowerCase();
}

function leafText(part: Part): string {
  const data = part.body?.data;
  if (!data) return "";
  return decodeBytes(decodeBase64UrlBytes(data), partCharset(part));
}

interface Rendered {
  text: string;
  format: BodyFormat;
}

const EMPTY: Rendered = { text: "", format: "none" };

function renderPart(part: Part, depth: number): Rendered {
  if (depth > MAX_MIME_DEPTH || isAttachment(part)) return EMPTY;
  const mime = mimeOf(part);

  if (mime === "text/plain") {
    const raw = leafText(part);
    // Some senders put HTML source in the text/plain part (email-text.ts
    // coercePlainBody): convert it rather than show tag soup.
    const text = coercePlainBody(raw, null) ?? "";
    return text.trim() ? { text, format: "plain" } : EMPTY;
  }
  if (mime === "text/html") {
    const text = htmlToPlainText(leafText(part));
    return text.trim() ? { text, format: "html" } : EMPTY;
  }

  const children = part.parts ?? [];
  if (children.length === 0) {
    // A non-multipart root whose mimeType is missing but carries data: treat it
    // as text, the way Gmail itself renders it.
    if (!mime && part.body?.data) {
      const text = leafText(part);
      return text.trim() ? { text, format: "plain" } : EMPTY;
    }
    return EMPTY;
  }

  if (mime === "multipart/alternative") {
    // One rendition of the same content: the plain one when there is one.
    const renditions = children.map((child) => renderPart(child, depth + 1));
    return (
      renditions.find((r) => r.format === "plain") ??
      renditions.find((r) => r.format === "html") ??
      EMPTY
    );
  }

  // multipart/mixed, /related, /signed, /report, message/rfc822, …: every inline
  // text leaf, in order (a forwarded message's text follows the cover note).
  const rendered = children.map((child) => renderPart(child, depth + 1)).filter((r) => r.text);
  if (rendered.length === 0) return EMPTY;
  return {
    text: rendered.map((r) => r.text).join("\n\n"),
    format: rendered.some((r) => r.format === "plain") ? "plain" : "html",
  };
}

function collectAttachmentNames(part: Part, depth: number, out: string[]): void {
  if (depth > MAX_MIME_DEPTH || out.length >= MAX_ATTACHMENT_NAMES) return;
  const name = part.filename?.trim();
  if (name) out.push(name.slice(0, 200));
  for (const child of part.parts ?? []) collectAttachmentNames(child, depth + 1, out);
}

/** Readable body text + attachment names for one Gmail message payload. */
export function extractGmailText(payload: Part | null | undefined): ExtractedMessageText {
  if (!payload) return { text: "", format: "none", attachments: [] };
  const rendered = renderPart(payload, 0);
  const attachments: string[] = [];
  collectAttachmentNames(payload, 0, attachments);
  return {
    text: normalizeWhitespace(rendered.text),
    format: rendered.text ? rendered.format : "none",
    attachments,
  };
}

/**
 * Readable text for a row synced to the local mirror (IMAP / Outlook / Klorn
 * mailboxes, or a Gmail row when the live fetch is unavailable): the plain body
 * unless it is really HTML source, else the HTML converted to text.
 */
export function storedBodyText(
  body: string | null | undefined,
  htmlBody: string | null | undefined,
): { text: string; format: BodyFormat } {
  const plain = coercePlainBody(body ?? null, htmlBody ?? null);
  if (plain?.trim()) return { text: normalizeWhitespace(plain), format: "plain" };
  if (htmlBody?.trim()) {
    const text = normalizeWhitespace(htmlToPlainText(htmlBody));
    if (text) return { text, format: "html" };
  }
  return { text: "", format: "none" };
}
