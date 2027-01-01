/**
 * Gmail API fetch + message parsing (M3 decomposition, extracted from
 * email-sync.ts). Turns Gmail API responses into the GmailRawEmail shape the
 * persist layer consumes, including attachment text extraction. No DB writes;
 * must NOT import email-sync.ts (would cycle).
 */

import { type gmail_v1, google } from "googleapis";
import { endIfBrokenOff, endIfStopping, untilBrokenOff } from "../handover/stop-signal.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { Semaphore } from "../semaphore.js";
import { extractAttachmentContentIsolated } from "./attachment-extract-isolated.js";
import { type AutoResponseHeaders, readGmailAutoResponseHeaders } from "./auto-response-headers.js";
import { isPlainAddress, parseAddress } from "./email-address.js";
import { isReadableEmailAttachment } from "./email-attachment-text.js";
import type { RawEmailAttachment } from "./email-attachments.js";
import { htmlToPlainText } from "./email-text.js";
import {
  getAuthedClient,
  isGoogleAuthError,
  isGoogleNotFoundError,
  markGoogleTokenForReconnect,
} from "./gmail.js";
import { parseListUnsubscribe } from "./list-unsubscribe.js";

// Gmail has no batch endpoint for messages.get, so each message is a separate
// round-trip. Fetching them serially makes a 30-message sync take 30× the
// per-call latency; bound concurrency instead. 8 keeps well under Gmail's
// per-user quota (250 units/s; messages.get = 5 units → 50/s ceiling).
const GMAIL_FETCH_CONCURRENCY = 8;

export interface GmailRawEmail {
  gmailId: string;
  // Gmail always has a thread; IMAP producers (Naver) have none — null keeps
  // their rows out of thread grouping instead of collapsing into one "".
  threadId: string | null;
  from: string;
  to: string;
  cc: string;
  subject: string;
  snippet: string;
  body: string;
  htmlBody: string;
  labels: string[];
  isRead: boolean;
  isStarred: boolean;
  receivedAt: Date;
  attachments: RawEmailAttachment[];
  // Bulk/automated-mail marker: present on newsletters, notification relays,
  // and appointment systems. Read by the commitment-mining gate. Optional so
  // non-Gmail producers and older fixtures don't have to set it.
  hasListUnsubscribe?: boolean;
  // Parsed List-Unsubscribe targets (RFC 2369 / RFC 8058), persisted so the
  // unsubscribe endpoint and the re-judge paths can act without re-fetching.
  // Optional for the same non-Gmail-producer reason as hasListUnsubscribe.
  listUnsubscribeMailto?: string | null;
  listUnsubscribeUrl?: string | null;
  listUnsubscribeOneClick?: boolean;
  // The receiving server's SPF, DKIM and DMARC verdicts, already whitelisted
  // (mail/klorn-inbound-map.ts). Only the Klorn mailbox has them; written on
  // create only, into EmailMessage.authentication.
  authentication?: { spf: string; dkim: string; dmarc: string } | null;
  // The RFC 5322 Message-ID the IMAP poll read from the envelope (imap-envelope.ts
  // envelopeMessageId), so a message moved out of INBOX in another client can still
  // be found for its attachments (attachment-bytes.ts). Written on create, and once
  // on a re-sync of a row that has none. Gmail and Outlook leave it out (null rows).
  messageIdHeader?: string | null;
  // Whether the mail came with a List-Unsubscribe header, from the IMAP poll only.
  // Stored for auto-tidy; hasListUnsubscribe above is what the judge reads.
  hasListHeader?: boolean;
  // Header signals for the attention engine v3 facts shadow
  // (judge/v3/pre-facts.ts). In memory only, never persisted. Gmail-only, so
  // optional for the same reason as hasListUnsubscribe.
  listId?: string | null;
  precedence?: string | null;
  autoSubmitted?: string | null;
  /** Raw Date header, kept for its UTC offset; parsed before any prompt use. */
  dateHeader?: string | null;
  /** A text/calendar part or .ics attachment anywhere in the MIME tree. */
  hasCalendarInvite?: boolean;
  /** Gmail's DMARC verdict for the From domain (gmailDmarcPass); null = none. */
  dmarcPass?: boolean | null;
  /**
   * The RFC 3834 headers as received, persisted on create into
   * EmailMessage.autoResponseHeaders for the unattended reply guards. Set by
   * the producers that read headers (Gmail, the Klorn mailbox); absent (IMAP,
   * Outlook) stays null, which the guards read as unknown and refuse.
   */
  autoResponseHeaders?: AutoResponseHeaders | null;
}

/** Longest header value kept for the shadow signals. */
const SHADOW_HEADER_MAX_CHARS = 500;
const SHADOW_MIME_MAX_DEPTH = 10;

type HeaderList = ReadonlyArray<{ name?: string | null; value?: string | null }>;
type MimePart = {
  mimeType?: string | null;
  filename?: string | null;
  parts?: MimePart[] | null;
};

function isCalendarPart(part: MimePart): boolean {
  const mime = (part.mimeType ?? "").toLowerCase();
  return (
    mime === "text/calendar" ||
    mime === "application/ics" ||
    (part.filename ?? "").toLowerCase().endsWith(".ics")
  );
}

function hasCalendarPart(part: MimePart, depth: number): boolean {
  if (depth > SHADOW_MIME_MAX_DEPTH) return false;
  if (isCalendarPart(part)) return true;
  return (part.parts ?? []).some((child) => hasCalendarPart(child, depth + 1));
}

const GMAIL_AUTHSERV_ID = "mx.google.com";

/** The domain of the From header's one parseable mailbox, or "" (same strict
 * parser the relationship snapshot keys on, so both judge the same address). */
function fromMailboxDomain(from: string): string {
  const address = parseAddress(from.slice(0, SHADOW_HEADER_MAX_CHARS)).trim().toLowerCase();
  if (!isPlainAddress(address)) return "";
  return address.slice(address.lastIndexOf("@") + 1);
}

// The whole dmarc segment, anchored: a "dmarc=pass" inside another method's
// value or comment (spf/dkim carry sender-chosen text) never matches.
const DMARC_SEGMENT_RE = /^dmarc=(\w+)(?:\s*\([^()]*\))?\s+header\.from=([a-z0-9.-]+)$/;

/**
 * Gmail's own DMARC verdict for the From domain: the FIRST Authentication-Results
 * header (the receiving server prepends its own; anything below it may be
 * sender-written) with authserv-id mx.google.com, exactly one result segment
 * that is a whole `dmarc=… header.from=…`, and header.from equal to the From
 * mailbox's domain. null when Gmail left no usable verdict.
 *
 * A pass is trusted only when it is the ONLY mx.google.com verdict and stands
 * where Gmail's delivery writes it (verdictFollowsGmailDelivery). Otherwise
 * there is no verdict. A fail stays a fail. A From longer than
 * the parsed limit has no verdict (the domain checked must be the one the
 * sweep replies to).
 */
export function gmailDmarcPass(headers: HeaderList): boolean | null {
  const verdict = firstGmailDmarcVerdict(headers);
  if (verdict !== true) return verdict;
  const gmailVerdicts = headers.filter(
    (h) =>
      h.name?.toLowerCase() === "authentication-results" &&
      (h.value ?? "").split(";")[0]?.trim().toLowerCase() === GMAIL_AUTHSERV_ID,
  );
  return gmailVerdicts.length === 1 && verdictFollowsGmailDelivery(headers) ? true : null;
}

// One Received hop, comments removed: who took the mail in. "from" is a single
// token, so text a sending server chose cannot stand in for the "by" part.
const RECEIVED_BY_RE = /^(?:from \S+ )?by (\S+) with /;
const GMAIL_INTERNAL_HOP_RE = /^2002:[0-9a-f:]+$/;

/**
 * Whether the first Authentication-Results sits where Gmail's own delivery puts
 * it: below Gmail's internal hops and directly after the hop taken in by
 * mx.google.com, with no other server's hop above it. Any layout we do not
 * recognise is no.
 */
function verdictFollowsGmailDelivery(headers: HeaderList): boolean {
  const verdictAt = headers.findIndex((h) => h.name?.toLowerCase() === "authentication-results");
  const hops = headers
    .slice(0, Math.max(verdictAt, 0))
    .filter((h) => h.name?.toLowerCase() === "received")
    .map((h) => {
      const hop = (h.value ?? "")
        .slice(0, 2000)
        .toLowerCase()
        .replace(/\([^()]*\)/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return RECEIVED_BY_RE.exec(hop)?.[1] ?? "";
    });
  return (
    hops.at(-1) === GMAIL_AUTHSERV_ID &&
    hops.slice(0, -1).every((by) => GMAIL_INTERNAL_HOP_RE.test(by))
  );
}

function firstGmailDmarcVerdict(headers: HeaderList): boolean | null {
  const first = headers.find((h) => h.name?.toLowerCase() === "authentication-results");
  const value = (first?.value ?? "").slice(0, 2000).toLowerCase();
  const [authserv, ...segments] = value.split(";").map((seg) => seg.replace(/\s+/g, " ").trim());
  if (authserv !== GMAIL_AUTHSERV_ID) return null;
  const dmarc = segments.filter((seg) => seg.startsWith("dmarc="));
  if (dmarc.length !== 1) return null;
  const m = DMARC_SEGMENT_RE.exec(dmarc[0] ?? "");
  if (!m) return null;
  const from = headers.find((h) => h.name?.toLowerCase() === "from")?.value ?? "";
  if (from.length > SHADOW_HEADER_MAX_CHARS) return null;
  const domain = fromMailboxDomain(from);
  if (!domain) return null;
  return m[1] === "pass" && m[2] === domain;
}

/** The header signals the v3 facts shadow reads, from a Gmail message. */
export function readShadowHeaders(headers: HeaderList, payload: MimePart) {
  const get = (name: string): string | null => {
    const value = headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value;
    return value ? value.slice(0, SHADOW_HEADER_MAX_CHARS) : null;
  };
  return {
    listId: get("List-Id"),
    precedence: get("Precedence"),
    autoSubmitted: get("Auto-Submitted"),
    dateHeader: get("Date"),
    hasCalendarInvite: hasCalendarPart(payload, 0),
    dmarcPass: gmailDmarcPass(headers),
    autoResponseHeaders: readGmailAutoResponseHeaders(headers),
  };
}

function decodeBase64Url(data: string): Buffer {
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

// A present-but-RFC-violating Date header yields an Invalid Date, which Prisma
// rejects on create — so the whole email would be dropped from the DB/inbox/
// firewall. Fall back to now() instead, so a malformed header degrades to a
// slightly-off timestamp rather than a silently missing message.
function parseReceivedAt(dateStr: string | null | undefined): Date {
  if (!dateStr) return new Date();
  const parsed = new Date(dateStr);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function collectParts(part: gmail_v1.Schema$MessagePart): gmail_v1.Schema$MessagePart[] {
  const parts = [part];
  for (const child of part.parts ?? []) {
    parts.push(...collectParts(child));
  }
  return parts;
}

/// The part's MIME Content-ID, without the angle brackets ("<x@y>" → "x@y").
/// Null when the header is absent. Exported for the harness.
export function extractContentId(part: gmail_v1.Schema$MessagePart): string | null {
  const raw = part.headers?.find((h) => h.name?.toLowerCase() === "content-id")?.value;
  if (!raw) return null;
  const stripped = raw.trim().replace(/^<|>$/g, "").trim();
  // Control characters are invalid in a Content-ID (RFC 2045) and would only
  // ever appear in a crafted header — treat the whole header as absent rather
  // than storing a value that can break the DB insert or URL round-trip.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional reject filter
  if (/[\u0000-\u001f\u007f]/.test(stripped)) return null;
  return stripped || null;
}

async function extractAttachmentsFromPayload(
  gmail: gmail_v1.Gmail,
  messageId: string,
  payload: gmail_v1.Schema$MessagePart,
): Promise<RawEmailAttachment[]> {
  const attachments: RawEmailAttachment[] = [];
  const parts = collectParts(payload).filter((part) => part.filename || part.body?.attachmentId);
  const usedKeys = new Set<string>();

  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    // Inline (cid:) images usually ship WITHOUT a filename — skipping
    // filename-less parts silently dropped every inline asset before
    // 2026-08-15. A part is worth keeping when it has a filename OR a
    // Content-ID; the synthesized name keeps the storage contract intact.
    const contentId = extractContentId(part);
    const mimeType = part.mimeType || "application/octet-stream";
    const inlineOnly = !part.filename?.trim() && !!contentId;
    // Filename-less cid parts are captured solely so src="cid:…" can resolve
    // to bytes later — anything that is not an actual image is useless for
    // that and only widens the attack/cost surface (sender-declared MIME is
    // untrusted), so it keeps the pre-2026-08-15 skip behavior.
    if (inlineOnly && !mimeType.startsWith("image/")) continue;
    const filename = part.filename?.trim() || (contentId ? `inline-${contentId}` : "");
    if (!filename) continue;

    const gmailAttachmentId = part.body?.attachmentId || `${messageId}:${index}:${filename}`;
    // Gmail re-mints attachmentId on every messages.get; partId is immutable
    // per message, so it is the identity the upsert keys on. The root part's
    // partId is "", and the walk order is fixed, so the position is stable too.
    // A repeated partId (never seen, but the upsert would let the second part
    // overwrite the first row) gets its position appended to stay distinct.
    const baseKey = part.partId || `index:${index}`;
    const partKey = usedKeys.has(baseKey) ? `${baseKey}#${index}` : baseKey;
    usedKeys.add(partKey);
    const size = typeof part.body?.size === "number" ? part.body.size : null;

    let contentText: string | null = null;
    // Inline-only images are fetched lazily by the /inline/:cid endpoint —
    // extracting content here would both add a Gmail fetch per logo/banner at
    // sync time and enqueue every one of them (contentText != null ⇒ PENDING)
    // into the per-user LLM attachment analysis, a sender-controlled cost.
    const shouldFetch = !inlineOnly && isReadableEmailAttachment(filename, mimeType, size);
    if (shouldFetch) {
      try {
        let data = part.body?.data || "";
        if (!data && part.body?.attachmentId) {
          const attachment = await gmail.users.messages.attachments.get({
            userId: "me",
            messageId,
            id: part.body.attachmentId,
          });
          data = attachment.data.data || "";
        }
        if (data) {
          const read = extractAttachmentContentIsolated(decodeBase64Url(data), filename, mimeType);
          contentText = (await untilBrokenOff(read)).text;
        }
      } catch {
        endIfBrokenOff();
        contentText = null;
      }
    }

    attachments.push({
      gmailAttachmentId,
      partKey,
      filename,
      mimeType,
      size,
      contentId,
      contentText,
    });
  }

  return attachments;
}

async function parseGmailMessageDetail(
  gmail: gmail_v1.Gmail,
  messageId: string,
  detail: gmail_v1.Schema$Message,
  // Thread reads want text only: downloading attachment bytes for every
  // message in a thread costs a multiple of the fetch and feeds nothing the
  // reasoning needs.
  opts?: { skipAttachments?: boolean },
): Promise<GmailRawEmail> {
  const headers = detail.payload?.headers || [];
  const getHeader = (name: string) =>
    headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || "";

  let body = "";
  let htmlBody = "";
  const payload = detail.payload;
  const decodePartBody = (data: string): string => decodeBase64Url(data).toString("utf-8");
  const attachments: RawEmailAttachment[] = [];

  // Recursive MIME walk: real mail nests text parts arbitrarily deep
  // (multipart/mixed → multipart/alternative → text/*). The old one-level
  // walk missed those, leaving body="" for a lot of legitimate mail.
  const MAX_MIME_DEPTH = 10;
  const walkParts = (parts: gmail_v1.Schema$MessagePart[], depth: number) => {
    if (depth > MAX_MIME_DEPTH) return;
    for (const part of parts) {
      if (part.mimeType === "text/plain" && part.body?.data && !body) {
        body = decodePartBody(part.body.data);
      }
      if (part.mimeType === "text/html" && part.body?.data && !htmlBody) {
        htmlBody = decodePartBody(part.body.data);
      }
      if (part.parts) walkParts(part.parts, depth + 1);
    }
  };

  if (payload?.parts) {
    walkParts(payload.parts, 0);
  } else if (payload?.body?.data) {
    const decoded = decodePartBody(payload.body.data);
    if (payload.mimeType === "text/html") {
      htmlBody = decoded;
    } else {
      body = decoded;
    }
  }

  // HTML-only mail: project the HTML into plain text so `body` is never null
  // for content-bearing mail — a null body used to exclude the email from
  // summarization forever ("Klorn has not analyzed this email yet").
  if (!body && htmlBody) {
    body = htmlToPlainText(htmlBody);
  }

  if (payload) {
    if (!opts?.skipAttachments) {
      attachments.push(...(await extractAttachmentsFromPayload(gmail, messageId, payload)));
    }
  }

  const labelIds = detail.labelIds || [];
  const dateStr = getHeader("Date");

  const listUnsubscribe = parseListUnsubscribe(
    getHeader("List-Unsubscribe"),
    getHeader("List-Unsubscribe-Post"),
  );

  return {
    gmailId: messageId,
    threadId: detail.threadId || messageId,
    from: getHeader("From"),
    to: getHeader("To"),
    cc: getHeader("Cc"),
    subject: getHeader("Subject"),
    snippet: detail.snippet || "",
    body,
    htmlBody,
    labels: labelIds,
    isRead: !labelIds.includes("UNREAD"),
    isStarred: labelIds.includes("STARRED"),
    receivedAt: parseReceivedAt(dateStr),
    attachments,
    hasListUnsubscribe: getHeader("List-Unsubscribe") !== "",
    listUnsubscribeMailto: listUnsubscribe.mailto,
    listUnsubscribeUrl: listUnsubscribe.url,
    listUnsubscribeOneClick: listUnsubscribe.oneClick,
    ...readShadowHeaders(headers, payload ?? {}),
  };
}

/**
 * Fetch + parse full detail for each given Gmail message id, with bounded
 * concurrency. Extracted verbatim from the fetchGmailEmails inner loop so both
 * the snapshot path and the History gap-fill path share identical isolation:
 *   NotFound (deleted between list and get) → skip (null);
 *   AuthError → throw so the caller can flag a reconnect;
 *   anything else → console.warn + captureError, drop just this one (null).
 * Semaphore.all preserves input order, so the surviving array stays in the
 * caller's id order. Nulls are filtered out.
 */
async function fetchMessageDetails(
  gmail: gmail_v1.Gmail,
  ids: string[],
  userId: string,
): Promise<GmailRawEmail[]> {
  const sem = new Semaphore(GMAIL_FETCH_CONCURRENCY);
  const fetched = await sem.all<GmailRawEmail | null>(
    ids.map((id) => async () => {
      endIfStopping();
      try {
        const detail = await gmail.users.messages.get({
          userId: "me",
          id,
          format: "full",
        });
        return await parseGmailMessageDetail(gmail, id, detail.data);
      } catch (err) {
        // A mail left unread for a stop must not count as seen: no watermark moves past it.
        endIfBrokenOff();
        // Deleted between list and get — expected race, skip silently.
        if (isGoogleNotFoundError(err)) return null;
        // Auth failure must abort the whole batch so the caller can flag a
        // reconnect (handled by the outer catch below).
        if (isGoogleAuthError(err)) throw err;
        // Anything else (transient 429/5xx, a single unparseable message):
        // drop just this one rather than sinking the whole batch — it stays
        // in the inbox and is retried next sync. Never silent.
        logDbFailure("[GMAIL-FETCH] Skipped message", err, { ids: { userId, gmailId: id } });
        captureDbFailure("[GMAIL-FETCH] Skipped message", err, {
          tags: { scope: "gmail.fetch.message" },
          extra: { userId, gmailId: id },
        });
        return null;
      }
    }),
  );
  return fetched.filter((e): e is GmailRawEmail => e !== null);
}

/**
 * Fetch emails from Gmail API and return raw data.
 * Handles pagination and full body extraction.
 */
export async function fetchGmailEmails(
  userId: string,
  maxResults = 30,
  query?: string,
  // When set, fetch from THIS OAuth client (a linked secondary inbox) instead of
  // the user's primary Google account. Multi-account sync passes it in.
  authClient?: InstanceType<typeof google.auth.OAuth2> | null,
): Promise<GmailRawEmail[] | null> {
  const auth = authClient ?? (await getAuthedClient(userId));
  if (!auth) return null;

  const gmail = google.gmail({ version: "v1", auth });

  const listParams: {
    userId: string;
    maxResults: number;
    labelIds?: string[];
    q?: string;
  } = {
    userId: "me",
    maxResults,
  };

  if (query) {
    listParams.q = query;
  } else {
    listParams.labelIds = ["INBOX"];
  }

  try {
    const res = await gmail.users.messages.list(listParams);
    const ids = (res.data.messages || [])
      .map((msg) => msg.id)
      .filter((id): id is string => Boolean(id));

    // Fetch + parse each message with bounded concurrency (order preserved).
    return await fetchMessageDetails(gmail, ids, userId);
  } catch (err) {
    if (isGoogleAuthError(err)) {
      // CRITICAL: only touch the PRIMARY token when this fetch actually used it.
      // For a linked secondary inbox (authClient passed in), a revoked linked
      // token must NOT invalidate the user's healthy primary Google connection
      // — markGoogleTokenForReconnect keys on userId alone. Let the linked-inbox
      // caller handle its own revocation (it surfaces as "Gmail not connected").
      if (!authClient) {
        await markGoogleTokenForReconnect(userId);
      }
      return null;
    }
    throw err;
  }
}

export async function fetchGmailEmailById(
  userId: string,
  gmailId: string,
  // When set, fetch from a specific LINKED inbox's client instead of the primary
  // account. Required for undo-after-untrash/unarchive on a linked inbox: the id
  // only exists in that account, so a primary fetch would 404.
  authClient?: InstanceType<typeof google.auth.OAuth2> | null,
  // The htmlBody rehydrate (mail/html-body-prune.ts) wants the body alone:
  // downloading the mail's attachment bytes to render its text would cost a
  // multiple of the fetch and feed nothing. Defaults to the full fetch, so
  // every existing caller is unchanged.
  opts?: { skipAttachments?: boolean },
): Promise<GmailRawEmail | null> {
  const auth = authClient ?? (await getAuthedClient(userId));
  if (!auth) return null;

  const gmail = google.gmail({ version: "v1", auth });

  try {
    const detail = await gmail.users.messages.get({
      userId: "me",
      id: gmailId,
      format: "full",
    });
    return parseGmailMessageDetail(gmail, gmailId, detail.data, opts);
  } catch (err) {
    if (isGoogleAuthError(err)) {
      if (authClient) {
        // Linked-inbox auth error: must NOT invalidate the primary token
        // (markGoogleTokenForReconnect keys on userId alone). Unlike the batch
        // fan-out — whose caller logs the linked "Gmail not connected" — this
        // single-message undo path returns a bare 502 with no operator signal,
        // so leave the trace here (tagged by account) instead of vanishing.
        console.warn(
          `[GMAIL-FETCH] linked-inbox auth error for user ${userId} (gmailId ${gmailId}); primary token left intact`,
        );
        captureDbFailure("[GMAIL-FETCH] linked-inbox auth error (by id)", err, {
          tags: { scope: "gmail.fetch.by-id.linked-auth" },
          extra: { userId, gmailId },
        });
      } else {
        await markGoogleTokenForReconnect(userId);
      }
      return null;
    }
    throw err;
  }
}

/**
 * Every message in a Gmail thread, oldest first — INCLUDING the user's own
 * sent replies. The local mirror is INBOX-only (see `fetchGmailEmails`), so
 * this is the only way to see both sides of a conversation. Needs no extra
 * scope: `gmail.readonly` already covers every label.
 *
 * Attachment bytes are deliberately NOT downloaded here (`skipAttachments`):
 * a thread read is for reasoning about text, and pulling binaries for a whole
 * thread would cost a multiple of the message fetch itself.
 */
export async function fetchGmailThread(
  userId: string,
  threadId: string,
  authClient?: InstanceType<typeof google.auth.OAuth2> | null,
): Promise<GmailRawEmail[] | null> {
  const auth = authClient ?? (await getAuthedClient(userId));
  if (!auth) return null;

  const gmail = google.gmail({ version: "v1", auth });
  try {
    const res = await gmail.users.threads.get({
      userId: "me",
      id: threadId,
      format: "full",
    });
    const messages = res.data.messages ?? [];
    const parsed: GmailRawEmail[] = [];
    for (const message of messages) {
      if (!message.id) continue;
      parsed.push(
        await parseGmailMessageDetail(gmail, message.id, message, { skipAttachments: true }),
      );
    }
    return parsed.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  } catch (err) {
    if (isGoogleAuthError(err)) {
      if (authClient) {
        console.warn(
          `[GMAIL-FETCH] linked-inbox auth error for user ${userId} (thread ${threadId}); primary token left intact`,
        );
        captureDbFailure("[GMAIL-FETCH] linked-inbox auth error (thread)", err, {
          tags: { scope: "gmail.fetch.thread.linked-auth" },
          extra: { userId, threadId },
        });
      } else {
        await markGoogleTokenForReconnect(userId);
      }
      return null;
    }
    // A thread that vanished (deleted/expunged) is a 404, not an outage —
    // the caller degrades to single-message context.
    const status =
      (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
    if (status === 404) return null;
    throw err;
  }
}

/**
 * One read/star/label change made in Gmail, from a labelAdded or labelRemoved
 * history record. `labelIds` is the message's full label list after the change
 * when Gmail sent it (its docs say history messages typically carry only id and
 * threadId), otherwise null and the change is `added`/`removed`.
 */
export interface GmailLabelEvent {
  gmailId: string;
  added: string[];
  removed: string[];
  labelIds: string[] | null;
}

export interface GmailHistoryResult {
  emails: GmailRawEmail[];
  // Label changes on messages NOT fetched in full in this slice, in history
  // (chronological) order. A fetched message's details are newer than its events.
  labelEvents: GmailLabelEvent[];
  // The account's current Gmail historyId AFTER this slice; store it as the next
  // watermark. Null when Gmail returned no historyId (nothing to advance to).
  newHistoryId: string | null;
  // startHistoryId aged out of Gmail's ~7-day history retention: the caller must
  // fall back to a full snapshot and re-baseline the watermark via getProfile.
  expired: boolean;
}

/**
 * Incremental gap-fill via the Gmail History API. Given the last-stored
 * `startHistoryId`, list every message ADDED to INBOX since then (paginating
 * `messagesAdded` across `nextPageToken`) and return full parsed details for
 * each unique id — the messages a top-30 `messages.list` snapshot would drop
 * when >30 arrive between syncs. The same pages carry the INBOX messages' label
 * changes (read, star, labels), returned as `labelEvents` at no extra request.
 * Returns null on a no-auth/auth failure (flags a primary reconnect only when no
 * linked authClient was passed).
 */
export async function fetchGmailHistory(
  userId: string,
  startHistoryId: string,
  // When set, page from THIS OAuth client (a linked secondary inbox) instead of
  // the user's primary Google account. Mirrors fetchGmailEmails.
  authClient?: InstanceType<typeof google.auth.OAuth2> | null,
): Promise<GmailHistoryResult | null> {
  const auth = authClient ?? (await getAuthedClient(userId));
  if (!auth) return null;

  const gmail = google.gmail({ version: "v1", auth });

  const ids = new Set<string>();
  const labelEvents: GmailLabelEvent[] = [];
  let newHistoryId: string | null = null;
  try {
    let pageToken: string | undefined;
    do {
      const res = await gmail.users.history.list({
        userId: "me",
        startHistoryId,
        historyTypes: ["messageAdded", "labelAdded", "labelRemoved"],
        labelId: "INBOX",
        pageToken,
      });
      for (const record of res.data.history || []) {
        for (const added of record.messagesAdded || []) {
          const id = added.message?.id;
          if (id) ids.add(id);
        }
        labelEvents.push(...labelEventsOf(record));
      }
      if (res.data.historyId) newHistoryId = res.data.historyId;
      pageToken = res.data.nextPageToken || undefined;
    } while (pageToken);
  } catch (err) {
    // startHistoryId aged out of Gmail's ~7-day retention: expected, not an
    // error — signal the caller to snapshot + re-baseline.
    if (isGoogleNotFoundError(err)) {
      return { emails: [], labelEvents: [], newHistoryId: null, expired: true };
    }
    if (isGoogleAuthError(err)) {
      // Only touch the PRIMARY token when this used it (see fetchGmailEmails).
      if (!authClient) await markGoogleTokenForReconnect(userId);
      return null;
    }
    throw err;
  }

  const emails = await fetchMessageDetails(gmail, [...ids], userId);
  return {
    emails,
    labelEvents: labelEvents.filter((event) => !ids.has(event.gmailId)),
    newHistoryId,
    expired: false,
  };
}

/** The label changes in one history record, in the order Gmail listed them. */
function labelEventsOf(record: gmail_v1.Schema$History): GmailLabelEvent[] {
  const events: GmailLabelEvent[] = [];
  for (const change of record.labelsAdded || []) {
    const event = labelEventOf(change, "added");
    if (event) events.push(event);
  }
  for (const change of record.labelsRemoved || []) {
    const event = labelEventOf(change, "removed");
    if (event) events.push(event);
  }
  return events;
}

function labelEventOf(
  change: gmail_v1.Schema$HistoryLabelAdded | gmail_v1.Schema$HistoryLabelRemoved,
  kind: "added" | "removed",
): GmailLabelEvent | null {
  const gmailId = change.message?.id;
  if (!gmailId) return null;
  const labels = change.labelIds ?? [];
  return {
    gmailId,
    added: kind === "added" ? labels : [],
    removed: kind === "removed" ? labels : [],
    labelIds: change.message?.labelIds ?? null,
  };
}

/**
 * The account's CURRENT Gmail historyId, read from users.getProfile. Used to
 * baseline the watermark on the first sync and after an expired-history reset,
 * so the next sync can switch to the incremental History path. Returns null on a
 * no-auth/auth failure or when the profile carries no historyId.
 */
export async function fetchCurrentHistoryId(
  userId: string,
  authClient?: InstanceType<typeof google.auth.OAuth2> | null,
): Promise<string | null> {
  const auth = authClient ?? (await getAuthedClient(userId));
  if (!auth) return null;

  const gmail = google.gmail({ version: "v1", auth });
  try {
    const res = await gmail.users.getProfile({ userId: "me" });
    return res.data.historyId ?? null;
  } catch (err) {
    if (isGoogleAuthError(err)) {
      if (!authClient) await markGoogleTokenForReconnect(userId);
      return null;
    }
    throw err;
  }
}
