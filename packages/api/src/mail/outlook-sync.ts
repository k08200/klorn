/**
 * Outlook (Microsoft Graph) inbox ingestion — Phase 3B of
 * docs/providers/multi-provider-plan.md.
 *
 * Delta-query poll against /me/mailFolders/inbox/messages/delta, handing
 * every message to the shared persist path (persistGmailEmail) exactly like
 * the Gmail and IMAP paths — dedup, judge + attention mirroring, PUSH
 * interrupts, commitment mining all live there.
 *
 * Cursor model: Graph delta pages via @odata.nextLink and finishes with an
 * @odata.deltaLink. We cap pages per tick (a first sync of a large mailbox
 * would otherwise be unbounded) and store WHICHEVER link we stopped at as
 * the row's cursor — a nextLink resumes the catch-up next tick, a deltaLink
 * yields only changes from then on. The cursor lives in
 * LinkedInboxAccount.historyId (the provider-generic sync watermark: Gmail
 * historyId for GOOGLE rows, Graph delta/next link for OUTLOOK rows — same
 * co-opt precedent as gmailId holding provider message ids).
 *
 * Two Prefer headers are load-bearing:
 * - IdType="ImmutableId": default Graph message ids CHANGE when a message
 *   moves folder (archive would orphan every stored id and re-ingest mail).
 * - outlook.body-content-type="text": text bodies, no HTML stripping needed.
 */

import {
  endIfBrokenOff,
  endIfStopping,
  isBackgroundStopped,
  withStop,
} from "../handover/stop-signal.js";
import { persistGmailEmail } from "../judge/email-firewall.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  needsAttachmentScan,
  rememberAttachmentScan,
  wasAttachmentScanned,
} from "./attachment-scan-gate.js";
import { formatMailbox } from "./email-address.js";
import type { RawEmailAttachment } from "./email-attachments.js";
import { listOutlookAttachments } from "./outlook-attachments.js";

const GRAPH_ORIGIN = "https://graph.microsoft.com/";
const PAGE_SIZE = 50;
const DEFAULT_MAX_PAGES = 4;
// The single-message fetch has a user waiting on it (an undo).
const SINGLE_MESSAGE_TIMEOUT_MS = 15_000;
const SELECT_FIELDS =
  "id,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,isRead,flag,body,hasAttachments";

/** One linked mailbox and its bearer: what any Graph read of it needs. */
export interface OutlookMessageArgs {
  userId: string;
  /** The linked mailbox's own address (normalized) — provenance + self-sent detection. */
  email: string;
  accessToken: string; // plaintext bearer (decrypted by caller)
  linkedInboxAccountId: string;
}

export interface OutlookSyncArgs extends OutlookMessageArgs {
  /** Stored delta/next link from the previous tick, or null for a first sync. */
  cursor: string | null;
  maxPages?: number;
}

export interface OutlookSyncResult {
  fetched: number;
  inserted: number;
  classified: number;
  errors: number;
  /** The link to persist for the next tick; null when nothing new was learned. */
  cursor: string | null;
  /** 401/403 from Graph — the caller must flag the row for reconnect. */
  authFailed: boolean;
  /** The delta fetch itself failed (429 or another HTTP error): not a successful check. */
  failure?: "throttled" | "error";
}

interface GraphEmailAddress {
  emailAddress?: { name?: string | null; address?: string | null } | null;
}
interface GraphMessage {
  id?: string;
  "@removed"?: unknown;
  subject?: string | null;
  from?: GraphEmailAddress | null;
  toRecipients?: GraphEmailAddress[] | null;
  ccRecipients?: GraphEmailAddress[] | null;
  receivedDateTime?: string | null;
  bodyPreview?: string | null;
  isRead?: boolean | null;
  flag?: { flagStatus?: string | null } | null;
  body?: { content?: string | null } | null;
  /** False for a message whose only attachments are inline (Graph semantics). */
  hasAttachments?: boolean | null;
}
interface GraphDeltaPage {
  value?: GraphMessage[];
  "@odata.nextLink"?: string;
  "@odata.deltaLink"?: string;
}

function formatAddress(addr: GraphEmailAddress | null | undefined): string {
  const a = addr?.emailAddress?.address?.trim() ?? "";
  const n = addr?.emailAddress?.name?.trim() ?? "";
  return formatMailbox(n === a ? "" : n, a);
}

/**
 * The message's attachments, listed once per message: a delta re-delivers a
 * message whenever a flag changes, so only a new row (or one without attachment
 * rows yet) is listed. Never throws: a failure persists the message without
 * attachments; a later delivery of the same message (any change to it) retries.
 */
async function attachmentsOf(
  args: OutlookMessageArgs,
  msg: GraphMessage & { id: string },
  stableId: string,
): Promise<RawEmailAttachment[]> {
  // Only an explicit false skips the list: a delta link stored before
  // `hasAttachments` joined $select keeps the old selection, so it is absent there.
  if (msg.hasAttachments === false) return [];
  if (wasAttachmentScanned(args.userId, stableId)) return [];
  try {
    if (!(await needsAttachmentScan(args.userId, stableId))) {
      rememberAttachmentScan(args.userId, stableId);
      return [];
    }
    const rows = await listOutlookAttachments(args.accessToken, msg.id);
    if (rows.length === 0) rememberAttachmentScan(args.userId, stableId);
    return rows;
  } catch (err) {
    endIfBrokenOff();
    // Not stableId: it embeds the mailbox address.
    logDbFailure("[outlook-sync] attachments skipped", err, {
      ids: { userId: args.userId, messageId: msg.id },
    });
    return [];
  }
}

function initialDeltaUrl(): string {
  const params = new URLSearchParams({ $top: String(PAGE_SIZE), $select: SELECT_FIELDS });
  return `${GRAPH_ORIGIN}v1.0/me/mailFolders/inbox/messages/delta?${params.toString()}`;
}

/**
 * Only ever GET links on graph.microsoft.com. The cursor round-trips through
 * a DB column — a tampered or corrupted row must not turn the poll into a
 * bearer-token-bearing request to an arbitrary host (SSRF + token exfil).
 */
function isGraphLink(url: string): boolean {
  return url.startsWith(GRAPH_ORIGIN);
}

/** The persist input for one Graph message, as the delta poll and the single fetch both map it. */
async function persistOutlookMessage(
  args: OutlookMessageArgs,
  msg: GraphMessage & { id: string },
  restore: RestoreOptions = {},
): Promise<{ emailId: string; isNew: boolean }> {
  const from = formatAddress(msg.from);
  const to = formatAddress(msg.toRecipients?.[0]);
  const cc = (msg.ccRecipients ?? []).map(formatAddress).filter(Boolean).join(", ") || "";
  const subject = msg.subject?.trim() || "(no subject)";
  // Invalid Date would make Prisma reject the create and permanently drop
  // the email (delta pages never replay) — same guard as gmail-fetch's
  // parseReceivedAt.
  const parsedReceived = msg.receivedDateTime ? new Date(msg.receivedDateTime) : null;
  const receivedAt =
    parsedReceived && !Number.isNaN(parsedReceived.getTime()) ? parsedReceived : new Date();
  const isRead = msg.isRead === true;
  const isStarred = msg.flag?.flagStatus === "flagged";
  const labels: string[] = ["INBOX"];
  if (!isRead) labels.push("UNREAD");
  if (isStarred) labels.push("IMPORTANT");
  const bodyText = msg.body?.content ?? "";

  // Same namespacing rule as the IMAP providers (`naver-imap:`,
  // `icloud-imap:`): provider prefix + mailbox address keeps the Graph
  // immutable id from colliding with any other provider's ids — or the
  // same message reaching two linked Outlook mailboxes — in the
  // (userId, gmailId) dedup key.
  const stableId = outlookStableId(args.email, msg.id);
  const attachments = await attachmentsOf(args, msg, stableId);

  return persistGmailEmail(
    args.userId,
    {
      gmailId: stableId,
      threadId: null,
      from,
      to,
      cc,
      subject,
      snippet: (msg.bodyPreview ?? "").slice(0, 200),
      body: bodyText.slice(0, 50_000),
      htmlBody: "",
      labels,
      isRead,
      isStarred,
      receivedAt,
      attachments,
    },
    {
      linkedInboxAccountId: args.linkedInboxAccountId,
      // Self-sent detection and commitment senderIsUser compare against
      // THIS mailbox's address, not the primary Google account.
      userEmail: args.email,
      ...(restore.restoreEmailId ? { restoreEmailId: restore.restoreEmailId } : {}),
    },
  );
}

/** The undo of a mail cleanup action: the row comes back under its old id, unjudged. */
export interface RestoreOptions {
  restoreEmailId?: string;
  /** Gmail's alone: an Outlook mail has no DMARC verdict, so nothing is kept of it. */
  keepAgain?: boolean;
}

function reportPersistFailure(args: OutlookMessageArgs, graphId: string, err: unknown): void {
  // console first: captureError is a no-op without a Sentry DSN.
  // Not the stable id in the line: it embeds the mailbox address.
  logDbFailure("[outlook-sync] persist failed", err, {
    ids: { userId: args.userId, messageId: graphId },
  });
  // The Graph id only: the stable id embeds the mailbox address.
  captureDbFailure("[outlook-sync] persist failed", err, {
    tags: { scope: "outlook-sync.upsert" },
    extra: { userId: args.userId, messageId: graphId },
  });
}

/** The `EmailMessage.gmailId` of an Outlook message: `outlook:<mailbox>:<immutable id>`. */
export function outlookStableId(mailbox: string, graphId: string): string {
  return `outlook:${mailbox}:${graphId}`;
}

/**
 * Fetch ONE message by its immutable id and persist it like the delta poll does —
 * the undo of a trash or archive (docs/design/mail-cleanup-actions.md, PR1): the
 * message is back in the inbox under the same id, and the next delta delivery of
 * it finds the row already there. null when Graph does not return it (gone, moved
 * to another mailbox, or the grant failed); never throws for those.
 */
export async function syncOutlookMessage(
  args: OutlookMessageArgs,
  graphId: string,
  restore: RestoreOptions = {},
): Promise<{ emailId: string } | null> {
  // encodeURIComponent leaves "." alone, and a "." or ".." segment would be
  // collapsed by the URL parser into another Graph path (`/me`).
  if (!graphId || /^\.+$/.test(graphId)) return null;
  const params = new URLSearchParams({ $select: SELECT_FIELDS });
  const res = await fetch(
    `${GRAPH_ORIGIN}v1.0/me/messages/${encodeURIComponent(graphId)}?${params.toString()}`,
    {
      headers: {
        authorization: `Bearer ${args.accessToken}`,
        Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
      },
      // A user is waiting on the undo.
      signal: AbortSignal.timeout(SINGLE_MESSAGE_TIMEOUT_MS),
    },
  );
  if (!res.ok) {
    console.warn(
      `[outlook-sync] single message fetch failed for ${args.userId}: http ${res.status}`,
    );
    return null;
  }
  const msg = (await res.json()) as GraphMessage | null;
  if (!msg?.id) return null;
  const persisted = await persistOutlookMessage(args, { ...msg, id: msg.id }, restore);
  return { emailId: persisted.emailId };
}

export async function syncOutlookInbox(args: OutlookSyncArgs): Promise<OutlookSyncResult> {
  const maxPages = args.maxPages ?? DEFAULT_MAX_PAGES;
  const result: OutlookSyncResult = {
    fetched: 0,
    inserted: 0,
    classified: 0,
    errors: 0,
    cursor: null,
    authFailed: false,
  };

  let url = args.cursor && isGraphLink(args.cursor) ? args.cursor : initialDeltaUrl();

  for (let page = 0; page < maxPages; page++) {
    endIfStopping();
    const res = await fetch(url, {
      headers: {
        authorization: `Bearer ${args.accessToken}`,
        Prefer: 'IdType="ImmutableId", outlook.body-content-type="text"',
      },
      // A hung Graph call would stall the whole tick (and overlapping ticks
      // are what make the concurrent-refresh race real) — fail fast instead.
      signal: withStop(AbortSignal.timeout(30_000)),
    });
    if (res.status === 401 || res.status === 403) {
      result.authFailed = true;
      return result;
    }
    if (res.status === 429) {
      // Graph throttling: stop this tick, resume from the same cursor next
      // tick (we deliberately did NOT advance result.cursor past `url`).
      console.warn(`[outlook-sync] throttled (429) for ${args.userId}; retrying next tick`);
      result.errors += 1;
      result.failure = "throttled";
      return result;
    }
    if (!res.ok) {
      console.warn(`[outlook-sync] delta fetch failed for ${args.userId}: http ${res.status}`);
      result.errors += 1;
      result.failure = "error";
      return result;
    }
    const body = (await res.json()) as GraphDeltaPage;

    for (const msg of body.value ?? []) {
      // Deletions/moves-out surface as @removed entries — Klorn keeps past
      // mail (AttentionItem/DecisionLabel reference it), so skip them.
      if (!msg.id || msg["@removed"] !== undefined) continue;
      endIfStopping();
      result.fetched += 1;
      try {
        const persisted = await persistOutlookMessage(args, { ...msg, id: msg.id });
        if (persisted.isNew) {
          result.inserted += 1;
          result.classified += 1;
        }
      } catch (err) {
        if (isBackgroundStopped(err)) throw err;
        result.errors += 1;
        reportPersistFailure(args, msg.id, err);
      }
    }

    const nextLink = body["@odata.nextLink"];
    const deltaLink = body["@odata.deltaLink"];
    if (nextLink && isGraphLink(nextLink)) {
      // More pages exist. Persist the nextLink as the cursor FIRST so a page
      // cap (or a failure on the next page) resumes instead of restarting.
      result.cursor = nextLink;
      url = nextLink;
      continue;
    }
    if (deltaLink && isGraphLink(deltaLink)) {
      result.cursor = deltaLink;
    }
    return result;
  }

  // Page cap hit with a nextLink still pending — result.cursor already holds
  // it; the next tick resumes the catch-up from there.
  return result;
}
