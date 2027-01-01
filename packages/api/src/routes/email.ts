/**
 * Email API — Gmail integration with DB persistence, AI summarization,
 * thread grouping, search, and auto-reply rules.
 *
 * v2: All reads go through local DB (synced from Gmail).
 * Falls back to demo data when Gmail isn't connected.
 */

// The list-surface wire shapes live in @klorn/contract (single source of
// truth with the web inbox) — annotating the handlers below means a response
// change that would desync server and client fails to compile.
import type {
  AccountHealthResponse,
  EmailListResponse,
  EmailThreadListResponse,
  InboxesResponse,
  InboxPurpose,
  LiveTier,
  MailStateView,
  TrustWire,
  V3ItemBlock,
  V3TodayFields,
} from "@klorn/contract";
import { type EmailMessage, type FeedbackSignal, Prisma } from "@prisma/client";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess, requireEntitled } from "../billing/entitlement-guard.js";
import { planHasFeature } from "../billing/stripe.js";
import {
  bulkUnsubscribeEnabled,
  composeV2Enabled,
  emailListTimingOpenTo,
  fourStatesOpenTo,
  laneReadsEnabled,
  MULTI_INBOX_SYNC_ENABLED,
  providerInboxSelectorEnabled,
  replyAllOpenTo,
  replyFilesOpenTo,
  unsubscribeActionsOpenTo,
  webForwardOpenTo,
} from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import {
  isLanePageFilter,
  LANE_FILTERS,
  listLaneInfoByEmail,
  pageEmailIdsInLane,
  pageThreadsInLane,
  parseLaneFilter,
  resolveInboxScope,
} from "../judge/email-lanes.js";
import { resolveTierReason } from "../judge/tier-reason-strings.js";
import { isTier } from "../judge/tiers.js";
import { endedMailIds } from "../judge/today-ended-mail.js";
import { TODAY_WINDOW, todayPushCutoff, todayQueueCutoff } from "../judge/today-push-window.js";
import { noteEmailOutcome } from "../judge/user-outcome.js";
import { isDueHorizonOpenTo } from "../judge/v3/due-source.js";
import { isJudgeV3PolicyEnabled } from "../judge/v3/flags.js";
import { HELD_WINDOW, heldTodayCutoff } from "../judge/v3/held-today.js";
import { budgetDayFor } from "../judge/v3/push-budget-gate.js";
import { CheckedRows, updatedAtVersion } from "../kept-rows.js";
import { getCachedInteractionNode } from "../learning/interaction-graph.js";
import {
  getTrustScore,
  getTrustScoresBulk,
  type TrustScoreResult,
} from "../learning/trust-score.js";
import { COST_CAP_HTTP_STATUS, costCapRefusal } from "../llm/cost-cap-refusal.js";
import { describeLlmFailure } from "../llm/describe-failure.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import { listAccountHealth } from "../mail/account-health.js";
import { fetchStoredAttachmentBytes } from "../mail/attachment-bytes.js";
import { normalizeCompanyDomains } from "../mail/company-domains.js";
import { extractEmailAddress } from "../mail/email-address.js";
import {
  analyzePendingEmailAttachments,
  buildAttachmentCandidateProfile,
  listCandidateProfilesByEmail,
  listEmailAttachments,
  summarizeEmailAttachmentsByEmail,
} from "../mail/email-attachments.js";
import {
  listCandidateIntakesByEmail,
  syncCandidateIntakeForEmail,
  syncRecentCandidateIntakes,
} from "../mail/email-candidate-intake.js";
import type { FeedbackRecord } from "../mail/email-label-feedback.js";
import { summarizeEmailOnDemand } from "../mail/email-summarize.js";
import {
  getEmailThreads,
  reconcileEmails,
  summarizeUnsummarizedEmails,
  syncEmails,
  syncLinkedInboxesForUser,
} from "../mail/email-sync.js";
import { coercePlainBody, htmlToPlainText, renderableEmailHtmlFor } from "../mail/email-text.js";
import { canForwardFrom } from "../mail/forward.js";
import { getLinkedInboxClients } from "../mail/gmail.js";
import { rehydrateHtmlBody } from "../mail/html-body-prune.js";
import { imapOnlySync } from "../mail/imap-only-sync.js";
import { pollImapMailboxesNow } from "../mail/imap-poll-now.js";
import { NOT_KLORN_ADDRESS } from "../mail/klorn-mailbox.js";
import {
  pageMailSearchIds,
  parseMailQuery,
  resolveAccountOperators,
} from "../mail/mail-local-search.js";
import { keptMailRefs } from "../mail/mail-page-refs.js";
import { hasAnyMailSource } from "../mail/mail-source.js";
import { MAIL_V3_FLAGS, mailV3OpenTo } from "../mail/mail-v3-flag.js";
import { getMeetingContext } from "../mail/meeting-context.js";
import { needsReplyReasonText } from "../mail/needs-reply-reason-strings.js";
import {
  looksLikeListMail,
  READER_HEADERS_TIMEOUT_MS,
  withLazyListUnsubscribe,
} from "../mail/outlook-list-unsubscribe.js";
import { canSendFrom, providerCanSend } from "../mail/providers/dispatch.js";
import { isPublicMailboxDomain } from "../mail/public-mailbox-domains.js";
import { replyAllForEmail } from "../mail/reply-all.js";
import { offeredDraftFor } from "../mail/reply-state.js";
import { secondLookFor } from "../mail/second-look-read.js";
import { getSenderDossier } from "../mail/sender-dossier.js";
import { getThreadBrief } from "../mail/thread-brief.js";
import {
  invalidateTriagePriorities,
  normalizeTriagePriorities,
} from "../mail/triage-priorities.js";
import { unsubscribeFromEmail } from "../mail/unsubscribe-action.js";
import { recordUnsubscribeIfOpen } from "../mail/unsubscribe-ledger.js";
import { websiteFormFor } from "../mail/website-form-reply.js";
import { pageMatters, parseStateView, stateInfoFor } from "../mail-state/read.js";
import { sentOnly } from "../mail-state/sent-only.js";
import { noteEmailBellRowsRead } from "../notify/email-bell.js";
import { senderEmail } from "../notify/notification-format.js";
import { LANG_QUERY_PROPERTY, readerLanguageFor } from "../notify/request-language.js";
import { phaseTimer } from "../ops/phase-timer.js";
import { effectivePlan } from "../org/effective-tier.js";
import { createTask } from "../pim/tasks.js";
import { publicFailure } from "../public-failure.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { toShippedLanguage } from "../shipped-languages.js";
import { cohortGate } from "./cohort-gate.js";
import { registerEmailAnswerRoutes } from "./email-answers.js";
import { registerEmailAttachmentsRoutes } from "./email-attachments.js";
import { registerEmailBulkRoutes } from "./email-bulk.js";
import { registerEmailCandidatesRoutes } from "./email-candidates.js";
import { emailComposeDraftRoutes } from "./email-compose-draft.js";
import { registerEmailFeedbackRoutes } from "./email-feedback.js";
import { emailForwardRoutes } from "./email-forward.js";
import { registerEmailLaneRoutes } from "./email-lanes.js";
import { registerEmailLaterRoutes } from "./email-later.js";
import { registerEmailMailboxRoutes } from "./email-mailbox.js";
import { registerEmailMutationsRoutes } from "./email-mutations.js";
import { registerEmailOutboxRoutes } from "./email-outbox.js";
import { emailRecipientsRoutes } from "./email-recipients.js";
import { registerEmailRepliesRoutes } from "./email-replies.js";
import { registerEmailRulesRoutes } from "./email-rules.js";
import { registerEmailSenderLabelRoutes } from "./email-sender-labels.js";
import { registerEmailStateRoutes } from "./email-states.js";
import { emailSubscriptionsRoutes } from "./email-subscriptions.js";
import { registerEmailWaitingRoutes } from "./email-waiting.js";
import { laneThreadsUserLimit, replyIfQueryTimedOut } from "./lane-read-guards.js";

const MAX_PAGE = 10_000; // guardrail: paging past ~500k rows is a client bug, not a real request

/**
 * Parse a `?page=` query value into a safe 1-based page number. A missing,
 * non-numeric, or negative value collapses to page 1 (a negative would make
 * Prisma's `skip` throw a 500); an absurdly large value is clamped so `skip`
 * can't be pushed arbitrarily high by query-string manipulation.
 */
function parsePageNum(page: string | undefined): number {
  const n = Number.parseInt(page ?? "1", 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, MAX_PAGE);
}

/**
 * Slice of TrustScoreResult that we ship to the inbox UI. Keeping this
 * compact (no avgDelayDays / lateCount) so list payloads stay small —
 * details live in /contacts/:id when the user wants the full picture.
 */
/** htmlBody → plain text for the detail view; failures degrade to null (snippet fallback). */
function projectHtmlBody(htmlBody: string | null, emailId: string, userId: string): string | null {
  if (!htmlBody) return null;
  try {
    return htmlToPlainText(htmlBody);
  } catch (err) {
    logDbFailure("[EMAIL] htmlBody projection failed", err, { level: "error", ids: { emailId } });
    captureDbFailure("[EMAIL] htmlBody projection failed", err, {
      tags: { scope: "email.detail.html_project", userId },
      extra: { emailId },
    });
    return null;
  }
}

/**
 * Body for the detail view. Rows persisted before the coercePlainBody guard
 * can still hold raw HTML in `body` (senders that ship HTML source inside the
 * text/plain part — observed 2026-08-13, Paddle). Coercing at read time heals
 * those rows without a backfill; failures degrade like projectHtmlBody.
 */
function serveBody(
  body: string | null,
  htmlBody: string | null,
  emailId: string,
  userId: string,
): string | null {
  try {
    const coerced = coercePlainBody(body, htmlBody);
    if (coerced !== null) return coerced;
  } catch (err) {
    logDbFailure("[EMAIL] body coercion failed", err, { level: "error", ids: { emailId } });
    captureDbFailure("[EMAIL] body coercion failed", err, {
      tags: { scope: "email.detail.body_coerce", userId },
      extra: { emailId },
    });
    if (body) return body;
  }
  return projectHtmlBody(htmlBody, emailId, userId);
}

function trustToWire(t: TrustScoreResult | undefined | null): TrustWire | null {
  if (!t) return null;
  return {
    badge: t.badge,
    label: t.label,
    onTimeRate: t.onTimeRate,
    totalCount: t.totalCount,
  };
}

// ─── Demo Data ────────────────────────────────────────────────────────────

const DEMO_EMAILS = [
  {
    id: "demo-1",
    gmailId: "demo-1",
    threadId: "thread-1",
    from: "investor@vc.com",
    to: "me@startup.com",
    subject: "Follow-up: Series A Discussion",
    snippet: "Hi, I wanted to follow up on our conversation last week about the Series A round...",
    body: "Hi,\n\nI wanted to follow up on our conversation last week about the Series A round. We're very interested in leading the round and would love to schedule a call this week to discuss terms.\n\nBest,\nInvestor",
    date: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
    labels: ["INBOX", "IMPORTANT"],
    isRead: false,
    isStarred: false,
    priority: "URGENT" as const,
    // Demo lanes are hand-assigned to what the judge would say — the
    // logged-out list must show chips without overstating the lanes.
    tier: "PUSH" as const,
    category: "business",
    summary: "Series A investor follow-up meeting request",
    keyPoints: ["Interested in leading the Series A", "Requested a call this week"],
    actionItems: ["Schedule a call with the investor"],
    sentiment: "positive",
    receivedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: "demo-2",
    gmailId: "demo-2",
    threadId: "thread-2",
    from: "team@notion.so",
    to: "me@startup.com",
    subject: "Your weekly Notion digest",
    snippet:
      "Here's what happened in your workspace this week: 12 pages updated, 3 new databases...",
    body: "Here's what happened in your workspace this week:\n- 12 pages updated\n- 3 new databases created\n- 5 new members joined",
    date: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
    labels: ["INBOX"],
    isRead: true,
    isStarred: false,
    priority: "LOW" as const,
    tier: "INFO" as const,
    category: "automated",
    summary: "Weekly Notion activity summary",
    keyPoints: ["12 pages updated", "3 databases created"],
    actionItems: [],
    sentiment: "neutral",
    receivedAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: "demo-3",
    gmailId: "demo-3",
    threadId: "thread-3",
    from: "partner@company.co",
    to: "me@startup.com",
    subject: "Partnership Proposal — Q2 Collaboration",
    snippet:
      "We'd love to explore a partnership opportunity with your team for the upcoming quarter...",
    body: "We'd love to explore a partnership opportunity with your team for the upcoming quarter. Our proposal includes co-marketing, API integration, and revenue sharing.",
    date: new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString(),
    labels: ["INBOX"],
    isRead: false,
    isStarred: false,
    priority: "NORMAL" as const,
    tier: "QUEUE" as const,
    category: "business",
    summary: "Q2 partnership proposal with co-marketing and API integration",
    keyPoints: ["Co-marketing proposal", "API integration", "Revenue sharing"],
    actionItems: ["Review the partnership proposal and reply"],
    sentiment: "positive",
    receivedAt: new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: "demo-4",
    gmailId: "demo-4",
    threadId: "thread-4",
    from: "noreply@github.com",
    to: "me@startup.com",
    subject: "[Klorn] New pull request #42: Add calendar integration",
    snippet: "k08200 opened a new pull request in Klorn/probeai: Add calendar integration...",
    body: "k08200 opened a new pull request:\n\nAdd calendar integration\n\nThis PR adds Google Calendar sync and event management.",
    date: new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString(),
    labels: ["INBOX", "CATEGORY_UPDATES"],
    isRead: true,
    isStarred: false,
    priority: "NORMAL" as const,
    tier: "INFO" as const,
    category: "engineering",
    summary: "Calendar integration PR #42 opened",
    keyPoints: ["Adds Google Calendar sync", "Adds event management"],
    actionItems: ["Review the pull request"],
    sentiment: "neutral",
    receivedAt: new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString(),
  },
  {
    id: "demo-5",
    gmailId: "demo-5",
    threadId: "thread-5",
    from: "accounting@service.com",
    to: "me@startup.com",
    subject: "Invoice #INV-2026-0089 — March Services",
    snippet: "Please find attached the invoice for March 2026 services. Total: $2,450.00...",
    body: "Please find attached the invoice for March 2026 services.\n\nTotal: $2,450.00\nDue Date: April 15, 2026\n\nPayment instructions enclosed.",
    date: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    labels: ["INBOX"],
    isRead: false,
    isStarred: false,
    priority: "NORMAL" as const,
    // QUEUE, not INFO: this row carries an action item and a due date, and
    // accounting@ matches no automated-sender pattern — the real judge's
    // transactional signal would not fire here.
    tier: "QUEUE" as const,
    category: "billing",
    summary: "March services invoice for $2,450 due April 15",
    keyPoints: ["$2,450 invoice", "Payment due April 15"],
    actionItems: ["Process invoice payment"],
    sentiment: "neutral",
    receivedAt: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
  },
];

const SKIP_PATTERNS = [
  /noreply@/i,
  /no-reply@/i,
  /donotreply@/i,
  /notifications?@/i,
  /mailer-daemon@/i,
  /newsletter@/i,
];

// Reply-needed feedback constants and types are exported so the feedback
// sub-routes (registered via registerEmailFeedbackRoutes) can share them
// with the rest of routes/email.ts. The serializer that reads them lives
// next to the shape definitions for the same reason.
export type ReplyNeededChoice =
  | "needed"
  | "today"
  | "waiting_on_me"
  | "waiting_on_them"
  | "not_needed"
  | "later"
  | "done";

export const REPLY_NEEDED_TOOL = "reply_needed";
export const REPLY_NEEDED_CHOICES = new Set<ReplyNeededChoice>([
  "needed",
  "today",
  "waiting_on_me",
  "waiting_on_them",
  "not_needed",
  "later",
  "done",
]);
export const REPLY_SIGNAL_BY_CHOICE: Record<ReplyNeededChoice, FeedbackSignal> = {
  needed: "APPROVED",
  today: "APPROVED",
  waiting_on_me: "APPROVED",
  waiting_on_them: "SNOOZED",
  not_needed: "REJECTED",
  later: "SNOOZED",
  done: "DISMISSED",
};
export const REPLY_CHOICE_BY_SIGNAL: Partial<Record<FeedbackSignal, ReplyNeededChoice>> = {
  APPROVED: "needed",
  REJECTED: "not_needed",
  SNOOZED: "later",
  DISMISSED: "done",
};

export function serializeFeedback(row: FeedbackRecord) {
  return {
    id: row.id,
    emailId: row.emailId,
    originalPriority: row.originalPriority,
    correctedPriority: row.correctedPriority,
    reason: row.reason,
    signals: row.signals,
    note: row.note,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Accepts either a legacy JSON-stringified array (`'["a","b"]'`) or an
 * already-parsed JSONB value from Prisma. After the migration to JSONB
 * (#329, #330 chain) the columns return parsed values directly; this
 * shim keeps callers stable while we walk through fields one PR at a
 * time. Always returns a plain `string[]`.
 */
export function parseJsonArray(value: unknown): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string");
  if (typeof value === "string") {
    if (!value) return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Same shape-tolerant helper for object-typed JSON columns. Accepts a
 * JSON string (legacy TEXT column) or an already-parsed JSONB object.
 */
export function parseJsonRecord(value: unknown): Record<string, string | number | boolean | null> {
  if (value == null) return {};
  if (typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, string | number | boolean | null>;
  }
  if (typeof value !== "string" || !value) return {};
  try {
    const parsed = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, string | number | boolean | null>;
  } catch {
    return {};
  }
}

export function looksReplyNeeded(input: {
  needsReply?: boolean | null;
  priority?: string | null;
  category?: string | null;
  actionItems?: string[] | null;
  from?: string | null;
}): boolean {
  if (typeof input.needsReply === "boolean") return input.needsReply;
  if (input.from && SKIP_PATTERNS.some((pattern) => pattern.test(input.from ?? ""))) return false;
  const actionItems = input.actionItems ?? [];
  if (actionItems.length === 0) return false;
  if (input.category && ["automated", "newsletter", "system"].includes(input.category)) {
    return false;
  }
  return input.priority === "URGENT" || actionItems.length > 0;
}

type EmailQueueKey =
  | "all"
  | "reply-needed"
  | "urgent"
  | "unread"
  | "attachments"
  | "candidates"
  | "finance"
  | "legal"
  | "sales"
  | "support"
  | "automated";

function normalizeEmailQueue(value: unknown): EmailQueueKey {
  const queue = typeof value === "string" ? value : "all";
  if (
    queue === "reply-needed" ||
    queue === "urgent" ||
    queue === "unread" ||
    queue === "attachments" ||
    queue === "candidates" ||
    queue === "finance" ||
    queue === "legal" ||
    queue === "sales" ||
    queue === "support" ||
    queue === "automated"
  ) {
    return queue;
  }
  return "all";
}

/**
 * The v3 fields for a list page (attention-engine-v3.md §3(5)): a block per
 * mail, ranks on a ranked QUEUE page, and Today's fields on Today's request (a
 * ranked QUEUE page carries rankedAt alone).
 */
async function v3ListFields(
  userId: string,
  inbox: string | undefined,
  rows: ReadonlyArray<{ id: string; subject: string | null }>,
  opts: {
    /** Set for a user under the v3 policy only: ranks and Today's fields. */
    rankedAt: Date | undefined;
    /** Set while DUE_HORIZON is on for the user: each block's deadline fields. */
    dueAt: Date | undefined;
    rankFrom: number | null;
    today: boolean;
  },
): Promise<{ blocks: Map<string, V3ItemBlock>; response: V3TodayFields }> {
  const { v3BlocksFor, v3TodayFields } = await import("../judge/v3/read-fields.js");
  const now = opts.rankedAt ?? opts.dueAt ?? new Date();
  const blocks = await v3BlocksFor(userId, rows, opts.rankedAt ? opts.rankFrom : null, now, {
    dueHorizon: opts.dueAt !== undefined,
  });
  if (!opts.rankedAt) return { blocks, response: {} };
  if (opts.today) {
    return { blocks, response: await v3TodayFields(userId, inbox, opts.rankedAt) };
  }
  const response = opts.rankFrom === null ? {} : { rankedAt: opts.rankedAt.toISOString() };
  return { blocks, response };
}

/**
 * GET / for a user with no connected mail source. `source: "demo"` is kept
 * as the wire marker clients already read as "not connected" (actions
 * disabled, connect prompt), but no rows: nobody is shown an inbox that is not
 * theirs. `needsConnection` says why it is empty.
 */
function noMailSourceList(): EmailListResponse {
  return { emails: [], source: "demo", needsConnection: true, total: 0, unread: 0, page: 1 };
}

function demoEmailMatchesQueue(email: (typeof DEMO_EMAILS)[number], queue: EmailQueueKey): boolean {
  if (queue === "unread") return !email.isRead;
  if (queue === "urgent") return email.priority === "URGENT";
  if (queue === "reply-needed") {
    return looksReplyNeeded({
      priority: email.priority,
      category: email.category,
      actionItems: email.actionItems,
      from: email.from,
    });
  }
  if (queue === "finance") return email.category === "billing";
  if (queue === "sales") return email.category === "business";
  if (queue === "automated") return email.category === "automated";
  if (queue === "legal")
    return /계약|서명|법무|규제|contract|legal|signature|compliance/i.test(
      `${email.subject} ${email.summary ?? ""} ${email.snippet ?? ""}`,
    );
  if (queue === "support")
    return /support|help|ticket|문의|지원|고객/i.test(
      `${email.subject} ${email.summary ?? ""} ${email.snippet ?? ""}`,
    );
  if (queue === "attachments" || queue === "candidates") return false;
  return true;
}

function buildQueueWhere(userId: string, queue: EmailQueueKey): Prisma.EmailMessageWhereInput {
  const where: Prisma.EmailMessageWhereInput = { userId };
  if (queue === "unread") where.isRead = false;
  if (queue === "urgent") where.priority = "URGENT";
  if (queue === "reply-needed") where.needsReply = true;
  if (queue === "finance") where.category = "billing";
  if (queue === "sales") where.category = "business";
  if (queue === "automated") where.category = "automated";
  if (queue === "attachments") where.attachments = { some: {} };
  if (queue === "candidates") {
    where.attachments = {
      some: {
        OR: [
          { category: { in: ["resume", "profile", "portfolio", "audition"] } },
          { filename: { contains: "resume", mode: "insensitive" } },
          { filename: { contains: "cv", mode: "insensitive" } },
          { filename: { contains: "profile", mode: "insensitive" } },
          { filename: { contains: "portfolio", mode: "insensitive" } },
          { filename: { contains: "audition", mode: "insensitive" } },
          { filename: { contains: "casting", mode: "insensitive" } },
          { filename: { contains: "showreel", mode: "insensitive" } },
          { filename: { contains: "reel", mode: "insensitive" } },
          { filename: { contains: "headshot", mode: "insensitive" } },
          { filename: { contains: "comp card", mode: "insensitive" } },
          { filename: { contains: "comp-card", mode: "insensitive" } },
          { filename: { contains: "self tape", mode: "insensitive" } },
          { filename: { contains: "self-tape", mode: "insensitive" } },
          { filename: { contains: "actor", mode: "insensitive" } },
          { filename: { contains: "model", mode: "insensitive" } },
          { filename: { contains: "이력서" } },
          { filename: { contains: "프로필" } },
          { filename: { contains: "오디션" } },
          { filename: { contains: "캐스팅" } },
          { filename: { contains: "포트폴리오" } },
          { filename: { contains: "배우" } },
          { filename: { contains: "모델" } },
          { filename: { contains: "지원서" } },
          { filename: { contains: "상반신" } },
          { filename: { contains: "전신" } },
        ],
      },
    };
  }
  if (queue === "legal") {
    where.OR = [
      { subject: { contains: "contract", mode: "insensitive" } },
      { subject: { contains: "legal", mode: "insensitive" } },
      { subject: { contains: "계약" } },
      { subject: { contains: "법무" } },
      { summary: { contains: "contract", mode: "insensitive" } },
      { summary: { contains: "legal", mode: "insensitive" } },
      { summary: { contains: "계약" } },
      { summary: { contains: "법무" } },
    ];
  }
  if (queue === "support") {
    where.OR = [
      { subject: { contains: "support", mode: "insensitive" } },
      { subject: { contains: "help", mode: "insensitive" } },
      { subject: { contains: "ticket", mode: "insensitive" } },
      { subject: { contains: "문의" } },
      { summary: { contains: "support", mode: "insensitive" } },
      { summary: { contains: "문의" } },
    ];
  }
  return where;
}

function serializeQueueEmail(email: EmailMessage) {
  const actionItems = parseJsonArray(email.actionItems);
  return {
    id: email.id,
    from: email.from,
    subject: email.subject,
    date: email.receivedAt.toISOString(),
    isRead: email.isRead,
    priority: email.priority,
    needsReply: looksReplyNeeded({
      needsReply: email.needsReply,
      priority: email.priority,
      category: email.category,
      actionItems,
      from: email.from,
    }),
  };
}

export function replyNeededSourceId(emailId: string): string {
  return `email:${emailId}:reply_needed`;
}

/**
 * OR conditions for a free-text inbox search.
 *
 * Typed as `Prisma.EmailMessageWhereInput[]` ON PURPOSE: the inbox route builds
 * its `where` as `Record<string, any>`, which let an invalid filter ship — a
 * String `contains`/`mode` filter on the JSONB `extractedFields` column, which
 * is not a valid Prisma Json filter and made the whole search query throw a
 * validation error (every `?search=` request 500'd). Keeping this builder typed
 * means the compiler now rejects any such filter at build time. Attachment text
 * is already searchable via filename / summary / contentText.
 */
export function emailSearchOr(search: string): Prisma.EmailMessageWhereInput[] {
  const ci = { contains: escapeLikePattern(search), mode: "insensitive" as const };
  return [
    { subject: ci },
    { from: ci },
    { snippet: ci },
    { body: ci },
    { summary: ci },
    {
      attachments: {
        some: {
          OR: [{ filename: ci }, { summary: ci }, { contentText: ci }],
        },
      },
    },
  ];
}

export function serializeReplyFeedback(row: {
  id: string;
  signal: string;
  evidence: string | null;
  createdAt: Date;
}) {
  const parsedEvidence = parseJsonRecord(row.evidence);
  const evidenceChoice = parsedEvidence?.choice;
  const choice =
    typeof evidenceChoice === "string" &&
    REPLY_NEEDED_CHOICES.has(evidenceChoice as ReplyNeededChoice)
      ? (evidenceChoice as ReplyNeededChoice)
      : REPLY_CHOICE_BY_SIGNAL[row.signal as FeedbackSignal];
  return {
    id: row.id,
    choice,
    signal: row.signal,
    evidence: row.evidence,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Longest account label (A2): it is a chip, not a sentence. */
export const INBOX_LABEL_MAX_CHARS = 24;

/**
 * An account label as stored: trimmed, inner whitespace runs collapsed, at
 * most 24 characters, no control characters. null / "" / spaces clear it
 * (null); undefined = refused.
 */
export function parseInboxLabel(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const label = value.replace(/\s+/g, " ").trim();
  if (label === "") return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting them is the point
  if (/[\u0000-\u001f\u007f]/.test(label)) return undefined;
  if ([...label].length > INBOX_LABEL_MAX_CHARS) return undefined;
  return label;
}

// The one safe-name rule, shared with the attachment payload hash (attachment-digest.ts).
export { safeAttachmentFilename } from "../mail/attachment-digest.js";

const listEmailsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    filter: { type: "string", maxLength: 500 },
    search: { type: "string", maxLength: 500 },
    // MAIL_V3 (A4): a search with operators (mail-local-search.ts, list
    // operators on). Ignored while MAIL_V3 is closed to the caller, as an
    // undeclared param was; `search=` keeps working either way.
    q: { type: "string", maxLength: 500 },
    category: { type: "string", maxLength: 500 },
    page: { type: "string", maxLength: 500 },
    inbox: { type: "string", maxLength: 500 },
    // FOUR_STATES_ENABLED: one of the four states, later, unsorted or all; one row per
    // matter. Ignored while closed to the caller, as an undeclared param was.
    state: { type: "string", maxLength: 32 },
    // Lane filter (MAIL_V2 or UNIFIED_HOME). Validated in the handler, not
    // here, so that with both off any value is ignored exactly as an
    // undeclared param was.
    tier: { type: "string", maxLength: 500 },
    // Opt-in: leave out mail the user handled (Done / a Later still pending).
    // Absent = the list as it always was.
    hideHandled: { type: "string", enum: ["0", "1", "false", "true"] },
    // Opt-in: one row per thread (its newest message in the view). Honoured
    // only together with a lane (`tier`, ALL included); ignored otherwise.
    threads: { type: "string", enum: ["0", "1", "false", "true"] },
    // Opt-in, lane views only: Today's PUSH and QUEUE block windows (today-push-window.ts).
    // Only Today sends it; Mail's lane lists never do.
    // "held" (QUEUE only, users under the v3 policy): Today's "Held back"
    // group, mail the daily interrupt budget held today (v3/held-today.ts).
    window: { type: "string", enum: [TODAY_WINDOW, HELD_WINDOW] },
  },
} as const;

const listThreadsQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    search: { type: "string", maxLength: 500 },
    priority: { type: "string", maxLength: 500 },
    unread: { type: "string", maxLength: 500 },
    category: { type: "string", maxLength: 500 },
    page: { type: "string", maxLength: 500 },
  },
} as const;

const emailNextQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    queue: { type: "string", maxLength: 500 },
  },
} as const;

// No declared params: the legacy ?markRead= (and anything else) is stripped by
// additionalProperties: false, so old clients degrade to a plain read-only GET.
// The read-flag mutation lives on PATCH /:id/read (email-mutations.ts).
const emailDetailQuerySchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    // The client's UI language for template lines (request-language.ts).
    lang: LANG_QUERY_PROPERTY,
    // Set when the caller fetches the detail for something other than showing
    // the mail (mobile Files reads attachments): not a reader open, so no
    // OPENED stamp. Any value counts; older servers strip it unseen.
    purpose: { type: "string", maxLength: 32 },
  },
} as const;

/**
 * What the list never reads: the full bodies. The list maps only headers,
 * snippet (a stored column) and AI fields, and the bodies are most of the
 * table (EmailMessage: 13 MB heap, 119 MB with TOAST on 2026-12-18), so a
 * 50-row page reading them detoasted ~14 kB a row for nothing.
 */
const EMAIL_LIST_OMIT = { body: true, htmlBody: true } as const;
type EmailListRow = Omit<EmailMessage, keyof typeof EMAIL_LIST_OMIT>;

/** Listed mails by id. An open list asks for the same ones again and again. */
const listedMails = new CheckedRows<EmailListRow>({
  name: "mail-list",
  table: Prisma.sql`"EmailMessage"`,
  match: Prisma.sql`t."id" = k."key"`,
  load: (userId, ids) =>
    prisma.emailMessage.findMany({ where: { userId, id: { in: ids } }, omit: EMAIL_LIST_OMIT }),
  keyOf: ({ id }) => id,
  versionOf: updatedAtVersion,
});

export async function emailRoutes(app: FastifyInstance) {
  // Every email route is private user mail. Gate the whole plugin (including
  // the sub-route groups registered below, which share this encapsulation
  // context) so revoked/kicked tokens are rejected — bare getUserId() only
  // verifies the JWT signature and skips the device-kick + password-reset
  // epoch checks that requireAuth enforces. Registered before the routes so it
  // applies to all of them. (Sub-files keep their own per-route requireAuth for
  // standalone test registration; the double-run is idempotent.)
  app.addHook("preHandler", requireAuth);
  // Usable free tier: reading mail, syncing, summarizing (cost-capped), rules,
  // triage and reversible actions are core free value, so admit any
  // non-hard-walled user. The Pro compose surface — reply-draft / gmail-draft
  // in the replies sub-routes — keeps its OWN per-route requireEntitled, so a
  // free token still can't generate or write drafts. No-op pre-launch. Applies
  // to the sub-route groups too (same encapsulation context).
  app.addHook("preHandler", requireAppAccess);

  // Sub-route groups live in sibling files and register against the same
  // FastifyInstance + prefix so client paths stay byte-identical.
  await registerEmailRulesRoutes(app);
  await registerEmailFeedbackRoutes(app);
  await registerEmailCandidatesRoutes(app);
  await registerEmailAttachmentsRoutes(app);
  await registerEmailRepliesRoutes(app);
  registerEmailAnswerRoutes(app);
  await registerEmailMutationsRoutes(app);
  // Undo send (MAIL_V3): cancel / status of a held send and the delay setting.
  registerEmailOutboxRoutes(app);
  registerEmailMailboxRoutes(app);
  registerEmailSenderLabelRoutes(app);
  registerEmailWaitingRoutes(app);
  registerEmailLaterRoutes(app);
  registerEmailStateRoutes(app);
  await registerEmailBulkRoutes(app);
  registerEmailLaneRoutes(app, { demoRows: () => DEMO_EMAILS });
  // A child plugin (not a register* call) so its dark-route gate wraps only
  // these routes; it inherits the auth + app-access hooks above.
  await app.register(emailSubscriptionsRoutes({ gate: bulkUnsubscribeEnabled }));
  // Recipient autocomplete (COMPOSE_V2): its own child plugin for the same reason.
  await app.register(emailRecipientsRoutes({ gate: composeV2Enabled }));
  await app.register(emailForwardRoutes({ gate: composeV2Enabled }));
  // New-mail AI draft (COMPOSE_V2, stage 2b-4): drafts only, never sends.
  await app.register(emailComposeDraftRoutes({ gate: composeV2Enabled }));

  // ─── Sync & List Emails ───────────────────────────────────────────────
  // GET /api/email?filter=unread|urgent|reply-needed|attachments|candidates&search=keyword&category=billing&page=1
  app.get(
    "/",
    {
      schema: { querystring: listEmailsQuerySchema },
      // Per-user ceiling on the thread-grouped lane page (a full-view scan);
      // every other list request is unchanged.
      preHandler: laneThreadsUserLimit(app),
    },
    async (request, reply): Promise<EmailListResponse> => {
      const {
        filter,
        search,
        q,
        category,
        page,
        inbox,
        tier,
        hideHandled,
        threads,
        window,
        state,
      } = request.query as {
        state?: string;
        filter?: string;
        search?: string;
        // MAIL_V3: a search with operators (from: to: subject: is: has:attachment
        // account: lane: after: before: newer_than: older_than: "phrases").
        q?: string;
        category?: string;
        page?: string;
        // Multi-account: "all"/absent = every inbox, "primary" = the user's own
        // Google inbox, or a specific LinkedInboxAccount id. Always userId-scoped
        // below, so a foreign/garbage id yields zero rows — never a cross-user leak.
        inbox?: string;
        // One of the five live lanes, or ALL. Honoured only while a lane
        // reader is on: MAIL_V2 (Mail v2) or UNIFIED_HOME (Today).
        tier?: string;
        // OPT-IN ("1" / "true"): leave out mail whose attention item is DISMISSED
        // (Done) or SNOOZED with a wake-up time still ahead (Later), so a Done on
        // one device is gone on the others. Absent / "0" / "false" = the list
        // exactly as before; the web and Mac clients never send it.
        hideHandled?: string;
        // OPT-IN ("1" / "true"), lane views only: one row per thread — the
        // thread's newest message in the view, with `threadCount` — and `total`
        // counts threads. Without a lane it is ignored (the list as before).
        threads?: string;
        // OPT-IN ("today"), lane views only: mail received inside Today's
        // window (QUEUE's is longer and leaves out aged-out mail). Narrows rows and `total` alike, so Today's header
        // count and block agree. "held": Today's "Held back" group (QUEUE,
        // v3 policy only). Absent = every lane view as before.
        window?: string;
      };
      const uid = getUserId(request);
      // EMAIL_LIST_TIMING (cohort only): per-phase Server-Timing and one log line,
      // to measure where this list spends its time. Off: no header, no log.
      const timing = phaseTimer("email-list-timing", emailListTimingOpenTo(uid));
      const hideHandledRows = hideHandled === "1" || hideHandled === "true";
      const pageNum = parsePageNum(page);
      const lane = laneReadsEnabled() && tier !== undefined ? parseLaneFilter(tier) : undefined;
      if (lane === null) {
        return reply
          .code(400)
          .send({ error: `tier must be one of ${LANE_FILTERS.join(", ")}.` } as never);
      }
      // The window narrows a lane page and nothing else: refused without one,
      // never silently dropped onto the plain list.
      if (window !== undefined && !lane) {
        return reply
          .code(400)
          .send({ error: "window can only narrow a lane (tier) view." } as never);
      }
      const laneOnly = lane && lane !== "ALL" ? lane : null;
      const statesOpen = fourStatesOpenTo(uid);
      const stateView = statesOpen && state !== undefined ? parseStateView(state) : undefined;
      if (stateView === null) return reply.code(400).send({ error: "unknown state" } as never);
      if (stateView && (lane || window !== undefined || hideHandled || q?.trim())) {
        return reply.code(400).send({
          error: "state cannot be combined with tier, window, hideHandled or q.",
        } as never);
      }
      if (stateView && !isLanePageFilter(filter)) {
        return reply
          .code(400)
          .send({ error: `filter=${filter} cannot be combined with a state.` } as never);
      }
      const todayQueue = window === TODAY_WINDOW && laneOnly === "QUEUE";
      const windowCutoff = todayQueue ? todayQueueCutoff : todayPushCutoff;
      const windowNow = new Date();
      const receivedSince = window === TODAY_WINDOW ? windowCutoff(windowNow) : undefined;
      // Fail-soft inside, so an early return below leaves nothing unhandled.
      const endedMail = receivedSince ? endedMailIds(uid, receivedSince, windowNow) : undefined;
      // Attention engine v3, for a user under the policy only: the QUEUE lane in
      // ranked order, a v3 block per mail, and Today's fields. Everyone else gets
      // today's order and shape.
      const rankedAt = isJudgeV3PolicyEnabled(uid) ? new Date() : undefined;
      // DUE_HORIZON (deadline plan stage SB): the QUEUE lane by deadline and a
      // v3 block with each mail's deadline on lane pages. Lanes are not touched.
      const dueSortedAt = isDueHorizonOpenTo(uid) ? (rankedAt ?? new Date()) : undefined;
      // Today's "Held back" group: a hold is only written as QUEUE and only
      // under the policy, so anything else is refused rather than answered
      // with the whole lane.
      if (window === HELD_WINDOW && (laneOnly !== "QUEUE" || !rankedAt)) {
        return reply
          .code(400)
          .send({ error: "window=held needs tier=QUEUE and the attention policy." } as never);
      }
      const heldSince =
        window === HELD_WINDOW && rankedAt
          ? heldTodayCutoff(rankedAt, (await budgetDayFor(uid, rankedAt)).zone)
          : undefined;
      const groupByThread = Boolean(lane) && (threads === "1" || threads === "true");
      // MAIL_V3 search (A4): its own page over every lane, so the lane-page
      // params are refused next to it rather than silently dropped — the
      // operators (lane:, is:unread, has:attachment, account:) say the same.
      const searchQuery = q !== undefined && q.trim() !== "" && mailV3OpenTo(uid) ? q : undefined;
      if (
        searchQuery !== undefined &&
        (tier !== undefined ||
          window !== undefined ||
          hideHandledRows ||
          (threads !== undefined && threads !== "0" && threads !== "false") ||
          search ||
          filter ||
          category)
      ) {
        return reply.code(400).send({
          error:
            "q cannot be combined with tier, window, threads, hideHandled, search, filter or category; use lane:, is:unread or has:attachment inside q.",
        } as never);
      }
      // Grouping pages through the SQL lane view (ALL included), so it takes the
      // filters that view can apply — candidates is refused, not silently dropped.
      if (groupByThread && !isLanePageFilter(filter)) {
        return reply
          .code(400)
          .send({ error: `filter=${filter} cannot be combined with threads.` } as never);
      }
      if (laneOnly && !isLanePageFilter(filter)) {
        return reply
          .code(400)
          .send({ error: `filter=${filter} cannot be combined with a lane.` } as never);
      }
      // hideHandled pages through the same SQL view as a lane page (the handled
      // state lives on AttentionItem, which has no Prisma relation to the mail),
      // so it takes the filters that view can apply — candidates is refused, not
      // silently dropped.
      if (hideHandledRows && !isLanePageFilter(filter)) {
        return reply
          .code(400)
          .send({ error: `filter=${filter} cannot be combined with hideHandled.` } as never);
      }
      // Heavy-email users (~200/day) clicking "Load more" 10 times to see one
      // morning's intake was the #1 dogfood friction. 50 keeps the first
      // payload under ~25 KB once joined with attachment summaries and trust
      // scores; the cap stays as a Gmail throttle guardrail.
      const pageSize = 50;

      // Any connected source (Google, a linked inbox, an IMAP account such as
      // iCloud or Naver) gets the real DB-backed list — this path never calls
      // Gmail. No source at all is an honest empty inbox flagged
      // needsConnection, never demo mail dressed up as the user's.
      if (!(await hasAnyMailSource(uid))) return noMailSourceList();
      timing.mark("source");

      // Build query (reads from DB only — sync via POST /api/email/sync)
      // biome-ignore lint/suspicious/noExplicitAny: dynamic Prisma where clause
      const where: Record<string, any> = { userId: uid };
      if (filter === "unread") where.isRead = false;
      if (filter === "urgent") where.priority = "URGENT";
      if (filter === "reply-needed") {
        where.needsReply = true;
      }
      if (filter === "attachments") {
        where.attachments = { some: {} };
      }
      if (filter === "candidates") {
        where.attachments = {
          some: {
            OR: [
              { category: { in: ["resume", "profile", "portfolio", "audition"] } },
              { filename: { contains: "resume", mode: "insensitive" } },
              { filename: { contains: "cv", mode: "insensitive" } },
              { filename: { contains: "profile", mode: "insensitive" } },
              { filename: { contains: "portfolio", mode: "insensitive" } },
              { filename: { contains: "audition", mode: "insensitive" } },
              { filename: { contains: "casting", mode: "insensitive" } },
              { filename: { contains: "showreel", mode: "insensitive" } },
              { filename: { contains: "reel", mode: "insensitive" } },
              { filename: { contains: "headshot", mode: "insensitive" } },
              { filename: { contains: "comp card", mode: "insensitive" } },
              { filename: { contains: "comp-card", mode: "insensitive" } },
              { filename: { contains: "self tape", mode: "insensitive" } },
              { filename: { contains: "self-tape", mode: "insensitive" } },
              { filename: { contains: "actor", mode: "insensitive" } },
              { filename: { contains: "model", mode: "insensitive" } },
              { filename: { contains: "이력서" } },
              { filename: { contains: "프로필" } },
              { filename: { contains: "오디션" } },
              { filename: { contains: "캐스팅" } },
              { filename: { contains: "포트폴리오" } },
              { filename: { contains: "배우" } },
              { filename: { contains: "모델" } },
              { filename: { contains: "지원서" } },
              { filename: { contains: "상반신" } },
              { filename: { contains: "전신" } },
            ],
          },
        };
      }
      if (category) where.category = category;
      if (search) {
        where.OR = emailSearchOr(search);
      }
      // Per-inbox scoping. `where.userId` is always set, so even a foreign or
      // malformed id can only ever match the caller's own rows (zero) — the userId
      // scope is the IDOR guard, no separate ownership check needed.
      if (inbox === "primary") {
        where.linkedInboxAccountId = null;
      } else if (inbox && inbox !== "all") {
        where.linkedInboxAccountId = inbox;
      }
      const readPage = () =>
        prisma.emailMessage.findMany({
          where,
          select: { id: true, updatedAt: true },
          // Mail v2's All view (MAIL_V2 on and `tier=ALL`) breaks a timestamp
          // tie by id, as the lane pages and the reader's previous / next do,
          // so the list and the reader agree on the order. Without the lane
          // parameter the ordering is what it always was.
          orderBy:
            lane === "ALL" ? [{ receivedAt: "desc" }, { id: "desc" }] : { receivedAt: "desc" },
          skip: (pageNum - 1) * pageSize,
          take: pageSize,
        });
      // An open list asks for the same page every minute. Only the plain views: what
      // the others filter by is not compared.
      const plainView = (!filter || filter === "unread") && !category && !search;
      const readRefs = () =>
        plainView
          ? keptMailRefs(
              uid,
              {
                unread: filter === "unread",
                inbox: !inbox || inbox === "all" ? undefined : inbox,
                byId: lane === "ALL",
                skip: (pageNum - 1) * pageSize,
                take: pageSize,
              },
              readPage,
            )
          : readPage();
      const listPage = async (): Promise<[EmailListRow[], number]> => {
        const [refs, count] = await Promise.all([readRefs(), prisma.emailMessage.count({ where })]);
        const byId = await listedMails.readAt(
          uid,
          refs.map((ref) => ({ key: ref.id, version: updatedAtVersion(ref) })),
        );
        return [refs.flatMap(({ id }) => byId.get(id) ?? []), count];
      };
      // Lane page (MAIL_V2): paged by a join on the lane, so `total` is the
      // lane's own count; the rows are then read by id and put back in the
      // join's order. A failure throws — never the unfiltered list.
      const lanePage = async (laneView: LiveTier | "ALL"): Promise<[EmailListRow[], number]> => {
        const page = await pageEmailIdsInLane({
          userId: uid,
          lane: laneView,
          scope: await resolveInboxScope(uid, inbox),
          filter,
          category,
          search,
          hideHandled: hideHandledRows,
          receivedSince,
          hideAgedOut: todayQueue,
          leaveOut: await endedMail,
          heldSince,
          rankedAt,
          dueSortedAt,
          skip: (pageNum - 1) * pageSize,
          take: pageSize,
        });
        if (page.ids.length === 0) return [[], page.total];
        const byId = await listedMails.read(uid, page.ids);
        return [page.ids.flatMap((id) => byId.get(id) ?? []), page.total];
      };
      // Thread-grouped lane page (`threads=1` with a lane): one row per thread,
      // its newest message in the view; `total` counts threads. A failure throws.
      const threadCounts = new Map<string, number>();
      const threadPage = async (laneView: LiveTier | "ALL"): Promise<[EmailListRow[], number]> => {
        const page = await pageThreadsInLane({
          userId: uid,
          lane: laneView,
          scope: await resolveInboxScope(uid, inbox),
          filter,
          category,
          search,
          hideHandled: hideHandledRows,
          receivedSince,
          hideAgedOut: todayQueue,
          leaveOut: await endedMail,
          heldSince,
          rankedAt,
          dueSortedAt,
          skip: (pageNum - 1) * pageSize,
          take: pageSize,
        });
        if (page.rows.length === 0) return [[], page.total];
        for (const row of page.rows) threadCounts.set(row.id, row.threadCount);
        const byId = await listedMails.read(
          uid,
          page.rows.map((row) => row.id),
        );
        return [page.rows.flatMap((row) => byId.get(row.id) ?? []), page.total];
      };
      // MAIL_V3 search page: ids from the operator query, then the rows by id
      // in its order. Operators it did not understand ride back as `searchIgnored`.
      let searchIgnored: string[] | undefined;
      const searchPage = async (query: string): Promise<[EmailListRow[], number]> => {
        const parsed = parseMailQuery(query, new Date(), {
          listOperators: true,
          states: statesOpen,
        });
        searchIgnored = parsed.ignored;
        const page = await pageMailSearchIds({
          userId: uid,
          parsed,
          accounts:
            parsed.accounts.length > 0 ? await resolveAccountOperators(uid, parsed.accounts) : null,
          inbox: await resolveInboxScope(uid, inbox),
          skip: (pageNum - 1) * pageSize,
          take: pageSize,
        });
        if (page.ids.length === 0) return [[], page.total];
        const byId = await listedMails.read(uid, page.ids);
        return [page.ids.flatMap((id) => byId.get(id) ?? []), page.total];
      };
      // The four states: one row per matter, its newest mail in the view.
      const statePage = async (view: MailStateView): Promise<[EmailListRow[], number]> => {
        const page = await pageMatters({
          userId: uid,
          view,
          scope: await resolveInboxScope(uid, inbox),
          filter,
          category,
          search,
          skip: (pageNum - 1) * pageSize,
          take: pageSize,
        });
        if (page.ids.length === 0) return [[], page.total];
        const byId = await listedMails.read(uid, page.ids);
        return [page.ids.flatMap((id) => byId.get(id) ?? []), page.total];
      };
      let pageResult: [[EmailListRow[], number], number];
      try {
        pageResult = await Promise.all([
          stateView
            ? statePage(stateView)
            : searchQuery !== undefined
              ? searchPage(searchQuery)
              : groupByThread && lane
                ? threadPage(lane)
                : laneOnly
                  ? lanePage(laneOnly)
                  : hideHandledRows
                    ? lanePage("ALL")
                    : listPage(),
          prisma.emailMessage.count({ where: { userId: uid, isRead: false } }),
        ]);
      } catch (err) {
        // The grouped page runs under a statement timeout: a slow scan is a
        // retryable 503, not a 500.
        if (replyIfQueryTimedOut(err, reply)) return reply as never;
        throw err;
      }
      const [[emails, total], unreadCount] = pageResult;
      const sent =
        stateView && stateView !== "all" && pageNum === 1 && !filter && !category && !search
          ? await sentOnly(
              uid,
              stateView,
              await resolveInboxScope(uid, inbox),
              await readerLanguageFor(request, reply, uid),
            )
          : [];
      timing.mark("page");

      // Map to API format
      const emailIds = emails.map((email) => email.id);
      // The read-only enrichments of the page run together: each is one batched
      // query (or none for an empty page) and none writes, so their order never
      // mattered — run one after another they cost a cross-region round trip
      // each. Lane chips and their reasons ride each row (next to the sender); a
      // failed lane lookup is no chip and no reason, never a 500. Trust Scores
      // are bulk-fetched for every unique sender, so a row's dot is no N+1.
      const senderAddresses = Array.from(
        new Set(emails.map((e) => senderEmail(e.from)).filter(Boolean)),
      );
      const [laneInfo, attachmentSummaries, candidateProfiles, candidateIntakes, trustMap] =
        await Promise.all([
          listLaneInfoByEmail(uid, emailIds),
          summarizeEmailAttachmentsByEmail(emailIds, uid),
          listCandidateProfilesByEmail(emailIds, uid),
          listCandidateIntakesByEmail(emailIds, uid),
          getTrustScoresBulk(uid, senderAddresses),
        ]);
      timing.mark("enrich");
      // One language read per request, and only when some row has a reason.
      const reasonLanguage = Array.from(laneInfo.values()).some((info) => info.reason)
        ? await readerLanguageFor(request, reply, uid)
        : null;
      timing.mark("language");
      // Backfill candidate intake for résumé/candidate emails that have a
      // profile but no intake row yet. It WRITES, so it stays out of the
      // read-only group above and runs after it. Its own syncs run concurrently
      // (each writes its own emailId key, so they do not race; Prisma's pool
      // provides backpressure on the fan-out).
      await Promise.all(
        emailIds
          .filter((emailId) => candidateProfiles[emailId] && !candidateIntakes[emailId])
          .map(async (emailId) => {
            const intake = await syncCandidateIntakeForEmail({ userId: uid, emailId });
            if (intake) candidateIntakes[emailId] = intake;
          }),
      );
      timing.mark("cand-backfill");
      // Mail clean-up PR5 follow-up: the row menu offers Unsubscribe… on list mail.
      // Only while those actions are open to the user; off, the rows are unchanged.
      const unsubscribeOpen = unsubscribeActionsOpenTo(uid);
      const states = statesOpen
        ? await stateInfoFor(uid, emails, await readerLanguageFor(request, reply, uid))
        : null;
      const mapped = emails.map((e) => {
        const actionItems = parseJsonArray(e.actionItems);
        const candidateProfile = candidateProfiles[e.id] ?? null;
        const candidateIntake = candidateIntakes[e.id] ?? null;
        const addr = senderEmail(e.from);
        return {
          id: e.id,
          gmailId: e.gmailId,
          threadId: e.threadId,
          // null = the primary Google inbox; a string = the LinkedInboxAccount the
          // message belongs to. The client maps this to an inbox label/badge.
          linkedInboxAccountId: e.linkedInboxAccountId,
          from: e.from,
          senderEmail: addr || null,
          trust: trustToWire(addr ? trustMap.get(addr) : null),
          tier: laneInfo.get(e.id)?.tier ?? null,
          tierReason: resolveTierReason(laneInfo.get(e.id)?.reason, reasonLanguage),
          ...(states ? { mailState: states.get(e.id) } : {}),
          ...(groupByThread ? { threadCount: threadCounts.get(e.id) ?? 1 } : {}),
          to: e.to,
          subject: e.subject,
          snippet: e.snippet,
          date: e.receivedAt.toISOString(),
          labels: e.labels,
          isRead: e.isRead,
          isStarred: e.isStarred,
          priority: e.priority,
          category: e.category,
          summary: e.summary,
          keyPoints: parseJsonArray(e.keyPoints),
          actionItems,
          sentiment: e.sentiment,
          needsReply: looksReplyNeeded({
            needsReply: e.needsReply,
            priority: e.priority,
            category: e.category,
            actionItems,
            from: e.from,
          }),
          attachmentCount: attachmentSummaries[e.id]?.attachmentCount ?? 0,
          attachmentCandidateCount: attachmentSummaries[e.id]?.candidateAttachmentCount ?? 0,
          attachmentPendingCount: attachmentSummaries[e.id]?.pendingAttachmentCount ?? 0,
          attachmentFallbackCount: attachmentSummaries[e.id]?.fallbackAttachmentCount ?? 0,
          attachmentUnsupportedCount: attachmentSummaries[e.id]?.unsupportedAttachmentCount ?? 0,
          attachmentCategories: attachmentSummaries[e.id]?.categories ?? [],
          candidateProfilePreview: candidateProfile
            ? {
                name: candidateProfile.name,
                role: candidateProfile.role,
                contact: candidateProfile.contact,
                summary: candidateProfile.summary,
                missingFields: candidateProfile.missingFields,
                confidence: candidateProfile.confidence,
                evidenceCount: candidateProfile.evidenceFiles.length,
                intakeStatus: candidateIntake?.status ?? null,
              }
            : null,
          candidateIntake,
          ...(unsubscribeOpen
            ? { unsubscribable: Boolean(e.listUnsubscribeUrl || e.listUnsubscribeMailto) }
            : {}),
        };
      });

      // v3 blocks ride lane pages only (the contract); the plain list is unchanged.
      if ((!rankedAt && !dueSortedAt) || !lane) {
        timing.mark("map");
        timing.finish(reply);
        return {
          emails: mapped,
          source: "gmail",
          total,
          unread: unreadCount,
          page: pageNum,
          ...(searchIgnored ? { searchIgnored } : {}),
          ...(sent.length > 0 ? { sent } : {}),
        };
      }
      timing.mark("map");
      const v3 = await v3ListFields(uid, inbox, mapped, {
        rankedAt,
        dueAt: dueSortedAt,
        rankFrom: laneOnly === "QUEUE" ? (pageNum - 1) * pageSize + 1 : null,
        // Today's own fields ride the PUSH read; the QUEUE block has no use for them.
        today: window === TODAY_WINDOW && !todayQueue,
      });
      timing.mark("v3");
      timing.finish(reply);
      return {
        emails: mapped.map((row) => ({ ...row, v3: v3.blocks.get(row.id) })),
        source: "gmail",
        total,
        unread: unreadCount,
        page: pageNum,
        ...v3.response,
      };
    },
  );

  // ─── Thread View ──────────────────────────────────────────────────────
  // GET /api/email/threads?search=keyword&priority=URGENT&unread=true&page=1
  app.get(
    "/threads",
    { schema: { querystring: listThreadsQuerySchema } },
    async (request): Promise<EmailThreadListResponse> => {
      const { search, priority, unread, category, page } = request.query as {
        search?: string;
        priority?: string;
        unread?: string;
        category?: string;
        page?: string;
      };
      const uid = getUserId(request);

      if (!(await hasAnyMailSource(uid))) {
        return { threads: [], total: 0, source: "demo", needsConnection: true, page: 1 };
      }

      const pageNum = parsePageNum(page);
      // Match the /api/email pageSize bump (heavy-user friction). Threads
      // are heavier per row but a single page still fits in the same envelope.
      const pageSize = 50;
      const result = await getEmailThreads(uid, {
        search,
        priority,
        unreadOnly: unread === "true",
        category,
        skip: (pageNum - 1) * pageSize,
        take: pageSize,
      });

      return { ...result, source: "gmail", page: pageNum };
    },
  );

  // ─── Thread Detail ────────────────────────────────────────────────────
  // GET /api/email/thread/:threadId
  app.get("/thread/:threadId", async (request) => {
    const { threadId } = request.params as { threadId: string };
    const uid = getUserId(request);

    const messages = await prisma.emailMessage.findMany({
      where: { userId: uid, threadId },
      orderBy: { receivedAt: "asc" },
    });

    if (messages.length === 0) {
      return { error: "Thread not found" };
    }
    const attachments = await listEmailAttachments(
      messages.map((message) => message.id),
      uid,
    );
    const attachmentsByEmail = new Map<string, typeof attachments>();
    for (const attachment of attachments) {
      const list = attachmentsByEmail.get(attachment.emailId) ?? [];
      list.push(attachment);
      attachmentsByEmail.set(attachment.emailId, list);
    }

    return {
      threadId,
      subject: messages[0].subject,
      messageCount: messages.length,
      messages: messages.map((m) => ({
        id: m.id,
        gmailId: m.gmailId,
        from: m.from,
        to: m.to,
        cc: m.cc,
        subject: m.subject,
        body: m.body,
        snippet: m.snippet,
        date: m.receivedAt.toISOString(),
        isRead: m.isRead,
        priority: m.priority,
        summary: m.summary,
        keyPoints: parseJsonArray(m.keyPoints),
        actionItems: parseJsonArray(m.actionItems),
        attachments: attachmentsByEmail.get(m.id) ?? [],
      })),
    };
  });

  // ─── Triage Continuation ──────────────────────────────────────────────
  // GET /api/email/:id/next?queue=unread
  app.get(
    "/:id/next",
    { preHandler: requireAuth, schema: { querystring: emailNextQuerySchema } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const { queue } = request.query as { queue?: string };
      const queueKey = normalizeEmailQueue(queue);
      const uid = getUserId(request);

      if (id.startsWith("demo-")) {
        const currentIndex = DEMO_EMAILS.findIndex((email) => email.id === id);
        if (currentIndex === -1) return reply.code(404).send({ error: "Email not found" });
        const next = DEMO_EMAILS.slice(currentIndex + 1).find((email) =>
          demoEmailMatchesQueue(email, queueKey),
        );
        return {
          queue: queueKey,
          next: next
            ? {
                id: next.id,
                from: next.from,
                subject: next.subject,
                date: next.receivedAt,
                isRead: next.isRead,
                priority: next.priority,
                needsReply: looksReplyNeeded({
                  priority: next.priority,
                  category: next.category,
                  actionItems: next.actionItems,
                  from: next.from,
                }),
              }
            : null,
        };
      }

      const current = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      });
      if (!current) return reply.code(404).send({ error: "Email not found" });

      const next = await prisma.emailMessage.findFirst({
        where: {
          AND: [
            buildQueueWhere(uid, queueKey),
            {
              OR: [
                { receivedAt: { lt: current.receivedAt } },
                { receivedAt: current.receivedAt, id: { lt: current.id } },
              ],
            },
          ],
        },
        orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      });

      return { queue: queueKey, next: next ? serializeQueueEmail(next) : null };
    },
  );

  // ─── Inline (cid:) image bytes ─────────────────────────────────────────
  // GET /api/email/:id/inline/:cid — serves an inline MIME image referenced
  // by src="cid:…" in rendered mail. The desktop webview's cid scheme
  // handler fetches through here with the normal bearer auth. Misses are a
  // plain 404 (the client renders a transparent placeholder) — rows synced
  // before contentId capture landed simply have no match.
  app.get(
    "/:id/inline/:cid",
    {
      schema: { querystring: { type: "object", additionalProperties: false, properties: {} } },
      config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id, cid } = request.params as { id: string; cid: string };
      const uid = getUserId(request);
      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });

      const attachment = await prisma.emailAttachment.findFirst({
        where: { userId: uid, emailId: dbEmail.id, contentId: cid },
      });
      // Only ever serve image/* — mimeType is the sender's declaration, and
      // reflecting an arbitrary type (e.g. text/html) under our origin is an
      // XSS foothold the moment any consumer loads this URL outside the
      // JS-disabled desktop webview.
      if (!attachment || !attachment.mimeType?.startsWith("image/")) {
        return reply.code(404).send({ error: "Inline image not found" });
      }

      try {
        // From the message's own mailbox: Gmail, IMAP (BODY[section]) or Outlook.
        const fetched = await fetchStoredAttachmentBytes(uid, {
          gmailAttachmentId: attachment.gmailAttachmentId,
          partKey: attachment.partKey,
          email: {
            gmailId: dbEmail.gmailId,
            linkedInboxAccountId: dbEmail.linkedInboxAccountId,
            messageIdHeader: dbEmail.messageIdHeader,
          },
        });
        if (!fetched.ok) {
          const error =
            fetched.status === 409 ? "Mail source not connected" : "Inline image not found";
          return reply.code(404).send({ error });
        }
        return reply
          .type(attachment.mimeType || "application/octet-stream")
          .header("cache-control", "private, max-age=3600")
          .send(fetched.bytes);
      } catch (err) {
        logDbFailure("[EMAIL] inline image fetch failed", err, { ids: { emailId: dbEmail.id } });
        return reply.code(404).send({ error: "Inline image not found" });
      }
    },
  );

  // ─── Meeting ↔ calendar cross-reference ──────────────────────────────
  // GET /api/email/:id/meeting-context — for meeting-category mail: the
  // proposed slot parsed from the email (anchored at receivedAt), a live
  // conflict verdict, and nearby local events. Reading-pane data; the same
  // (cached) context also grounds the reply drafts. Rate-limited because a
  // cold call costs one LLM parse.
  app.get(
    "/:id/meeting-context",
    {
      schema: { querystring: { type: "object", additionalProperties: false, properties: {} } },
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });

      const context = await getMeetingContext(uid, {
        id: dbEmail.id,
        category: dbEmail.category,
        summary: dbEmail.summary,
        keyPoints: parseJsonArray(dbEmail.keyPoints),
        body: dbEmail.body,
        receivedAt: dbEmail.receivedAt,
        from: dbEmail.from,
      });
      if (context) return context;
      // Non-meeting mail answers with an empty context rather than an error —
      // the client treats "nothing to show" uniformly. Resolve the real zone
      // so the response always satisfies the MeetingContext contract
      // (timeZone: string, never null).
      const { getUserTimeZone } = await import("../user-timezone.js");
      return {
        proposed: null,
        conflict: null,
        nearby: [],
        timeZone: await getUserTimeZone(uid),
      };
    },
  );

  // ─── Single Email Detail ──────────────────────────────────────────────
  // GET /api/email/:id
  app.get("/:id", { schema: { querystring: emailDetailQuerySchema } }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);

    // Check DB first
    const dbEmail = await prisma.emailMessage.findFirst({
      where: { userId: uid, OR: [{ id }, { gmailId: id }] },
    });

    if (dbEmail) {
      // An Outlook mail that reads like list mail has its List-Unsubscribe headers
      // read on its first open, with a short wait (LIST_UNSUBSCRIBE_ALL_PROVIDERS;
      // the row itself for every other mail).
      const listTargets = looksLikeListMail(dbEmail.body ?? dbEmail.snippet)
        ? await withLazyListUnsubscribe(uid, dbEmail, READER_HEADERS_TIMEOUT_MS)
        : dbEmail;
      // Reading a mail never changes the mail's own read state. Mark-as-read
      // is explicit — many users rely on unread as a work queue — so it lives
      // on PATCH /:id/read, never on this GET (link prefetchers fetch GETs).
      // An open writes two things below, both reachable only with the user's
      // Bearer token: the OPENED ledger stamp (internal bookkeeping) and the
      // read flag of the user's bell rows about this mail — the alert has been
      // answered once the mail is on screen. A caller that fetches for another
      // reason must pass ?purpose= so it isn't counted as an open.
      const actionItems = parseJsonArray(dbEmail.actionItems);
      // A mail whose stored HTML the retention sweep cleared gets it back from
      // the provider for this one read (mail/html-body-prune.ts). null for
      // everything else — including a failed fetch, which then degrades to the
      // plain-text body exactly as genuinely-plain mail always has.
      const htmlBody = dbEmail.htmlBody ?? (await rehydrateHtmlBody(uid, dbEmail));
      const websiteForm = await websiteFormFor(uid, dbEmail);
      const attachments = await listEmailAttachments([dbEmail.id], uid);
      const candidateProfile = buildAttachmentCandidateProfile(attachments);
      const candidateIntake = candidateProfile
        ? await syncCandidateIntakeForEmail({ userId: uid, emailId: dbEmail.id })
        : null;
      const secondLook = await secondLookFor(
        uid,
        { ...dbEmail, ...listTargets, id: dbEmail.id },
        attachments.length > 0,
      );
      const addr = senderEmail(dbEmail.from);
      const trust = addr ? await getTrustScore(uid, addr) : null;
      // Learned engagement for the reading-pane "you engage with this sender"
      // chip. Cache-only (fails soft to null, never rebuilds on a request).
      const engagementNode = addr ? await getCachedInteractionNode(uid, addr) : null;
      const readerLanguage = await readerLanguageFor(request, reply, uid);
      const { purpose } = request.query as { purpose?: string };
      const detail = {
        id: dbEmail.id,
        gmailId: dbEmail.gmailId,
        threadId: dbEmail.threadId,
        // The account the mail lives in (null = primary). Additive: the reader
        // hands it to the undo of a trash or archive, which runs after this row
        // is gone (docs/design/mail-cleanup-actions.md, PR1).
        linkedInboxAccountId: dbEmail.linkedInboxAccountId,
        from: dbEmail.from,
        senderEmail: addr || null,
        trust: trustToWire(trust),
        // Display signal only (not the classifier gate CONTACT_ENGAGEMENT_IN_JUDGE):
        // how often the user has replied to/written this sender. null unless there's
        // real outbound engagement, so strangers surface nothing.
        engagement:
          engagementNode && engagementNode.outboundCount
            ? {
                outboundCount: engagementNode.outboundCount,
                learnedImportance: engagementNode.learnedImportance ?? 0,
              }
            : null,
        to: dbEmail.to,
        cc: dbEmail.cc,
        subject: dbEmail.subject,
        snippet: dbEmail.snippet,
        // Legacy HTML-only rows persisted body=null, and older rows may hold
        // raw HTML in body (HTML-in-plain-part senders). serveBody projects /
        // coerces so the reader shows real content (incl. verification links)
        // instead of tag soup or the snippet stub. A pathological row must
        // degrade to the snippet, not 500 the whole detail view.
        body: serveBody(dbEmail.body, htmlBody, dbEmail.id, uid),
        // Sanitized HTML for clients that render mail as the sender designed
        // it (JS-disabled webview). null for genuinely-plain mail — the plain
        // body above stays authoritative there. Failure degrades to null.
        renderHtml: (() => {
          try {
            return renderableEmailHtmlFor(dbEmail.body, htmlBody);
          } catch (err) {
            logDbFailure("[EMAIL] renderHtml sanitize failed", err, {
              level: "error",
              ids: { emailId: dbEmail.id },
            });
            return null;
          }
        })(),
        date: dbEmail.receivedAt.toISOString(),
        // The web shows Forward only on true (COMPOSE_V2, and an inbox it is proven for).
        canForward:
          webForwardOpenTo(uid) && (await canForwardFrom(uid, dbEmail.linkedInboxAccountId)),
        // The web offers files on a reply only on true: the same inboxes as Forward,
        // which brings files too.
        canAttachToReply:
          replyFilesOpenTo(uid) && (await canForwardFrom(uid, dbEmail.linkedInboxAccountId)),
        // The web shows Reply all only when this is there (REPLY_ALL_ENABLED).
        replyAll: replyAllOpenTo(uid)
          ? await replyAllForEmail(uid, { ...dbEmail, ...listTargets })
          : null,
        // false = this mailbox cannot send from Klorn: the web shows no box to write a reply in.
        canReply: await canSendFrom(uid, dbEmail.linkedInboxAccountId),
        // A website form's mail: where its visitor can be answered. Absent for any other.
        ...(websiteForm ? { websiteForm } : {}),
        // What the mail says that does not hold when checked. Absent when nothing.
        ...(secondLook.length > 0 ? { secondLook } : {}),
        labels: dbEmail.labels,
        isRead: dbEmail.isRead,
        isStarred: dbEmail.isStarred,
        // Most-automatic method available; null = no List-Unsubscribe header
        // (or the row predates the columns and hasn't re-synced) — the
        // client renders no unsubscribe affordance.
        unsubscribe: listTargets.listUnsubscribeOneClick
          ? ("one-click" as const)
          : listTargets.listUnsubscribeMailto
            ? ("mailto" as const)
            : listTargets.listUnsubscribeUrl
              ? ("link" as const)
              : null,
        priority: dbEmail.priority,
        category: dbEmail.category,
        summary: dbEmail.summary,
        keyPoints: parseJsonArray(dbEmail.keyPoints),
        actionItems,
        sentiment: dbEmail.sentiment,
        // The stored value is a classifier code; the Text field is its reader
        // line in the client's UI language (null when the code has none).
        // summary / keyPoints / actionItems above are LLM-written in the
        // language active when they were generated and are never re-rendered.
        needsReplyReason: dbEmail.needsReplyReason,
        needsReplyReasonText: needsReplyReasonText(dbEmail.needsReplyReason, readerLanguage),
        // A reply written ahead of time (proactive drafts) — the client
        // offers it in the composer; null once answered or when none exists.
        proactiveDraft: offeredDraftFor(dbEmail),
        needsReplyConfidence: dbEmail.needsReplyConfidence,
        needsReply: looksReplyNeeded({
          needsReply: dbEmail.needsReply,
          priority: dbEmail.priority,
          category: dbEmail.category,
          actionItems,
          from: dbEmail.from,
        }),
        attachmentCount: attachments.length,
        attachments,
        candidateProfile,
        candidateIntake,
      };
      // Stamped only once the reply body is built, so a failure above never
      // leaves an OPENED (or a read bell row) for a mail the user didn't get
      // to see.
      if (purpose === undefined) {
        noteEmailOutcome(uid, dbEmail.id, "OPENED");
        noteEmailBellRowsRead(uid, dbEmail);
      }
      return detail;
    }

    // Demo fallback
    if (id.startsWith("demo-")) {
      const email = DEMO_EMAILS.find((e) => e.id === id);
      if (email) {
        return {
          ...email,
          body: email.body,
          needsReply: looksReplyNeeded({
            priority: email.priority,
            category: email.category,
            actionItems: email.actionItems,
            from: email.from,
          }),
        };
      }
    }

    return { error: "Email not found" };
  });

  // ─── Force Sync ───────────────────────────────────────────────────────
  // POST /api/email/sync
  app.post(
    "/sync",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request) => {
      const uid = getUserId(request);
      const { query, maxResults } = (request.body as { query?: string; maxResults?: number }) || {};

      // The user's Naver, iCloud and other IMAP mailboxes, at the same time. Never
      // rejects. An ad-hoc search is a Gmail query, not a sync of every mailbox.
      const imapPoll = query ? null : pollImapMailboxesNow(uid);

      try {
        const imapOnly = imapPoll ? await imapOnlySync(uid, imapPoll) : null;
        if (imapOnly) return imapOnly;

        const result = await syncEmails(uid, maxResults || 30, query);

        // Also fan out to LINKED secondary inboxes (gated by MULTI_INBOX_SYNC_ENABLED
        // + the multi_account feature). Without this, a manual sync / opening Mail
        // only refreshed the primary account and linked inboxes stayed
        // "Not yet synced" until a scheduler tick (which needs automation enabled).
        await syncLinkedInboxesForUser(uid).catch((err) => {
          logDbFailure("[EMAIL-SYNC] on-demand linked fan-out failed", err, {
            ids: { userId: uid },
          });
          captureDbFailure("[EMAIL-SYNC] on-demand linked fan-out failed", err, {
            tags: { scope: "email.sync.linked" },
            extra: { userId: uid },
          });
        });

        // Reconcile (remove archived/deleted, refresh read-status) makes one Gmail
        // call per stored email, which used to block this response by tens of
        // seconds on a large mailbox. New mail is already persisted by syncEmails
        // above, so the user sees it immediately; reconcile converges in the
        // background and on the next scheduler tick. Fire-and-forget, but never
        // swallowed — log a signal so a broken reconcile is visible.
        reconcileEmails(uid).catch((err) => {
          logDbFailure("[EMAIL-SYNC] Background reconcile failed", err, {
            level: "error",
            ids: { userId: uid },
          });
          captureDbFailure("[EMAIL-SYNC] Background reconcile failed", err, {
            tags: { scope: "email.sync.reconcile" },
            extra: { userId: uid },
          });
        });

        // Trigger AI summarization (non-blocking, but never silent — the manual
        // /sync path must match the scheduler's console+Sentry discipline).
        // Sweep a floor of 10, not just newCount: mail ingested earlier (e.g. by
        // login init-sync) that never got summarized would otherwise be stranded
        // as "not analyzed" forever — pressing Sync with 0 new mail summarized 0.
        summarizeUnsummarizedEmails(uid, Math.max(result.newCount, 10)).catch((err) => {
          logLlmFailure("[EMAIL-SYNC] background summarize failed", err, { ids: { userId: uid } });
          // The daily budget line is expected back-pressure, not a fault.
          if (err instanceof Error && err.name === "DailyCostCapExceededError") return;
          captureLlmFailure("[EMAIL-SYNC] background summarize failed", err, {
            tags: { scope: "email.sync.summarize" },
            extra: { userId: uid },
          });
        });
        analyzePendingEmailAttachments(uid, Math.max(10, result.newCount * 3))
          .then(() => syncRecentCandidateIntakes(uid, Math.max(10, result.newCount)))
          .catch((err) => {
            logLlmFailure("[EMAIL-SYNC] background attachment/intake analysis failed", err, {
              ids: { userId: uid },
            });
            captureLlmFailure("[EMAIL-SYNC] background attachment/intake analysis failed", err, {
              tags: { scope: "email.sync.attachments" },
              extra: { userId: uid },
            });
          });

        const imap = await imapPoll;
        return imap ? { ...result, newCount: result.newCount + imap.inserted } : result;
      } catch (err) {
        // Still 200 with { error } (clients read that as the dead-token
        // shape), now with a code and its fixed sentence: never the
        // provider's or the database's text (public-failure.ts).
        const failure = publicFailure(err, "gmail");
        if (failure.code !== "PROVIDER_AUTH_FAILED") {
          logDbFailure("[EMAIL-SYNC] Manual sync failed", err, { ids: { userId: uid } });
        }
        return failure;
      }
    },
  );

  // ─── Multi-inbox diagnostics ──────────────────────────────────────────
  // GET /api/email/multi-inbox-debug — self-scoped: report exactly which gate a
  // linked inbox is stuck on (flag / plan / token / persistence), so a "connected
  // but not syncing" report is diagnosed in one call instead of guessing.
  app.get("/multi-inbox-debug", async (request) => {
    const uid = getUserId(request);
    const user = await prisma.user.findUnique({
      where: { id: uid },
      select: { plan: true, role: true, email: true },
    });
    const rows = await prisma.linkedInboxAccount.findMany({
      where: { userId: uid },
      select: { id: true, email: true, needsReconnect: true, lastSyncedAt: true, historyId: true },
    });
    // getLinkedInboxClients only returns rows whose token actually decrypts/builds
    // — so comparing its ids against the raw rows shows which tokens are unusable.
    const loadable = await getLinkedInboxClients(uid).catch(() => []);
    const loadableIds = new Set(loadable.map((c) => c.id));
    const persistedLinkedEmailCount = await prisma.emailMessage.count({
      where: { userId: uid, linkedInboxAccountId: { not: null } },
    });
    return {
      flagEnabled: MULTI_INBOX_SYNC_ENABLED,
      account: { email: user?.email, plan: user?.plan, role: user?.role },
      // The gate the sync itself applies: a Klorn Teams seat counts.
      hasMultiAccountFeature: user
        ? planHasFeature(
            await effectivePlan({ id: uid, plan: user.plan }),
            "multi_account",
            user.role,
          )
        : false,
      linkedInboxes: rows.map((r) => ({ ...r, tokenLoads: loadableIds.has(r.id) })),
      persistedLinkedEmailCount,
    };
  });

  // GET /api/email/inboxes — the caller's mailboxes for the per-inbox selector:
  // the primary Google account + every linked secondary inbox. Read-only,
  // self-scoped (userId from the JWT), and NO tokens are returned. Built entirely
  // from the user's own rows — nothing about any specific address is hardcoded.
  // DB stores purpose as a free string column; the wire narrows it — any
  // unknown value (a rollback, a manual edit) reads as unset, never a crash.
  const asPurpose = (value: string | null | undefined): InboxPurpose | null =>
    value === "work" || value === "personal" || value === "mixed" ? value : null;

  // GET /api/email/accounts/health — Settings -> Accounts -> Account health: every
  // connected mail account (all providers, the Klorn address included) with its
  // status, last successful sync and the action needed. Self-scoped, no secrets.
  app.get(
    "/accounts/health",
    async (request): Promise<AccountHealthResponse> => listAccountHealth(getUserId(request)),
  );

  app.get("/inboxes", async (request): Promise<InboxesResponse> => {
    const uid = getUserId(request);
    const user = await prisma.user.findUnique({
      where: { id: uid },
      select: {
        email: true,
        primaryInboxPurpose: true,
        primaryInboxLabel: true,
        companyDomains: true,
        triagePriorities: true,
      },
    });
    // Primary reconnect state: an invalidated token keeps its row but loses
    // the refresh token — that IS "needs reconnect" for the primary account.
    const googleToken = await prisma.userToken.findFirst({
      where: { userId: uid, provider: "google" },
      select: { refreshToken: true, lastSyncedAt: true },
    });
    const linked = await prisma.linkedInboxAccount.findMany({
      // Flag OFF keeps the historical GOOGLE-only selector. Flag ON (Phase 1:
      // the contract carries `provider` and actions dispatch by provider, with
      // unsupported ones refusing loudly as 501) surfaces every connected
      // mailbox — NAVER rows have been in this table since Phase 0b — except
      // the Klorn address (E1a): no client handles it yet (unlink, From,
      // titles), so it stays out until E3 adds that.
      where: providerInboxSelectorEnabled()
        ? { userId: uid, ...NOT_KLORN_ADDRESS }
        : { userId: uid, provider: "GOOGLE" },
      select: {
        id: true,
        email: true,
        needsReconnect: true,
        provider: true,
        purpose: true,
        label: true,
        lastSyncedAt: true,
      },
      orderBy: { email: "asc" },
    });
    // A pre-guard row that mirrors the primary address (user OAuth-linked
    // their own account) must not show as a second inbox.
    const primaryEmail = (user?.email ?? "").trim().toLowerCase();
    const distinctLinked = linked.filter((l) => l.email.trim().toLowerCase() !== primaryEmail);
    return {
      inboxes: [
        {
          id: null as string | null,
          email: user?.email ?? null,
          kind: "primary" as const,
          // Real state, not a constant: the hardcoded `false` here made a
          // dead primary token indistinguishable from a quiet inbox on every
          // client that renders this field (2026-08-07 desktop diagnosis).
          needsReconnect: Boolean(googleToken) && !googleToken?.refreshToken,
          // Signed up without Google: an address, but no mailbox to send from.
          canSend: Boolean(googleToken),
          provider: "GOOGLE" as const,
          purpose: asPurpose(user?.primaryInboxPurpose),
          // The user's own name for the account (A2); null = show the address.
          label: user?.primaryInboxLabel ?? null,
          lastSyncedAt: googleToken?.lastSyncedAt?.toISOString() ?? null,
        },
        ...distinctLinked.map((l) => ({
          id: l.id,
          email: l.email,
          kind: "linked" as const,
          needsReconnect: l.needsReconnect,
          canSend: providerCanSend(l.provider),
          purpose: asPurpose(l.purpose),
          label: l.label ?? null,
          lastSyncedAt: l.lastSyncedAt?.toISOString() ?? null,
          // No cast on purpose: the Prisma enum and the contract union are the
          // same six values today, and this assignment is what fails the
          // build the day a migration adds a provider the contract lacks.
          provider: l.provider,
        })),
      ],
      companyDomains: user?.companyDomains ?? [],
      priorities: user?.triagePriorities ?? null,
    };
  });

  // ─── Reconcile (remove stale emails from DB) ──────────────────────────
  // POST /api/email/reconcile
  // What a mailbox is FOR — feeds the analysis prompts (a personal inbox
  // must not be scored as a work inbox). Declared by the user, never
  // inferred; null clears the answer.
  app.patch("/inboxes/purpose", async (request, reply) => {
    const uid = getUserId(request);
    const { inbox, purpose } = (request.body ?? {}) as {
      inbox?: string;
      purpose?: string | null;
    };
    const VALID = ["work", "personal", "mixed"];
    if (purpose != null && !VALID.includes(purpose)) {
      return reply.code(400).send({ success: false, error: "Invalid purpose" });
    }
    if (!inbox) {
      return reply.code(400).send({ success: false, error: "inbox is required" });
    }
    if (inbox === "primary") {
      await prisma.user.update({
        where: { id: uid },
        data: { primaryInboxPurpose: purpose ?? null },
      });
      return { success: true };
    }
    // userId in the filter, not just the id — a foreign id must 404, never
    // write across users.
    const updated = await prisma.linkedInboxAccount.updateMany({
      where: { id: inbox, userId: uid },
      data: { purpose: purpose ?? null },
    });
    if (updated.count === 0) {
      return reply.code(404).send({ success: false, error: "Unknown inbox" });
    }
    return { success: true };
  });

  // PATCH /api/email/inboxes/label {inbox, label} (MAIL_V3, A2) — the user's
  // own short name for a mailbox ("Work", "Home"), shown on the account chip.
  // `inbox` is "primary" or one of the caller's linked inbox ids (another
  // user's id is 404, never a cross-user write); `label` is trimmed, at most
  // 24 characters, no control characters; null or "" clears it.
  app.patch("/inboxes/label", { preHandler: cohortGate(MAIL_V3_FLAGS) }, async (request, reply) => {
    const uid = getUserId(request);
    const { inbox, label } = (request.body ?? {}) as { inbox?: unknown; label?: unknown };
    if (typeof inbox !== "string" || !inbox.trim() || inbox.length > 128) {
      return reply.code(400).send({ success: false, error: "inbox is required" });
    }
    const parsed = parseInboxLabel(label);
    if (parsed === undefined) {
      return reply.code(400).send({
        success: false,
        error: `label must be text of at most ${INBOX_LABEL_MAX_CHARS} characters, or null.`,
      });
    }
    if (inbox === "primary") {
      await prisma.user.update({ where: { id: uid }, data: { primaryInboxLabel: parsed } });
      return { success: true, inbox: "primary", label: parsed };
    }
    const updated = await prisma.linkedInboxAccount.updateMany({
      where: { id: inbox, userId: uid },
      data: { label: parsed },
    });
    if (updated.count === 0) {
      return reply.code(404).send({ success: false, error: "Unknown inbox" });
    }
    return { success: true, inbox, label: parsed };
  });

  // The user's company email domains — a sender on one is 회사 as a recorded
  // fact (row chip + analysis preamble). Validated once, here; the stored
  // list is always canonical lowercase hostnames.
  app.patch("/inboxes/company-domains", async (request, reply) => {
    const uid = getUserId(request);
    const { domains } = (request.body ?? {}) as { domains?: unknown };
    const result = normalizeCompanyDomains(domains);
    if ("error" in result) {
      return reply.code(400).send({ success: false, error: result.error });
    }
    await prisma.user.update({ where: { id: uid }, data: { companyDomains: result.domains } });
    return { success: true, companyDomains: result.domains };
  });

  // What matters to the user, in their words — read by the lane judge and
  // the analysis preamble. Validated once (cap, whitespace); null clears.
  app.patch("/inboxes/priorities", async (request, reply) => {
    const uid = getUserId(request);
    const { text } = (request.body ?? {}) as { text?: unknown };
    const result = normalizeTriagePriorities(text);
    if ("error" in result) {
      return reply.code(400).send({ success: false, error: result.error });
    }
    await prisma.user.update({ where: { id: uid }, data: { triagePriorities: result.text } });
    invalidateTriagePriorities(uid);
    return { success: true, priorities: result.text };
  });

  app.post("/reconcile", async (request, reply) => {
    const uid = getUserId(request);
    try {
      const result = await reconcileEmails(uid);
      return result;
    } catch (err) {
      // Was returning HTTP 200 with an {error} body — a failed reconcile read as
      // success to any caller checking status. Surface it (status + signal).
      logDbFailure("[EMAIL-SYNC] Manual reconcile failed", err, {
        level: "error",
        ids: { userId: uid },
      });
      captureDbFailure("[EMAIL-SYNC] Manual reconcile failed", err, {
        tags: { scope: "email.reconcile.manual" },
        extra: { userId: uid },
      });
      return reply.code(500).send(publicFailure(err, "gmail"));
    }
  });

  // ─── AI Summarize ─────────────────────────────────────────────────────
  // POST /api/email/summarize
  app.post(
    "/summarize",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (request) => {
      const uid = getUserId(request);
      const { limit } = (request.body as { limit?: number }) || {};

      const count = await summarizeUnsummarizedEmails(uid, limit || 10, { asked: true });
      return { summarized: count };
    },
  );

  // Ids of this user's single-sender PIN_TIER rules for `sender` — EXACT
  // shape [sender] only, so multi-address rules authored via the generic
  // /rules endpoint are never retargeted or deleted from the pin routes.
  // Matching runs in JS (not a JSON path filter): the rule count per user is
  // tiny, and exactness beats relying on Postgres array-containment shape.
  async function pinnedRuleIds(uid: string, sender: string): Promise<string[]> {
    const rules = await prisma.emailRule.findMany({
      where: { userId: uid, actionType: "PIN_TIER" },
      select: { id: true, conditions: true },
    });
    return rules
      .filter((rule) => {
        const from = (rule.conditions as { from?: unknown })?.from;
        return (
          Array.isArray(from) &&
          from.length === 1 &&
          typeof from[0] === "string" &&
          from[0].toLowerCase() === sender
        );
      })
      .map((rule) => rule.id);
  }

  // Ids of this user's single-domain PIN_TIER rules for `domain` — EXACT
  // shape [domain] only, mirroring pinnedRuleIds for the same reason.
  async function domainPinnedRuleIds(uid: string, domain: string): Promise<string[]> {
    const rules = await prisma.emailRule.findMany({
      where: { userId: uid, actionType: "PIN_TIER" },
      select: { id: true, conditions: true },
    });
    return rules
      .filter((rule) => {
        const fromDomain = (rule.conditions as { fromDomain?: unknown })?.fromDomain;
        return (
          Array.isArray(fromDomain) &&
          fromDomain.length === 1 &&
          typeof fromDomain[0] === "string" &&
          fromDomain[0].toLowerCase() === domain
        );
      })
      .map((rule) => rule.id);
  }

  // Resolve :id (db id or gmailId) to the mail's exact parsed sender address.
  async function senderOfOwnedEmail(uid: string, id: string): Promise<string | null> {
    const dbEmail = await prisma.emailMessage.findFirst({
      where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      select: { from: true },
    });
    if (!dbEmail) return null;
    return extractEmailAddress(dbEmail.from ?? "")?.toLowerCase() || null;
  }

  // POST /api/email/:id/pin-tier {tier} — "this sender is ALWAYS this lane".
  // Replaces the sender's pin rule(s) atomically (delete-then-create in one
  // transaction); the judge honors it at cascade rank 0 ("enforced, not
  // predicted"). Delete-then-create also self-heals any duplicate rows a
  // concurrent double-submit may have left behind. DELETE unpins.
  // POST /api/email/:id/unsubscribe — act on the mail's List-Unsubscribe
  // targets, most automatic first: RFC 8058 one-click POST (server-side,
  // SSRF-guarded in mail/list-unsubscribe), else a mailto send from the
  // user's own account, else the browser link handed back to the client.
  // User-initiated only — the flag-gated automatic path rides the promo
  // auto-read hook in judge/email-firewall. The steps live in
  // mail/unsubscribe-action (shared with the Subscriptions page).
  app.post(
    "/:id/unsubscribe",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const found = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
        select: {
          id: true,
          gmailId: true,
          linkedInboxAccountId: true,
          listUnsubscribeMailto: true,
          listUnsubscribeUrl: true,
          listUnsubscribeOneClick: true,
        },
      });
      if (!found) return reply.code(404).send({ error: "Email not found" });
      // An Outlook mail whose headers were never read is read now (PR5; no-op otherwise).
      const dbEmail = await withLazyListUnsubscribe(uid, found);
      const outcome = await unsubscribeFromEmail(uid, dbEmail);
      if (!outcome.ok) return reply.code(outcome.statusCode).send({ error: outcome.error });
      // A handed-back browser link (done: false) is not an unsubscribe yet.
      if (outcome.body.done) {
        noteEmailOutcome(uid, dbEmail.id, "UNSUBSCRIBED");
        await recordUnsubscribeIfOpen(uid, dbEmail);
      }
      return outcome.body;
    },
  );

  app.post("/:id/pin-tier", async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);
    const { tier, scope } = (request.body as { tier?: string; scope?: string }) || {};
    if (!tier || !isTier(tier)) {
      return reply.code(400).send({ error: "tier must be one of the known lanes." });
    }
    if (scope !== undefined && scope !== "sender" && scope !== "domain") {
      return reply.code(400).send({ error: 'scope must be "sender" or "domain".' });
    }
    const sender = await senderOfOwnedEmail(uid, id);
    if (!sender) return reply.code(404).send({ error: "Email not found" });

    if (scope === "domain") {
      const domain = sender.slice(sender.lastIndexOf("@") + 1);
      if (!domain || sender.lastIndexOf("@") <= 0) {
        return reply.code(400).send({ error: "Sender has no domain to pin." });
      }
      if (isPublicMailboxDomain(domain)) {
        return reply.code(400).send({
          error: "This is a public mailbox domain — pin the sender instead.",
        });
      }
      const stale = await domainPinnedRuleIds(uid, domain);
      await prisma.$transaction([
        ...(stale.length
          ? [prisma.emailRule.deleteMany({ where: { id: { in: stale }, userId: uid } })]
          : []),
        prisma.emailRule.create({
          data: {
            userId: uid,
            name: `Pin: @${domain}`,
            conditions: { fromDomain: [domain] },
            actionType: "PIN_TIER",
            actionValue: tier,
          },
        }),
      ]);
      return { pinned: true, domain, tier };
    }

    const stale = await pinnedRuleIds(uid, sender);
    await prisma.$transaction([
      ...(stale.length
        ? [prisma.emailRule.deleteMany({ where: { id: { in: stale }, userId: uid } })]
        : []),
      prisma.emailRule.create({
        data: {
          userId: uid,
          name: `Pin: ${sender}`,
          conditions: { from: [sender] },
          actionType: "PIN_TIER",
          actionValue: tier,
        },
      }),
    ]);
    return { pinned: true, sender, tier };
  });

  // DELETE /api/email/:id/pin-tier — remove the sender's pin(s). deleteMany
  // (not findFirst+delete) so an unpin always clears every matching row.
  app.delete("/:id/pin-tier", async (request, reply) => {
    const { id } = request.params as { id: string };
    const uid = getUserId(request);
    const { scope } = (request.query as { scope?: string }) || {};
    if (scope !== undefined && scope !== "sender" && scope !== "domain") {
      return reply.code(400).send({ error: 'scope must be "sender" or "domain".' });
    }
    const sender = await senderOfOwnedEmail(uid, id);
    if (!sender) return reply.code(404).send({ error: "Email not found" });

    if (scope === "domain") {
      const domain = sender.slice(sender.lastIndexOf("@") + 1);
      const stale = domain ? await domainPinnedRuleIds(uid, domain) : [];
      if (stale.length) {
        await prisma.emailRule.deleteMany({ where: { id: { in: stale }, userId: uid } });
      }
      return { pinned: false, domain };
    }

    const stale = await pinnedRuleIds(uid, sender);
    if (stale.length) {
      await prisma.emailRule.deleteMany({ where: { id: { in: stale }, userId: uid } });
    }
    return { pinned: false, sender };
  });

  // GET /api/email/:id/thread-brief — "why did this person write, now?"
  // Reads the WHOLE Gmail thread (both directions, including the user's own
  // sent replies the INBOX-only mirror never stored) and caches the result
  // per thread state. This is also what warms the cache the reply drafter
  // reads, so opening a mail pays the read once for every later surface.
  app.get(
    "/:id/thread-brief",
    {
      preHandler: [requireAuth, requireEntitled],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const { lang } = (request.query as { lang?: string }) ?? {};

      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
        select: { threadId: true },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });
      // IMAP-sourced mail has no thread id — an honest empty answer beats a
      // 404 the client has to special-case.
      if (!dbEmail.threadId) return { brief: null };

      const brief = await getThreadBrief(uid, dbEmail.threadId, {
        lang: toShippedLanguage(lang),
      });
      return { brief: brief.whyNow ? brief : null };
    },
  );

  // GET /api/email/:id/sender-dossier — relationship context for the mail's
  // sender ("why did this person write"). Cache-by-count inside the module:
  // reopening mail costs zero LLM calls until new mail from them arrives.
  app.get(
    "/:id/sender-dossier",
    {
      preHandler: [requireAuth, requireEntitled],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const { lang } = (request.query as { lang?: string }) ?? {};

      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
        select: { id: true, from: true },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });
      const sender = extractEmailAddress(dbEmail.from ?? "");
      if (!sender) return reply.code(404).send({ error: "No sender address" });

      try {
        const dossier = await getSenderDossier(uid, sender, toShippedLanguage(lang));
        if (!dossier) {
          return reply
            .code(503)
            .send({ error: "No AI provider is configured. Add an API key in Settings." });
        }
        return dossier;
      } catch (err) {
        const capped = costCapRefusal(err);
        if (capped) return reply.code(COST_CAP_HTTP_STATUS).send(capped);
        if (err instanceof Error && err.name === "UserRateLimitedError") {
          const retryAfterMs = (err as { retryAfterMs?: number }).retryAfterMs ?? 1_000;
          reply.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
          return reply.code(429).send({ error: err.message });
        }
        // Facts only: the provider's error can quote this sender's mail.
        captureLlmFailure("Sender dossier failed", err, {
          tags: { scope: "email.sender-dossier" },
          extra: { userId: uid, emailId: dbEmail.id },
        });
        const reason = describeLlmFailure(err);
        return reply.code(503).send({
          error: `Relationship context is temporarily unavailable (${reason}).`,
        });
      }
    },
  );

  // POST /api/email/:id/summarize — on-demand detailed re-summary of ONE
  // email (reading-pane "AI 정리"). One foreground LLM call per request, so
  // the paid-compose gate and the reply-draft rate budget both apply.
  app.post(
    "/:id/summarize",
    {
      // The plugin-level requireAuth hook already covers this route; the
      // explicit pair matches the sibling LLM routes and survives hook
      // reordering. requireAuth first sets userId for requireEntitled.
      preHandler: [requireAuth, requireEntitled],
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const uid = getUserId(request);
      const { lang } = (request.body as { lang?: string }) || {};

      const dbEmail = await prisma.emailMessage.findFirst({
        where: { userId: uid, OR: [{ id }, { gmailId: id }] },
      });
      if (!dbEmail) return reply.code(404).send({ error: "Email not found" });

      try {
        const result = await summarizeEmailOnDemand(uid, dbEmail, toShippedLanguage(lang));
        if (!result) {
          return reply
            .code(503)
            .send({ error: "No AI provider is configured. Add an API key in Settings." });
        }
        return result;
      } catch (err) {
        // Same failure taxonomy as /reply-draft: the cap and the per-user
        // throttle are user-visible facts, everything else is a transient 503
        // with the failure class named — never a bare 500.
        const capped = costCapRefusal(err);
        if (capped) return reply.code(COST_CAP_HTTP_STATUS).send(capped);
        if (err instanceof Error && err.name === "UserRateLimitedError") {
          const retryAfterMs = (err as { retryAfterMs?: number }).retryAfterMs ?? 1_000;
          reply.header("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
          return reply.code(429).send({ error: err.message });
        }
        if (err instanceof Error && err.name === "AllProvidersExhaustedError") {
          // Facts only, here and below: the exhausted chain's cause is the
          // provider's error, which can quote this mail.
          captureLlmFailure("Summarize: every provider refused", err, {
            tags: { scope: "email.summarize-detail.providers-exhausted" },
            extra: { userId: uid, emailId: dbEmail.id },
          });
          return reply.code(503).send({
            error: "The AI model provider is unavailable right now. Please try again shortly.",
          });
        }
        captureLlmFailure("Summarize failed", err, {
          tags: { scope: "email.summarize-detail" },
          extra: { userId: uid, emailId: dbEmail.id },
        });
        const reason = describeLlmFailure(err);
        return reply.code(503).send({
          error: `Summarizing is temporarily unavailable (${reason}). Please try again shortly.`,
        });
      }
    },
  );

  // ─── Email Stats ──────────────────────────────────────────────────────
  app.get("/stats/summary", async (request) => {
    const uid = getUserId(request);

    if (!(await hasAnyMailSource(uid))) {
      return {
        total: 0,
        unread: 0,
        urgent: 0,
        today: 0,
        categories: {},
        source: "demo",
        needsConnection: true,
      };
    }

    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);

    const [statsRows] = await prisma.$queryRaw<
      [{ total: bigint; unread: bigint; urgent: bigint; today: bigint }]
    >`
      SELECT
        COUNT(*)                                                  AS total,
        COUNT(*) FILTER (WHERE "isRead" = false)                  AS unread,
        COUNT(*) FILTER (WHERE priority = 'URGENT')               AS urgent,
        COUNT(*) FILTER (WHERE "receivedAt" >= ${todayStart})     AS today
      FROM "EmailMessage"
      WHERE "userId" = ${uid}
    `;
    const total = Number(statsRows.total);
    const unread = Number(statsRows.unread);
    const urgent = Number(statsRows.urgent);
    const today = Number(statsRows.today);

    // Category breakdown
    const categories = await prisma.emailMessage.groupBy({
      by: ["category"],
      where: { userId: uid, category: { not: null } },
      _count: true,
    });

    const categoryMap: Record<string, number> = {};
    for (const c of categories) {
      if (c.category) categoryMap[c.category] = c._count;
    }

    return { total, unread, urgent, today, categories: categoryMap, source: "gmail" };
  });

  // ─── Email Action Items → Tasks ───────────────────────────────────────────

  // POST /api/email/:id/create-tasks
  // Convert the AI-extracted actionItems from an email into Task rows.
  // Body: { indices?: number[] } — if omitted, creates tasks for all items.
  app.post("/:id/create-tasks", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const userId = getUserId(request);
    const body = (request.body ?? {}) as { indices?: number[] };

    const email = await prisma.emailMessage.findFirst({
      where: { userId, OR: [{ id }, { gmailId: id }] },
      select: {
        id: true,
        subject: true,
        actionItems: true,
        receivedAt: true,
        threadId: true,
        linkedInboxAccountId: true,
      },
    });
    if (!email) return reply.code(404).send({ error: "Email not found" });

    const allItems = parseJsonArray(email.actionItems);
    if (allItems.length === 0)
      return reply.code(400).send({ error: "This email has no extracted action items" });

    const toCreate =
      Array.isArray(body.indices) && body.indices.length > 0
        ? body.indices
            .filter((i) => typeof i === "number" && i >= 0 && i < allItems.length)
            .map((i) => allItems[i])
            .filter(Boolean)
        : allItems;

    if (toCreate.length === 0)
      return reply.code(400).send({ error: "No valid action item indices provided" });

    // Route through createTask so its dedup + 24h flood-guard run at creation
    // (createTask also attaches the firewall AttentionItem). Sequential, not a
    // parallel map: each item must see the previously-created ones, otherwise
    // same-batch near-duplicates would all pass the dedup check at once.
    const tasks: Array<{ id: string; title: string }> = [];
    const skipped: Array<{ title: string; reason: string; existingTaskId?: string }> = [];
    for (const item of toCreate) {
      const title = String(item).slice(0, 250);
      const result = await createTask(userId, title, undefined, undefined, undefined, {
        emailId: email.id,
        threadId: email.threadId,
        linkedInboxAccountId: email.linkedInboxAccountId,
      });
      if (result.success) {
        tasks.push({ id: result.task.id, title: result.task.title });
      } else if (result.reason === "duplicate") {
        skipped.push({ title, reason: result.reason, existingTaskId: result.existingTask.id });
      } else {
        skipped.push({ title, reason: result.reason });
      }
    }

    return {
      success: true,
      tasks,
      skipped,
      source: { emailId: email.id, subject: email.subject },
    };
  });
}
