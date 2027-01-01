/**
 * Mail's view model, pure: day sections, sender names and monograms, which
 * connected account (inbox) a row came from, reply addressing, the send
 * receipt hash, and the Subscriptions read rates. No React, no DOM.
 */
import type { EmailListItem, FirewallResponse, InboxOption, LiveTier } from "@klorn/contract";
import { isApiError, isEntitlementRefusal, isTasteUsed } from "../../api/client";
import type { EmailSubscriptionWire } from "../../api/wire";
import type { MessageKey } from "../../i18n";
import { senderLabel } from "./lane-sheet-model";

export { senderLabel };

// ── Day sections ────────────────────────────────────────────────────────────

export interface DaySection<T> {
  /** "today" | "yesterday" | an ISO day "2026-10-14". */
  key: string;
  rows: T[];
}

function localDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Newest-first rows → sections by the device's calendar day, order kept. */
export function groupByDay<T extends { date: string }>(
  rows: readonly T[],
  now: Date,
): DaySection<T>[] {
  const today = localDayKey(now);
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = localDayKey(y);
  const sections: DaySection<T>[] = [];
  for (const row of rows) {
    const day = localDayKey(new Date(row.date));
    const key = day === today ? "today" : day === yesterday ? "yesterday" : day;
    const last = sections[sections.length - 1];
    if (last && last.key === key) last.rows.push(row);
    else sections.push({ key, rows: [row] });
  }
  return sections;
}

/** The row's time: a clock today, the weekday this week, else a short date. */
export function rowTimeKind(date: Date, now: Date): "clock" | "weekday" | "date" {
  if (localDayKey(date) === localDayKey(now)) return "clock";
  const days = (now.getTime() - date.getTime()) / 86_400_000;
  return days < 6 ? "weekday" : "date";
}

// ── Senders ─────────────────────────────────────────────────────────────────

/** First letter (grapheme) of a name, upper-cased for Latin. */
export function monogram(name: string): string {
  const clean = name.replace(/^[\s"'(<[]+/, "").trim();
  const first = Array.from(clean)[0] ?? "?";
  return first.toLocaleUpperCase();
}

/** "박서연 · 한빛파트너스" → { name: "박서연", org: "한빛파트너스" } (the artboard's sender row). */
export function splitSender(label: string): { name: string; org: string | null } {
  const parts = label.split(" · ");
  if (parts.length >= 2 && parts[0]) return { name: parts[0], org: parts.slice(1).join(" · ") };
  return { name: label, org: null };
}

/** One of the five artboard avatar tints, stable per sender. */
export function avatarTone(key: string): 0 | 1 | 2 | 3 | 4 {
  let h = 0;
  for (const ch of key) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return (h % 5) as 0 | 1 | 2 | 3 | 4;
}

/** The bare address inside a From header ("Name <a@b>" → "a@b"). */
export function addressOf(from: string): string {
  const m = /<([^>]+)>/.exec(from);
  return (m?.[1] ?? from).trim();
}

/** Same rule as the server's /reply route: "Re: " unless already a reply. */
export function replySubject(subject: string): string {
  return subject.startsWith("Re:") ? subject : `Re: ${subject}`;
}

// ── Accounts ("inboxes") ────────────────────────────────────────────────────

/** The connected account a row came from: null id = the primary account. */
export function accountOf(
  linkedInboxAccountId: string | null | undefined,
  inboxes: readonly InboxOption[],
): InboxOption | null {
  const id = linkedInboxAccountId ?? null;
  return inboxes.find((inbox) => inbox.id === id) ?? null;
}

/**
 * The accounts a NEW mail can leave from (POST /api/email/send
 * `linkedInboxAccountId`): connected and not waiting for a reconnect, primary
 * first. The server lists a primary row even when no Gmail is connected
 * (/me `googleConnected: false`); that row can't send. Generic IMAP has no SMTP endpoint on the server, so it never sends;
 * Naver / iCloud send only while the server's IMAP send is on — the route then
 * answers 501 and the confirm sheet asks for another account. A reply always
 * leaves from the mail's own account (the server reads it from the row).
 */
export function sendableAccounts(
  inboxes: readonly InboxOption[],
  googleConnected?: boolean,
): InboxOption[] {
  return inboxes
    .filter((inbox) => !inbox.needsReconnect && inbox.provider !== "IMAP")
    .filter((inbox) => inbox.kind === "linked" || googleConnected !== false)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "primary" ? -1 : 1));
}

/** The send body's `linkedInboxAccountId`: null = the primary inbox. */
export function sendAccountId(from: InboxOption | null): string | null {
  return from && from.kind === "linked" ? from.id : null;
}

/**
 * The message for a refused or failed write. Only the plan gate (403
 * ENTITLEMENT_REQUIRED) says "needs Pro" — the one message that carries the
 * See-plans link (`PRO_REFUSAL_KEY`); every other 403 is a plain failure.
 */
export const PRO_REFUSAL_KEY = "reader.draft.notEntitled" satisfies MessageKey;

export function draftErrorKey(err: unknown): MessageKey {
  if (isApiError(err) && err.isOffline) return "reader.draft.offline";
  if (isApiError(err) && err.status === 429) return "reader.draft.rateLimited";
  if (isEntitlementRefusal(err)) return PRO_REFUSAL_KEY;
  // Without the plans link: leaving would drop the mail being written.
  if (isTasteUsed(err)) return "taste.drafts";
  return "reader.draft.unavailable";
}

/**
 * The server says this account may not send (the paywall is on and the plan is
 * FREE). Nobody should be handed an editor for a mail that would only be
 * refused on send. Absent (an older server, the paywall off) or still loading
 * means "not blocked"; the 403 on send stays the backstop.
 */
export function mailWriteBlocked(
  user: { entitled?: boolean; newFree?: boolean } | null | undefined,
): boolean {
  return user?.entitled === false && user.newFree !== true;
}

/** The server names the missing connection in words only ("Gmail not connected."). */
const NOT_CONNECTED = /not connected|reconnect/i;

/** What the confirm sheet says when a send did not complete; `unknown` forbids a blind retry. */
export function sendFailure(
  err: unknown,
  mail: { kind: "reply" | "new" | "forward"; accountId: string | null },
): { unknown: boolean; message: MessageKey } {
  const status = isApiError(err) ? err.status : null;
  // A forward's file could not be fetched: refused before anything was sent, 502 or not.
  if (isApiError(err) && err.serverCode === "FORWARD_FILE_UNREADABLE") {
    return { unknown: false, message: "mail.forward.file" };
  }
  // 502 = the provider could not say whether it went out.
  if (status === 502) return { unknown: true, message: "reader.send.unknown" };
  // The request left the phone but no answer came back: it may have gone out,
  // so never say "nothing was sent" unless the phone itself has no network.
  if (isApiError(err) && err.isOffline && (err.kind === "timeout" || navigator.onLine === true)) {
    return { unknown: true, message: "reader.send.unknown" };
  }
  // A reply always leaves from the mail's own account: there is none to pick.
  if (mail.kind === "reply" && status === 501) {
    return { unknown: false, message: "reader.send.replyUnsupported" };
  }
  if (
    isApiError(err) &&
    (status === 409 || status === 400) &&
    NOT_CONNECTED.test(err.serverMessage ?? "")
  ) {
    return { unknown: false, message: "reader.send.notConnected" };
  }
  const message: MessageKey =
    isApiError(err) && err.isOffline
      ? "reader.send.offline"
      : isEntitlementRefusal(err)
        ? PRO_REFUSAL_KEY
        : status === 409
          ? // The server's hash of the request differs from the one confirmed.
            mail.kind === "forward"
            ? "mail.forward.changed"
            : "mail.attach.changed"
          : status === 413
            ? "mail.attach.tooLarge"
            : status === 415
              ? "mail.attach.type"
              : status === 501 && mail.kind !== "reply"
                ? "reader.send.unsupportedAccount"
                : status === 404 && mail.kind === "new" && mail.accountId
                  ? "reader.send.accountGone"
                  : "reader.send.failed";
  return { unknown: false, message };
}

export interface AccountWords {
  work: string;
  personalGmail: string;
  naver: string;
  primary: string;
}

function accountCandidate(inbox: InboxOption, words: AccountWords): string {
  switch (inbox.provider) {
    case "GOOGLE":
      return inbox.purpose === "work"
        ? words.work
        : inbox.purpose === "personal"
          ? words.personalGmail
          : "Gmail";
    case "OUTLOOK":
      return "Outlook";
    case "NAVER":
      return words.naver;
    case "ICLOUD":
      return "iCloud";
    default:
      return inbox.email ?? words.primary;
  }
}

/**
 * A short name for a connected account, as the artboards write it ("회사",
 * "개인 Gmail", "네이버"): from its provider and declared purpose. Two
 * accounts that would read the same fall back to their addresses, so the
 * label always names exactly one account.
 */
export function accountShortLabel(
  inbox: InboxOption,
  all: readonly InboxOption[],
  words: AccountWords,
): string {
  const mine = accountCandidate(inbox, words);
  const clash = all.some(
    (other) => other !== inbox && other.id !== inbox.id && accountCandidate(other, words) === mine,
  );
  return clash ? (inbox.email ?? mine) : mine;
}

// ── Attention items ─────────────────────────────────────────────────────────

export interface AttentionFacts {
  itemId: string;
  tierReason: string | null;
}

/**
 * EmailMessage id → its OPEN attention item (id + why). Done / Later act on
 * the attention item, and the list rows only carry the email id.
 */
export function attentionByEmail(
  firewall: FirewallResponse | undefined,
): Map<string, AttentionFacts> {
  const map = new Map<string, AttentionFacts>();
  if (!firewall) return map;
  for (const items of Object.values(firewall.tiers)) {
    for (const item of items) {
      const emailId = item.email?.emailDbId ?? (item.source === "EMAIL" ? item.sourceId : null);
      if (emailId && !map.has(emailId)) {
        map.set(emailId, { itemId: item.id, tierReason: item.tierReason });
      }
    }
  }
  return map;
}

// ── Lists ───────────────────────────────────────────────────────────────────

/** Rows the user cleared on this device (Done / Later) are kept out until `until`. */
export function visibleRows(
  rows: readonly EmailListItem[],
  hidden: ReadonlyMap<string, number>,
  now: number,
): EmailListItem[] {
  return rows.filter((row) => {
    const until = hidden.get(row.id);
    return until === undefined || until <= now;
  });
}

/** De-duplicates pages (a mail can shift pages while new mail arrives). */
export function flattenPages(pages: ReadonlyArray<{ emails: EmailListItem[] }>): EmailListItem[] {
  const seen = new Set<string>();
  const out: EmailListItem[] = [];
  for (const page of pages) {
    for (const email of page.emails) {
      if (seen.has(email.id)) continue;
      seen.add(email.id);
      out.push(email);
    }
  }
  return out;
}

/** The previous (newer) / next (older) mail around `id` in the list the reader came from. */
export function neighbours(
  rows: readonly { id: string }[],
  id: string,
): { newerId: string | null; olderId: string | null } {
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return { newerId: null, olderId: null };
  return { newerId: rows[i - 1]?.id ?? null, olderId: rows[i + 1]?.id ?? null };
}

/** "전체" = every lane the list shows by default (SILENT is recorded, never rendered). */
export function allLanesTotal(
  counts: Record<LiveTier, { total: number }> | undefined,
): number | null {
  if (!counts) return null;
  return counts.PUSH.total + counts.MEETING.total + counts.QUEUE.total + counts.INFO.total;
}

// ── Send receipt ────────────────────────────────────────────────────────────

/**
 * The deterministic-floor payload hash for a send, byte-for-byte the server's
 * `sendEmailPayloadHash` (packages/api/src/judge/attention-floor.ts,
 * RECEIPT_SCHEMA_VERSION "v1"): sha256 over the canonical JSON of exactly
 * what the confirm sheet showed. The receipt the app shows after a send
 * carries it, so "what I approved" and "what went out" can be compared.
 */
/** What a send's receipt covers: the message, plus Cc / Bcc when it has them (COMPOSE_V2). */
export interface SendPayload {
  to: string;
  subject: string;
  body: string;
  cc?: readonly string[];
  bcc?: readonly string[];
  /** Files sent with the mail (POST /compose), as the server hashes them. */
  attachments?: readonly AttachmentDigest[];
}

/** One attached file as the payload hash covers it (attachment-digest.ts). */
export interface AttachmentDigest {
  name: string;
  type: string;
  sha256: string;
  size: number;
}

/** Attachments as hashed: NFC names, sorted by content then name (order is cosmetic). */
function canonicalAttachments(list: readonly AttachmentDigest[] | undefined) {
  if (!list || list.length === 0) return null;
  return list
    .map((a) => ({ name: a.name.normalize("NFC"), type: a.type, sha256: a.sha256, size: a.size }))
    .sort((a, b) =>
      a.sha256 === b.sha256
        ? a.name < b.name
          ? -1
          : a.name > b.name
            ? 1
            : 0
        : a.sha256 < b.sha256
          ? -1
          : 1,
    );
}

const canonicalAddress = (a: string) => a.normalize("NFC").trim().toLowerCase();

/**
 * The server's sendEmailPayloadHash canonical form (packages/api
 * judge/attention-floor.ts). Cc / Bcc join only when non-empty, as sorted,
 * deduplicated, lowercased lists — so a one-recipient send hashes exactly as v1.
 */
export function sendPayloadCanonical(input: SendPayload): string {
  const extra = (list: readonly string[] | undefined) =>
    list && list.length > 0 ? [...new Set(list.map(canonicalAddress))].sort() : null;
  const cc = extra(input.cc);
  const bcc = extra(input.bcc);
  const attachments = canonicalAttachments(input.attachments);
  return JSON.stringify({
    v: "v1",
    action: "send_email",
    to: canonicalAddress(input.to),
    subject: input.subject.normalize("NFC"),
    body: input.body.normalize("NFC"),
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    ...(attachments ? { attachments } : {}),
  });
}

export async function sendPayloadHash(input: SendPayload): Promise<string> {
  return sha256Hex(sendPayloadCanonical(input));
}

async function sha256Hex(text: string | ArrayBuffer): Promise<string> {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ── Attachments (COMPOSE_V2, stage 2b-3) ────────────────────────────────────

/** The server's caps on one message (routes/email-mutations.ts). */
export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

/**
 * The name a file leaves with: what the server's multipart parser keeps (the
 * part after the last "/" or "\\", never "." or "..") through its
 * safeAttachmentFilename (attachment-digest.ts). The form is sent with this
 * name already, so the server hashes exactly what the device did.
 */
export function safeAttachmentName(name: string): string {
  const cut = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const base = cut >= 0 ? name.slice(cut + 1) : name;
  const kept = base === "." || base === ".." ? "" : base;
  const trimmed = kept.replace(/[\r\n"]/g, "_").trim();
  return trimmed || "attachment";
}

/** Lowercase, no parameters, octet-stream when unknown (normalizeAttachmentMime). */
export function normalizeAttachmentType(raw: string | undefined | null): string {
  const bare = ((raw || "").split(";")[0] ?? "").trim().toLowerCase();
  return bare || "application/octet-stream";
}

const ALLOWED_TYPE_PREFIXES = [
  "image/",
  "video/",
  "audio/",
  "text/",
  "font/",
  "application/vnd.openxmlformats-officedocument.",
  "application/vnd.oasis.opendocument.",
];
const ALLOWED_TYPES = new Set([
  "application/octet-stream",
  "application/pdf",
  "application/json",
  "application/xml",
  "application/rtf",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.ms-outlook",
  "message/rfc822",
  "application/zip",
  "application/gzip",
  "application/x-tar",
  "application/x-7z-compressed",
  "application/x-rar-compressed",
  "application/vnd.rar",
  "application/x-bzip2",
  "application/epub+zip",
  "application/vnd.apple.pages",
  "application/vnd.apple.numbers",
  "application/vnd.apple.keynote",
  "application/x-iwork-pages-sffpages",
  "application/x-iwork-numbers-sffnumbers",
  "application/x-iwork-keynote-sffkey",
]);

/** The server's attachment type allowlist (email-mutations.ts): executables are refused. */
export function isSendableType(type: string): boolean {
  return ALLOWED_TYPES.has(type) || ALLOWED_TYPE_PREFIXES.some((p) => type.startsWith(p));
}

/** A file picked on the device, digested once as the server will hash it. */
export interface PickedFile extends AttachmentDigest {
  /** Stable within the composer (list keys, removal). */
  key: string;
  blob: Blob;
}

export async function pickFile(file: File, key: string): Promise<PickedFile> {
  const bytes = await file.arrayBuffer();
  return {
    key,
    blob: file,
    name: safeAttachmentName(file.name),
    type: normalizeAttachmentType(file.type),
    size: bytes.byteLength,
    sha256: await sha256Hex(bytes),
  };
}

export type AttachRefusal = "type" | "count" | "size";

/**
 * Which of `incoming` may join `current` under the server's caps: the first
 * refusal reason stops the rest, so the list never silently drops a file the
 * user did not see refused.
 */
export function acceptFiles<T extends { type: string; size: number }>(
  current: readonly { size: number }[],
  incoming: readonly T[],
): { accepted: T[]; refused: AttachRefusal | null } {
  const accepted: T[] = [];
  let total = current.reduce((sum, f) => sum + f.size, 0);
  for (const file of incoming) {
    if (!isSendableType(file.type)) return { accepted, refused: "type" };
    if (current.length + accepted.length >= MAX_ATTACHMENTS) return { accepted, refused: "count" };
    if (total + file.size > MAX_ATTACHMENT_BYTES) return { accepted, refused: "size" };
    total += file.size;
    accepted.push(file);
  }
  return { accepted, refused: null };
}

/** "512 B", "48 KB", "3.2 MB" — the file size a chip shows. */
export function fileSizeLabel(bytes: number, locale?: string): string {
  const fmt = (n: number, digits: number) =>
    new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(n);
  if (bytes < 1024) return `${fmt(bytes, 0)} B`;
  if (bytes < 1024 * 1024) return `${fmt(bytes / 1024, 0)} KB`;
  return `${fmt(bytes / (1024 * 1024), 1)} MB`;
}

/** "Fwd: …" once; a subject that already says it is a forward keeps its prefix (mail/forward.ts). */
export function forwardSubject(subject: string): string {
  const trimmed = subject.trim();
  return /^\s*(?:fwd?|fw|전달|转发|転送)\s*[:：]/i.test(trimmed) ? trimmed : `Fwd: ${trimmed}`;
}

/** What a forward's receipt covers (forwardExternalPayloadHash): the mail, To, the note, Cc / Bcc. */
export interface ForwardPayload {
  gmailId: string;
  to: string;
  note: string;
  cc?: readonly string[];
  bcc?: readonly string[];
  /** The original's attachments carried along (their ids); absent or [] = none. */
  attachmentIds?: readonly string[];
}

/**
 * The server's forwardExternalPayloadHash canonical form (packages/api
 * judge/attention-floor.ts): note, Cc and Bcc join only when present.
 */
export function forwardPayloadCanonical(input: ForwardPayload): string {
  const extra = (list: readonly string[] | undefined) =>
    list && list.length > 0 ? [...new Set(list.map(canonicalAddress))].sort() : null;
  const note = input.note.normalize("NFC");
  const cc = extra(input.cc);
  const bcc = extra(input.bcc);
  const attachmentIds =
    input.attachmentIds && input.attachmentIds.length > 0
      ? [...new Set(input.attachmentIds)].sort()
      : null;
  return JSON.stringify({
    v: "v1",
    action: "forward_external",
    gmailId: input.gmailId,
    to: canonicalAddress(input.to),
    ...(note.trim() ? { note } : {}),
    ...(cc ? { cc } : {}),
    ...(bcc ? { bcc } : {}),
    ...(attachmentIds ? { attachmentIds } : {}),
  });
}

export async function forwardPayloadHash(input: ForwardPayload): Promise<string> {
  return sha256Hex(forwardPayloadCanonical(input));
}

// ── Recipients ──────────────────────────────────────────────────────────────

const ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/** Comma/semicolon separated recipients, each a plain address; null when any is malformed. */
export function parseRecipients(raw: string): string[] | null {
  const parts = raw
    .split(/[,;]/)
    .map((p) => addressOf(p))
    .filter(Boolean);
  if (parts.length === 0) return null;
  return parts.every((p) => ADDRESS.test(p)) ? parts : null;
}

/** The server's cap on one send: To plus Cc plus Bcc (outbound-message.ts MAX_RECIPIENTS). */
export const MAX_RECIPIENTS = 20;

/**
 * Cc / Bcc as the server will keep them (checkExtraRecipients): trimmed, blanks
 * dropped, duplicates of To and of each other removed case-insensitively, Cc
 * first. Sending exactly these keeps the device hash equal to the server's.
 */
export function dedupeExtra(
  to: string,
  cc: readonly string[],
  bcc: readonly string[],
): { cc: string[]; bcc: string[] } {
  const seen = new Set([to.trim().toLowerCase()]);
  const keep = (list: readonly string[]) => {
    const out: string[] = [];
    for (const raw of list) {
      const address = raw.trim();
      const key = address.toLowerCase();
      if (!address || seen.has(key)) continue;
      seen.add(key);
      out.push(address);
    }
    return out;
  };
  const keptCc = keep(cc);
  return { cc: keptCc, bcc: keep(bcc) };
}

/** Optional recipients: empty is fine; otherwise every entry a plain address. */
export function parseOptionalRecipients(raw: string): string[] | null {
  return raw.trim() === "" ? [] : parseRecipients(raw);
}

const HEADER_ADDRESS = /[^\s<>,;"'()]+@[^\s<>,;"'()]+\.[^\s<>,;"'()]+/g;

/**
 * Reply-all: everyone on the mail's To and Cc headers except the sender (who
 * becomes To) and the user's own addresses, first-seen order, case-insensitive.
 */
export function replyAllOthers(
  mail: { from: string; to: string; cc?: string | null },
  own: readonly (string | null | undefined)[],
): string[] {
  const skip = new Set(
    [addressOf(mail.from), ...own]
      .filter((a): a is string => Boolean(a))
      .map((a) => a.toLowerCase()),
  );
  const out: string[] = [];
  for (const header of [mail.to, mail.cc ?? ""]) {
    for (const match of header.matchAll(HEADER_ADDRESS)) {
      const key = match[0].toLowerCase();
      if (skip.has(key)) continue;
      skip.add(key);
      out.push(match[0]);
    }
  }
  return out;
}

// ── Subscriptions ───────────────────────────────────────────────────────────

/** Read share in whole percent (unread mail counts as not read). */
export function readPercent(sub: Pick<EmailSubscriptionWire, "count" | "unreadCount">): number {
  if (sub.count <= 0) return 0;
  return Math.round(((sub.count - Math.min(sub.unreadCount, sub.count)) / sub.count) * 100);
}

/** "거의 안 읽는" = under 10% read — the artboard's red bar. */
export const RARELY_READ_PERCENT = 10;

export function rarelyRead(subs: readonly EmailSubscriptionWire[]): EmailSubscriptionWire[] {
  return subs.filter((s) => readPercent(s) < RARELY_READ_PERCENT);
}

export function readTone(percent: number): "danger" | "warn" | "ok" {
  return percent < RARELY_READ_PERCENT ? "danger" : percent < 50 ? "warn" : "ok";
}

export function subscriptionStats(subs: readonly EmailSubscriptionWire[]): {
  senders: number;
  mail: number;
  readPercent: number;
} {
  const mail = subs.reduce((n, s) => n + s.count, 0);
  const unread = subs.reduce((n, s) => n + Math.min(s.unreadCount, s.count), 0);
  return {
    senders: subs.length,
    mail,
    readPercent: mail === 0 ? 0 : Math.round(((mail - unread) / mail) * 100),
  };
}

export function subscriptionKey(
  sub: Pick<EmailSubscriptionWire, "sender" | "linkedInboxAccountId">,
): string {
  return `${sub.linkedInboxAccountId ?? "primary"}:${sub.sender}`;
}
