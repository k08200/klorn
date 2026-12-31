/**
 * Wire contract for the mail list surface under `/api/email` — the inbox
 * list, thread view, mailbox selector, bulk actions, and undoable row
 * actions. Built by packages/api/src/routes/email.ts (+ email-bulk.ts,
 * email-mutations.ts); rendered by the web inbox (app/email/page.tsx).
 * Both sides import these types, so a shape change that would desync
 * server and client fails to compile instead of failing in production.
 *
 * Drift this contract caught on arrival: the server's thread rows never
 * included `summary` on the real (Gmail) path — the web list had been
 * declaring and rendering a field only demo mode sent.
 */

import type { V3ItemBlock, V3TodayFields } from "./attention-v3.js";
import type { LiveTier, TrustWire } from "./firewall.js";
import type { ProviderFailureCode } from "./provider-failure.js";

export type EmailPriority = "URGENT" | "NORMAL" | "LOW";

/** Candidate-intake pipeline status (résumé / profile emails). */
export type CandidateIntakeStatus =
  | "NEEDS_ANALYSIS"
  | "NEEDS_INFO"
  | "READY_TO_REVIEW"
  | "REVIEWING"
  | "CONTACTED"
  | "SHORTLISTED"
  | "REJECTED"
  | "ARCHIVED";

export interface CandidateIntakeEvidenceFile {
  filename: string;
  category: string | null;
  summary: string | null;
  analysisStatus: string | null;
  needsManualReview: boolean;
  reviewReason: string | null;
}

/** A candidate-intake row as serialized on the wire (dates are ISO strings). */
export interface CandidateIntakeWire {
  id: string;
  emailId: string;
  status: CandidateIntakeStatus;
  name: string | null;
  role: string | null;
  contact: string | null;
  emailAddress: string | null;
  phone: string | null;
  summary: string;
  confidence: number;
  missingFields: string[];
  evidenceFiles: CandidateIntakeEvidenceFile[];
  notes: string | null;
  lastDetectedAt: string;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  duplicateKey: string | null;
  duplicateCount: number;
  duplicateEmailIds: string[];
  duplicateReasons: string[];
}

/** Compact candidate preview attached to list rows (full row: candidateIntake). */
export interface CandidateProfilePreview {
  name: string | null;
  role: string | null;
  contact: string | null;
  summary: string;
  missingFields: string[];
  confidence: number;
  evidenceCount: number;
  intakeStatus: string | null;
}

export interface EmailListItem {
  id: string;
  gmailId: string;
  threadId: string | null;
  /**
   * null = the primary Google inbox; a string = the linked secondary inbox
   * this message arrived in. Clients map this to a per-message inbox badge.
   */
  linkedInboxAccountId: string | null;
  from: string;
  senderEmail: string | null;
  trust: TrustWire | null;
  /**
   * Firewall lane for this message, normalized server-side — retired v1
   * values never reach the wire (AUTO folds to QUEUE, CALL to PUSH). null =
   * not judged yet; clients render no chip, never a guessed lane.
   */
  tier: LiveTier | null;
  /**
   * Why the message sits in its lane, resolved in the user's notification
   * language (a static reason key is localized; free text passes through).
   * Display-only, never a trust signal. null = no stored reason.
   */
  tierReason?: string | null;
  /**
   * Attention engine v3 decision, for a user under the policy only (attention-v3.ts).
   * Its reasons carry evidence quoted from the mail: render it inert (V3Reason.evidence).
   */
  v3?: V3ItemBlock;
  /**
   * Messages of this row's thread inside the requested view. Set only on a
   * thread-grouped page (`threads=1` with a lane), where the row is the
   * thread's newest message in the view; absent otherwise.
   */
  threadCount?: number;
  to: string;
  subject: string;
  snippet: string | null;
  date: string;
  labels: string[];
  isRead: boolean;
  isStarred: boolean;
  priority: EmailPriority;
  category: string | null;
  summary: string | null;
  keyPoints: string[];
  actionItems: string[];
  sentiment: string | null;
  needsReply: boolean;
  attachmentCount: number;
  attachmentCandidateCount: number;
  attachmentPendingCount: number;
  attachmentFallbackCount: number;
  attachmentUnsupportedCount: number;
  attachmentCategories: string[];
  candidateProfilePreview: CandidateProfilePreview | null;
  candidateIntake: CandidateIntakeWire | null;
  /**
   * The mail names a List-Unsubscribe target. Set only while the server opened
   * the unsubscribe actions to this user (`user.unsubscribeActions`); absent
   * otherwise. An Outlook mail counts once its headers were read (lazily).
   */
  unsubscribable?: boolean;
}

/**
 * `GET /api/email` — the paged inbox list. With the opt-in `hideHandled=1`
 * (or `true`) it leaves out mail whose attention item is DISMISSED (Done) or
 * SNOOZED with a wake-up time still ahead (Later); `total` then counts the
 * same rows. Absent, the list is unchanged. `filter=candidates` cannot be
 * combined with it (400).
 *
 * With the opt-in `threads=1` (or `true`) together with a lane (`tier`, ALL
 * included, while lane reads are on) the page holds one row per thread — the
 * thread's newest message in the view, carrying `threadCount` — and `total`
 * counts threads. Without a lane `threads` is ignored.
 */
export interface EmailListResponse extends V3TodayFields {
  emails: EmailListItem[];
  /** "gmail" = the real DB-backed inbox (any connected source, IMAP included). */
  source: "gmail" | "demo";
  /**
   * true when the user has no connected mail source at all (no Google token,
   * no linked or IMAP inbox). The answer is then empty — never demo mail.
   * `source` stays "demo" alongside it for older clients; absent otherwise.
   */
  needsConnection?: true;
  total: number;
  unread: number;
  page: number;
  /**
   * MAIL_V3 search (`GET /api/email?q=`) only: the operators in `q` the server
   * did not understand and left out of the filter, as typed. Absent otherwise.
   */
  searchIgnored?: string[];
}

/** Mail in one lane: every message, and the unread ones among them. */
export interface EmailLaneCount {
  total: number;
  unread: number;
  /** Distinct threads in the lane (a thread's messages may span several stored tiers; counted once per folded lane). */
  threads: number;
}

/** One entry per live lane — retired values are folded server-side. */
export type EmailLaneCounts = Record<LiveTier, EmailLaneCount>;

/**
 * `GET /api/email/lane-counts?inbox=` — feeds Mail's lane control (MAIL_V2).
 * `inbox` scopes it to one connected account exactly as on the list.
 */
export interface EmailLaneCountsResponse {
  counts: EmailLaneCounts;
  source: "gmail" | "demo";
  /**
   * true when the user has no connected mail source at all (no Google token,
   * no linked or IMAP inbox). The answer is then empty — never demo mail.
   * `source` stays "demo" alongside it for older clients; absent otherwise.
   */
  needsConnection?: true;
}

/** A category the user can pin on a sender (`PUT /api/email/sender-labels`). */
export type SenderLabelCategory =
  | "internal"
  | "customer"
  | "investor"
  | "system"
  | "billing"
  | "promotions";

/** What a sender label covers: one address, or everyone at a domain. */
export type SenderLabelScope = "sender" | "domain";

/** Every category a row's relationship label can show (RowSignalWire). */
export type SenderLabelShown = SenderLabelCategory | "social" | "updates" | "forums";

/**
 * The reader's sender label: what a correction would target and what the
 * row shows now. The server derives `address` and `domain` — a client never
 * builds the domain itself.
 */
export interface ReaderSenderLabel {
  /** The lowercase address a "this address" correction targets. */
  address: string;
  /** The domain a "whole domain" correction targets; null for a public mail provider. */
  domain: string | null;
  /** The relationship label the row shows; null when it shows none. */
  current: SenderLabelShown | null;
  /** Which of the user's own corrections set `current`; null = derived from evidence. */
  correction: SenderLabelScope | null;
}

/**
 * `GET /api/email/:id/reader-context?tier=&inbox=&filter=&search=` — what the
 * Mail v2 reader header shows beyond the mail itself (MAIL_V2): the lane and
 * why, the account, the relationship facts that left the list row, and the
 * mail's neighbours in the list view it was opened from.
 */
export interface EmailReaderContextResponse {
  /** The recorded lane; null = not judged yet (never a guessed lane). */
  tier: LiveTier | null;
  /** Why that lane, in the user's notification language; null when none is recorded. */
  tierReason: string | null;
  /** null = the primary account; a string = the linked inbox it arrived in. */
  linkedInboxAccountId: string | null;
  /**
   * True only as a recorded fact: no reply history with this sender and no
   * category claim (a newsletter is never a "first contact").
   */
  firstContact: boolean;
  /** How many times the user has written to this sender; null when unknown. */
  repliedCount: number | null;
  /** The sender label and its correction targets; null when the From has no address (or demo mail). */
  senderLabel: ReaderSenderLabel | null;
  /** The mail just above this one in that view (newer); null at the top. */
  newerId: string | null;
  /** The mail just below this one in that view (older); null at the end. */
  olderId: string | null;
  /**
   * Attention engine v3 decision, for a user under the policy only (attention-v3.ts).
   * Its reasons carry evidence quoted from the mail: render it inert (V3Reason.evidence).
   */
  v3?: V3ItemBlock;
}

/**
 * Which mail service a connected inbox lives on. Mirrors the API's
 * InboxProviderName (Phase 1 of the multi-provider plan). Clients must treat
 * unknown values as "a provider without a full action surface" — new
 * providers may appear before every client updates.
 */
// KLORN: the Klorn address (step E1a of the unified platform plan).
// DAUM … ZOHOPRO: the fixed-host app-password IMAP presets (provider phase 2);
// ZOHOPRO is a Zoho organization (paid) mailbox, which has its own hosts.
export type InboxProvider =
  | "GOOGLE"
  | "NAVER"
  | "ICLOUD"
  | "OUTLOOK"
  | "IMAP"
  | "KLORN"
  | "DAUM"
  | "KAKAO"
  | "YAHOO"
  | "AOL"
  | "FASTMAIL"
  | "ZOHO"
  | "ZOHOPRO";

/**
 * A mailbox the user can scope the list to. `id === null` is the primary
 * Google inbox; a string id is a linked secondary inbox.
 */
/** What a mailbox is FOR — declared by the user, never inferred. Feeds the
 *  analysis prompts (a personal inbox must not be scored as a work inbox). */
export type InboxPurpose = "work" | "personal" | "mixed";

export interface InboxOption {
  id: string | null;
  email: string | null;
  kind: "primary" | "linked";
  needsReconnect: boolean;
  /**
   * false = mail cannot leave from it: its provider has no sending, or it is the
   * primary address of a person who never connected Google. An account that only
   * needs reconnecting is `true` here. Optional on the wire: an older server sends none.
   */
  canSend?: boolean;
  provider: InboxProvider;
  /** Null until the user answers. */
  purpose: InboxPurpose | null;
  /**
   * The user's own short name for the mailbox ("Work"), at most 24 characters;
   * null = show the address. Set with `PATCH /api/email/inboxes/label` (MAIL_V3).
   * Optional on the wire: an older server sends none.
   */
  label?: string | null;
  /**
   * ISO time of the last completed sync; null when none has completed yet.
   * Optional on the wire: an older server sends none.
   */
  lastSyncedAt?: string | null;
}

/** `PATCH /api/email/inboxes/label` body (MAIL_V3). "" / null clears the label. */
export interface InboxLabelRequest {
  /** "primary" or one of the caller's linked inbox ids. */
  inbox: string;
  label: string | null;
}

/** `GET /api/email/inboxes` — the caller's mailboxes for the inbox selector. */
export interface InboxesResponse {
  inboxes: InboxOption[];
  /** The user's declared company email domains (lowercase hostnames) — a
   *  sender on one is 회사 as a recorded fact. Empty until declared. */
  companyDomains: string[];
  /** The user's own words about what matters ("investor mail first"),
   *  read by the lane judge and the analysis preamble. Null until set. */
  priorities: string | null;
}

/** Why a mailbox's last poll failed. The client puts it into words. */
export type MailSyncErrorCode = "auth" | "unreachable" | "throttled" | "error";

/**
 * - `ok`: the last poll succeeded (or the mailbox is not polled: the Klorn address).
 * - `pending`: connected, not synced yet.
 * - `error`: the last poll failed; `errorCode` says why. Klorn keeps trying.
 * - `reconnect`: the provider refused the stored credentials; only the user can fix it.
 */
export type AccountHealthStatus = "ok" | "pending" | "error" | "reconnect";

/** One connected mail account in Settings -> Accounts -> Account health. */
export interface AccountHealthEntry {
  /** Null for the primary Google inbox; else the linked account id. */
  id: string | null;
  email: string | null;
  provider: InboxProvider;
  kind: "primary" | "linked";
  status: AccountHealthStatus;
  /** ISO time of the last successful sync; null when never (or not polled). */
  lastSyncedAt: string | null;
  errorCode: MailSyncErrorCode | null;
  errorAt: string | null;
  /** What the user needs to do, or null when nothing. */
  action: "reconnect" | null;
}

/** `GET /api/email/accounts/health` */
export interface AccountHealthResponse {
  accounts: AccountHealthEntry[];
}

export interface EmailThreadRow {
  threadId: string;
  subject: string;
  participants: string[];
  messageCount: number;
  hasUnread: boolean;
  latestPriority: EmailPriority;
  /** AI summary of the latest message in the thread. */
  summary: string | null;
  lastMessage: {
    id: string;
    from: string;
    snippet: string | null;
    receivedAt: string;
    isRead: boolean;
  };
}

/** `GET /api/email/threads` — the grouped thread view. */
export interface EmailThreadListResponse {
  threads: EmailThreadRow[];
  source: "gmail" | "demo";
  /**
   * true when the user has no connected mail source at all (no Google token,
   * no linked or IMAP inbox). The answer is then empty — never demo mail.
   * `source` stays "demo" alongside it for older clients; absent otherwise.
   */
  needsConnection?: true;
  total: number;
  page: number;
}

/** `POST /api/email/bulk` — success payload (errors are `{ error }` with 4xx). */
export interface EmailBulkActionResponse {
  success: boolean;
  updatedCount: number;
  /**
   * Each message that was not archived. `code` is set when the provider call
   * threw (provider-failure.ts); a provider's soft `{ error }` answer has none.
   */
  failed: Array<{ id: string; error: string; code?: ProviderFailureCode }>;
}

/** `POST /api/email/:id/{archive,delete}/undo` — success payload. */
export interface EmailUndoActionResponse {
  success: boolean;
  gmailId: string;
  emailId: string;
}

/** One thread I am waiting on — the latest thing I sent, unanswered. */
export interface WaitingOnItemWire {
  gmailId: string;
  threadId: string;
  to: string;
  subject: string;
  /** ISO — when I sent it. */
  sentAt: string;
  daysWaiting: number;
  /** "primary" | linked inbox id — where the live read must go. */
  inbox: string;
  /** `POST /api/email/sent/:gmailId/later` takes this mail. Absent from a server without that route. */
  canRemind?: true;
}

/** `GET /api/email/waiting-on?days=` — oldest wait first. */
export interface WaitingOnResponse {
  items: WaitingOnItemWire[];
  /** The floor that was applied (the request's `days`, or the default). */
  minDays: number;
}

/** How an unsubscribe is carried out, most automatic first. */
export type EmailUnsubscribeMethod = "one-click" | "mailto" | "link";

/**
 * `POST /api/email/:id/unsubscribe` — success payload. `done` is true when
 * Klorn unsubscribed on the user's behalf (RFC 8058 one-click POST, or a mailto
 * sent from the user's own account); `link` means nothing automatic worked and
 * `url` is the list's own page for the user to open.
 */
export type EmailUnsubscribeResponse = (
  | { method: "one-click" | "mailto"; done: true }
  | { method: "link"; done: false; url: string }
) & {
  /**
   * Each more automatic method the mail offered that was tried and did not work,
   * in the order tried, with a code (never the provider's or the list's text).
   * Absent when nothing was skipped.
   */
  skipped?: EmailUnsubscribeSkip[];
};

/**
 * Why an unsubscribe method was skipped. One-click: `unsafe-endpoint` (refused
 * before any request), `request-error` (no answer), `http-<status>`. Mailto:
 * `invalid-target`, `unsupported` (the account cannot send from Klorn),
 * `send-failed`, `receipt-unavailable` (the send receipt could not be written, so
 * nothing was sent), `outcome-unknown` (the unsubscribe mail may have been sent).
 */
export type EmailUnsubscribeSkip =
  | { method: "one-click"; code: string }
  | {
      method: "mailto";
      code:
        | "invalid-target"
        | "unsupported"
        | "send-failed"
        | "receipt-unavailable"
        | "outcome-unknown";
    };

/** One sender that mails the user through a list, in ONE connected account. */
export interface EmailSubscriptionWire {
  /** Normalized sender address (lowercased, display name stripped). */
  sender: string;
  /** Display name from the sender's From header, or null. */
  displayName: string | null;
  /** Linked inbox id; null = the primary account. Never merged across accounts. */
  linkedInboxAccountId: string | null;
  /** The account's address, when known. */
  accountLabel: string | null;
  /** Mail from this sender in this account, within the window. */
  count: number;
  unreadCount: number;
  /** ISO — newest mail from this sender in this account. */
  lastReceivedAt: string;
  /** The most automatic method any of this sender's mail offers. */
  method: EmailUnsubscribeMethod;
}

/** `GET /api/email/subscriptions` — senders by mail count, most first. */
export interface EmailSubscriptionsResponse {
  subscriptions: EmailSubscriptionWire[];
  /** The look-back window applied, in days. */
  windowDays: number;
}

/** `POST /api/email/subscriptions/unsubscribe` — success payload. */
export type EmailSubscriptionUnsubscribeResponse = EmailUnsubscribeResponse & {
  /** Messages archived (0 unless `archive` was requested). */
  archived: number;
  /** Messages whose archive failed. */
  archiveFailed: number;
};

/**
 * `POST /api/email/senders/unsubscribe/preview` — what one confirmation will do,
 * before anything happens (docs/design/mail-cleanup-actions.md, PR5). The
 * confirm sheet shows the method, and for a mailto the recipient and the
 * account it is sent from; the confirm then names that recipient
 * (`confirmedRecipient`), and no mailto goes to any other address. A mailto the
 * account cannot send is never offered: the method is then `link`, or the
 * preview answers 400 `CANNOT_SEND`.
 */
export interface SenderUnsubscribePreview {
  /** The mail whose List-Unsubscribe header is used (the sender's newest that has one). */
  emailId: string;
  /** Normalized sender address; null when the mail's From had none. */
  sender: string | null;
  displayName: string | null;
  /** Linked inbox id; null = the primary account. */
  linkedInboxAccountId: string | null;
  /** The account's address, when known. */
  accountLabel: string | null;
  method: EmailUnsubscribeMethod;
  /**
   * The address a mailto unsubscribe is sent to, from the account above — also
   * when a one-click POST comes first and the mailto is its fallback. null when
   * the mail names no sendable mailto.
   */
  mailtoRecipient: string | null;
  /** Host of the list's own page or endpoint, for display; null when none. */
  linkHost: string | null;
  /** Mail from this sender in this account that "also archive" moves (starred mail is kept). */
  archivable: number;
  /** More mail matches than one clean-up takes: "also archive" would be refused. */
  archiveTooMany: boolean;
}

/**
 * How the "also archive existing mail" part of an unsubscribe went: a mail action
 * batch (undoable from "recently cleaned"), or why nothing was archived.
 * `SKIPPED` codes: `NOT_UNSUBSCRIBED` (no sender of a bulk run was unsubscribed,
 * so nothing was archived), `NOTHING_TO_ARCHIVE`, `TOO_MANY`, `BATCH_RUNNING`
 * (another clean-up is still running; try again), `NO_SENDER`, `ARCHIVE_FAILED`
 * (the unsubscribe happened; the archive did not run — archive from the list).
 */
export interface SenderArchiveOutcome {
  batchId: string | null;
  status: "RUNNING" | "DONE" | "PARTIAL" | "FAILED" | "SKIPPED";
  requested: number;
  succeeded: number;
  failed: number;
  code?: string;
}

/**
 * How the "also block this sender" part of an unsubscribe went
 * (`alsoBlock: true`, after the unsubscribe and the archive). The block only
 * moves mail that arrives from now on: the mail already here is the archive's.
 * `FAILED` codes: `TOO_MANY_BLOCKS` (the cap was reached meanwhile),
 * `BLOCK_FAILED` (the unsubscribe happened; the block was not saved).
 */
export type SenderUnsubscribeBlockOutcome =
  | {
      status: "BLOCKED";
      id: string;
      scope: "SENDER" | "DOMAIN";
      value: string;
      mode: "SPAM" | "TRASH" | "ARCHIVE";
    }
  | { status: "FAILED"; code: string };

/** `POST /api/email/senders/unsubscribe` — the `data` of the success envelope. */
export interface SenderUnsubscribeResult {
  unsubscribe: EmailUnsubscribeResponse;
  /** The ledger entry of the unsubscribe (never undoable); null for a handed-back link. */
  ledgerBatchId: string | null;
  /** null when `alsoArchive` was false. */
  archive: SenderArchiveOutcome | null;
  /** null when `alsoBlock` was not asked for. */
  block: SenderUnsubscribeBlockOutcome | null;
}

/** One sender of a bulk unsubscribe, as it went. */
export interface BulkUnsubscribeItemResult {
  sender: string;
  linkedInboxAccountId: string | null;
  status: "done" | "skipped" | "failed";
  /**
   * Why it was skipped or failed, a fixed code: `NOT_FOUND`, `NO_UNSUBSCRIBE_INFO`,
   * `NEEDS_CONFIRMATION` (no one-click target: confirm that sender on its own),
   * a cap (`user-cap`, `host-cap`, `global-cap`, `quota-unavailable`), a one-click
   * failure (`unsafe-endpoint`, `request-error`, `http-<status>`), or `INTERNAL`.
   */
  code?: string;
}

/** `POST /api/email/senders/unsubscribe/bulk` — the `data` of the success envelope. */
export interface BulkUnsubscribeResult {
  items: BulkUnsubscribeItemResult[];
  ledgerBatchId: string | null;
  /** One archive for every sender that was unsubscribed; null when `alsoArchive` was false. */
  archive: SenderArchiveOutcome | null;
}

/** `GET /api/email/actions/ads` — how much advertising there is; `more` = at least. */
export interface AdsFound {
  count: number;
  senders: number;
  more: boolean;
}

/** `POST /api/email/actions/ads/plan` — what "Clear all advertising" would archive. */
export interface AdsPlan {
  planId: string;
  idsHash: string;
  count: number;
  /** One press holds the newest 1000; there is more after it. */
  more: boolean;
  senders: Array<{
    address: string;
    name: string | null;
    count: number;
    /** One press can unsubscribe from it too. */
    unsubscribable: boolean;
  }>;
}

/** `POST /api/email/actions/ads/clear` — the archive's answer, and the unsubscribes. */
export interface ClearAdsResult {
  batchId: string | null;
  status: "RUNNING" | "DONE" | "PARTIAL" | "FAILED";
  requested: number;
  succeeded: number;
  failed: Array<{ id: string; code: string }>;
  unsubscribed: number;
  unsubscribeFailed: number;
}

/**
 * `POST /api/email/send` body — a new message, sent with exactly these bytes.
 * `linkedInboxAccountId` picks the account it leaves from: "primary" = the
 * primary inbox; otherwise the id of one of the caller's linked inboxes. Absent /
 * null = the primary inbox (as before the field existed), except on a reply (see
 * below). An id that is not the caller's is 404 (never a silent primary send), a
 * non-id value 400, and a linked mailbox whose provider cannot send from Klorn 501.
 * `inReplyToEmailId` names the caller's own mail this message answers (the web
 * AI-draft reply, whose recipient and subject the user may edit): the API
 * records the reply as `POST /api/email/:id/reply` does (reply chip, REPLIED on
 * the decision ledger, "waiting on") and threads it into the original when the
 * original lives on the sending account. With no `linkedInboxAccountId` the reply
 * leaves from the inbox the original arrived in, the account `/:id/reply` uses; a
 * named account still wins. If that inbox has since been unlinked, `/send` is 404
 * and nothing is sent. Another user's id is 404 and nothing is sent; a non-id
 * value 400.
 */
export interface SendEmailRequest {
  to: string;
  subject: string;
  body: string;
  linkedInboxAccountId?: string | null;
  inReplyToEmailId?: string | null;
  /**
   * The caller's own sent mail this one follows up, by provider id
   * (`WaitingOnItemWire.gmailId`): it joins that conversation. PEOPLE_HOME only:
   * ignored while the flag is closed to the caller; 400 together with
   * `inReplyToEmailId`.
   */
  followUpGmailId?: string | null;
  /**
   * Extra recipients (COMPOSE_V2_ENABLED), one plain address each. Absent or
   * empty = the one-recipient send. While the flag is closed to the caller a
   * non-empty list is 400 (never dropped). Duplicates of `to` or of each other
   * are removed; at most 20 recipients in all. Bcc never appears in a header.
   * When present, the receipt's `payloadHash` covers them too.
   */
  cc?: string[];
  bcc?: string[];
}

/** One of the other people on a mail (`replyAll` of `GET /api/email/:id`). */
export interface ReplyAllPerson {
  address: string;
  name: string | null;
  /** A mailing list: everyone on it gets the reply. */
  list: boolean;
}

/**
 * Who a reply to everyone reaches besides the sender (REPLY_ALL_ENABLED). Null
 * where Reply all is not offered: nobody else on the mail, or an inbox whose
 * mail does not keep every address.
 */
export interface ReplyAllWire {
  people: ReplyAllPerson[];
  /** On the mail, but no reply can go to them. */
  noReply: string[];
  /** The user's own addresses were on it and are left out. */
  ownLeftOut: boolean;
  /** Some addresses could not be read: the list may miss someone. */
  incomplete: boolean;
}

/** One suggestion from `GET /api/email/recipients?q=&limit=` (COMPOSE_V2_ENABLED; 404 while off). */
export interface RecipientSuggestion {
  name: string | null;
  address: string;
}

export interface RecipientsResponse {
  recipients: RecipientSuggestion[];
}

/**
 * The deterministic-floor receipt of a user-initiated send, added to the
 * success response of `POST /api/email/send` and `POST /api/email/:id/reply`
 * while MANUAL_SEND_RECEIPTS_ENABLED is on (absent otherwise). `payloadHash` is
 * `sendEmailPayloadHash({ to, subject, body })` — plus `cc` / `bcc` as sorted,
 * lowercased lists when the send has them — (packages/api
 * judge/attention-floor.ts, schema `v`) over the bytes the provider received —
 * a client that hashes what its confirm sheet showed gets the same hex. `id` is
 * the server's SendReceipt row. No recipient or content is echoed.
 */
export interface SendReceiptWire {
  id: string;
  v: "v1";
  /** "forward_external": POST /:id/forward (COMPOSE_V2). */
  action: "send_email" | "forward_external";
  payloadHash: string;
  /** ISO time the receipt was minted (the send's approval). */
  approvedAt: string;
}

/**
 * Undo send (MAIL_V3). While the user's send delay is above 0, `POST
 * /api/email/send`, `/compose` and `/:id/reply` answer HTTP 202 with this
 * instead of the provider result: the message leaves at `sendAt` unless `POST
 * /api/email/outbox/:outboxId/cancel` takes it back first. A chat-approved
 * send that is held answers the approve route with `held` carrying the same
 * fields. With the delay at 0 (and always while MAIL_V3 is closed) the routes
 * answer exactly as before.
 */
export interface HeldSendResponse {
  held: true;
  /** The id to cancel or poll (`GET /api/email/outbox/:outboxId`). */
  outboxId: string;
  /** ISO time the message leaves. */
  sendAt: string;
  delaySeconds: number;
  /** `/compose` only: the attachments held with it. */
  attachedCount?: number;
}

/** Where a held send is. SENT / FAILED / CANCELLED are terminal. */
export type HeldSendStatus = "HELD" | "SENDING" | "SENT" | "FAILED" | "CANCELLED";

/** `GET /api/email/outbox/:id` (MAIL_V3). */
export interface HeldSendStatusResponse {
  outboxId: string;
  status: HeldSendStatus;
  /** ISO time it leaves while HELD; null otherwise. */
  sendAt: string | null;
  /**
   * Why a FAILED send did not go out, a fixed code: RECEIPT_UNAVAILABLE,
   * OUTCOME_UNKNOWN (may have been sent — check Sent), UNSUPPORTED, REFUSED,
   * SEND_FAILED, INBOX_UNLINKED, EMAIL_NOT_FOUND. Null otherwise.
   */
  errorCode: string | null;
  /** The provider's answer once sent (same body an immediate send returns). */
  result: unknown;
}

/** A mail that could not be sent, kept for the person to open or discard. */
export interface UnsentMail {
  id: string;
  /** "unconfirmed": no answer came, so it may have left; the person looks in Sent. */
  state: "not_sent" | "unconfirmed";
  /** The fixed code of HeldSendStatusResponse.errorCode, or null. */
  reason: string | null;
  kind: "send" | "compose" | "reply" | "forward";
  /** The linked account it was to leave from; null = the main one. */
  fromInboxId: string | null;
  /** Empty for a reply whose answered mail is gone. */
  to: string;
  cc: string[];
  bcc: string[];
  subject: string;
  /** All of it: a forward's holds the forwarded mail too. */
  body: string;
  /** A forward's own words, without the forwarded mail; null for the others. */
  note: string | null;
  /** The mail it answers or forwards. */
  answersEmailId: string | null;
  /** Names only: the files themselves are not kept. */
  files: { name: string }[];
  failedAt: string;
  /** ISO time the text is deleted. */
  keptUntil: string;
}

/** `GET /api/email/unsent` (FAILED_SEND_KEPT_ENABLED), newest first. */
export interface UnsentMailResponse {
  mails: UnsentMail[];
}

/** `POST /api/email/outbox/:id/cancel` (MAIL_V3); 409 when it already left. */
export interface CancelHeldSendResponse {
  cancelled: true;
  outboxId: string;
}

/** `GET` / `PATCH /api/email/send-settings` (MAIL_V3). */
export interface SendSettingsResponse {
  /** The delay that applies now, 0–30 seconds. */
  sendDelaySeconds: number;
  /** What the user stored; null = the default. */
  stored: number | null;
  defaultSeconds: number;
  maxSeconds: number;
}

/** `PATCH /api/email/send-settings` body: 0–30, or null for the default. */
export interface SendSettingsRequest {
  sendDelaySeconds: number | null;
}

/**
 * `POST /api/email/:id/suggested-replies` (MAIL_V3): three one-line replies
 * for the reader's chips, in a fixed order (accept, decline, info). Cached per
 * mail; `cached` says this answer came from the cache.
 */
export interface SuggestedRepliesResponse {
  emailId: string;
  replies: Array<{ tone: "accept" | "decline" | "info"; text: string }>;
  cached: boolean;
}

/**
 * POST /api/email/:id/forward (COMPOSE_V2). The forwarded text is built by
 * the server from the stored mail; the receipt hash covers the mail's
 * `gmailId`, `to`, `note`, `cc` and `bcc` (forwardExternalPayloadHash).
 */
export interface ForwardEmailRequest {
  to: string;
  /** The user's own text above the forwarded mail. */
  note?: string;
  cc?: string[];
  bcc?: string[];
  /** The original's attachments (EmailAttachment ids) to carry along; at most 10. */
  attachmentIds?: string[];
  /** The hash the confirm sheet showed; any difference is a 409 and nothing is sent. */
  confirmedHash?: string;
  /**
   * ForwardPreviewResponse.textHash of the text on screen. The receipt then covers
   * the message byte for byte; a stored text that changed since is a 409.
   */
  confirmedTextHash?: string;
  /**
   * The client's own id for this send (8-64 letters, digits or dashes), the same on
   * a second try after a lost answer: the same request is then sent only once.
   */
  requestId?: string;
}

/** 429 from send, compose, reply and forward: a Free user's day is full. Nothing was sent. */
export interface FreeSendLimitError {
  error: string;
  code: "FREE_SEND_LIMIT";
  /** People a Free user may write to in any 24 hours. */
  limit: number;
  /** ISO time from which this mail can be sent. */
  opensAt: string;
}

/** The `code` beside `error` when a forward stopped before anything left. */
export type ForwardErrorCode =
  | "FORWARD_CHANGED"
  | "FORWARD_FILE_UNREADABLE"
  | "FORWARD_FILES_TOO_LARGE"
  | "FORWARD_UNSUPPORTED"
  | "FORWARD_NOT_RECORDED"
  | "FORWARD_BUSY";

/** GET /api/email/:id/forward (COMPOSE_V2): what a forward of this mail sends under the note. */
export interface ForwardPreviewResponse {
  subject: string;
  text: string;
  /** False when Klorn holds only the start of the mail, so `text` is cut. */
  complete: boolean;
  textHash: string;
}

export interface ForwardEmailResponse {
  success: true;
  messageId?: string;
  threadId?: string;
  /** The subject that left ("Fwd: …"). */
  subject: string;
  /** The original's attachments carried along. */
  attachedCount: number;
  /** The original's attachments that were not carried. */
  omittedAttachments: number;
  receipt: SendReceiptWire;
}

/**
 * POST /api/email/compose (multipart/form-data) answers this when the message
 * left at once. Form fields: to, subject, body, linkedInboxAccountId?; with
 * COMPOSE_V2 also cc / bcc (JSON lists of addresses), inReplyToEmailId and
 * confirmedHash (sendEmailPayloadHash with each file as an AttachmentDigest);
 * files as `files` parts. A held send answers 202 with HeldSendWire instead.
 */
export interface ComposeEmailResponse {
  success: true;
  messageId?: string;
  threadId?: string | null;
  attachedCount: number;
  /** Present when a receipt was written (MANUAL_SEND_RECEIPTS_ENABLED). */
  receipt?: SendReceiptWire;
}

/**
 * POST /api/email/compose-draft (COMPOSE_V2, mobile stage 2b-4). Writes a
 * new-mail draft from what the user asks for. It only drafts: nothing is
 * sent or saved, and the send still goes through the confirm sheet + receipt.
 */
export interface ComposeDraftRequest {
  /** What the mail should say, in the user's words. */
  intent: string;
  /** The recipient so far; their history with the user shapes the tone. */
  to?: string;
  subject?: string;
  /** The text already in the body, which the draft rewrites or continues. */
  body?: string;
}

export interface ComposeDraftResponse {
  subject: string;
  body: string;
}
