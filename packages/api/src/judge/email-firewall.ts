/**
 * Email persist + firewall (M3 decomposition, extracted from email-sync.ts).
 *
 * Persists a fetched Gmail message, classifies it into one lane, mirrors it to
 * an AttentionItem, and fires a PUSH-lane interrupt. Which lanes are reachable
 * depends on TIER_V2_ENABLED (default-ON since 2026-08-18): the five live v2
 * lanes with it on, the v1 four with it off — see judge/tiers.ts. Also
 * the backfill sweep that re-judges any email left without an AttentionItem.
 * push/websocket/attention-override are lazy-imported to avoid a top-level
 * cycle. Must NOT import email-sync.ts (the sync orchestrator imports THIS).
 */

import { Prisma } from "@prisma/client";
import { scheduleAgentForActionableEmail } from "../agentcore/email-action-trigger.js";
import {
  billCompareOpenTo,
  couponKeepOpenTo,
  fourStatesOpenTo,
  mailAutoTidyOpenTo,
  valueAskMayRun,
} from "../config.js";
import { prisma } from "../db.js";
import { track } from "../handover/running-work.js";
import { engagementKindOf } from "../learning/sender-policy.js";
import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import { promotionTidyOn } from "../mail/auto-tidy-settings.js";
import { extractEmailAddress } from "../mail/email-address.js";
import {
  analyzePendingEmailAttachments,
  upsertEmailAttachments,
} from "../mail/email-attachments.js";
import { classifyNeedsReplyFromSignals, classifyPriority } from "../mail/email-priority.js";
import { coercePlainBody } from "../mail/email-text.js";
import type { GmailRawEmail } from "../mail/gmail-fetch.js";
import { applyLaneLabel } from "../mail/gmail-labels.js";
import {
  autoUnsubscribeEnabled,
  executeOneClickUnsubscribe,
  isKnownOneClickFailure,
} from "../mail/list-unsubscribe.js";
import { mailActionsFor } from "../mail/providers/dispatch.js";
import { enforceSenderBlockOnArrival } from "../mail/sender-block-enforce.js";
import { RESYNC_SELECT, type StoredMail } from "../mail/stored-mails.js";
import { reserveAutoUnsubscribe } from "../mail/unsubscribe-quota.js";
import { isVerificationSubject } from "../mail/verification-code.js";
import { notifyConversationsUpdated } from "../notify/conversations-updated.js";
import { getUserNotificationLanguage } from "../notify/notification-strings.js";
import { extractAndUpsertCommitmentsFromText } from "../pim/commitment-ingestion.js";
import type { ProviderCredentials } from "../providers/index.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { resolveUserEmail } from "../resolve-user-email.js";
import { isJudgePhishingFloorEnabled } from "./alert-push.js";
import { upsertAttentionForEmailJudgement } from "./attention-mirror.js";
import { deliverFirewallPush, pushForCodeEmail, pushForFirewallEmail } from "./firewall-push.js";
import { buildJudgeContext } from "./judge-context.js";
import { recordJudgeSource } from "./judge-health.js";
import { isClearMarketing } from "./keyword-policy.js";
import { reconcileLabelCorrection } from "./label-correction.js";
import { judgeEmail, type PocJudgement, type PocTier } from "./poc-judge.js";
import { isV3FactsAllMailEnabled } from "./v3/facts-all-mail-flag.js";
import { isJudgeV3PolicyEnabled, isJudgeV3ShadowEnabled } from "./v3/flags.js";
import type { V3ItemFields } from "./v3/live-item.js";
import type { V3PushPlan } from "./v3/live-judge.js";
import { mailLinkHosts } from "./v3/mail-links.js";

/**
 * Normalized sender address for the `fromAddress` column — the SINGLE source of
 * truth shared with the judge sender-history query (extractEmailAddress is
 * lowercased). Empty input maps to null so the column never stores "".
 */
function normalizedFromAddress(from: string): string | null {
  return extractEmailAddress(from) || null;
}

/// The body, snippet and HTML to write on re-sync: only when asked and only when
/// they changed, so a poll that re-touches its window does not churn TOAST rows.
async function refreshedBodyFields(
  existing: { id: string; snippet: string | null },
  email: GmailRawEmail,
  refresh: boolean,
): Promise<{ body?: string | null; snippet?: string; htmlBody?: string }> {
  if (!refresh) return {};
  // A row stored before the IMAP poll read HTML gets it once; a stored HTML
  // body is never rewritten.
  const html =
    email.htmlBody && (await storedHtmlMissing(existing.id)) ? { htmlBody: email.htmlBody } : {};
  // The snippet decides, as a cheap compare: a poll that re-touches its window
  // never runs coercePlainBody on an unchanged row. Every raw-MIME row's
  // snippet differs from its decoded one (a boundary, base64, or a QP soft
  // break falls within the first 200 characters).
  if (email.snippet === existing.snippet) return html;
  const body = coercePlainBody(email.body || null, email.htmlBody || null);
  return { body, snippet: email.snippet, ...html };
}

/**
 * EmailMessage.dmarcPass for a freshly fetched message: Gmail's own verdict
 * (gmail-fetch.ts gmailDmarcPass), else the Klorn mailbox's whitelisted
 * `authentication.dmarc` ("pass" / "fail"; anything else is no verdict). The
 * column is left out (null) when there is no verdict.
 */
function dmarcPassColumn(email: GmailRawEmail): { dmarcPass?: boolean } {
  if (typeof email.dmarcPass === "boolean") return { dmarcPass: email.dmarcPass };
  const verdict = email.authentication?.dmarc;
  if (verdict === "pass") return { dmarcPass: true };
  if (verdict === "fail") return { dmarcPass: false };
  return {};
}

/// Rows this process has seen with a stored HTML body. A stored htmlBody is never
/// rewritten or cleared by a re-sync, so once seen it stays; the IMAP poll then
/// skips the presence check for that row on every later pass. Bounded: cleared
/// when full (the next pass re-checks, which is only one small read per row).
const STORED_HTML_SEEN_MAX = 20_000;
const storedHtmlSeen = new Set<string>();

/// Whether the stored row lacks an HTML body, without reading the HTML itself
/// (an IMAP message's HTML averages ~40 KB, and the poll re-touches its whole
/// window every five minutes). Asked only when the fetched mail has HTML to fill.
async function storedHtmlMissing(rowId: string): Promise<boolean> {
  if (storedHtmlSeen.has(rowId)) return false;
  const missing = await prisma.emailMessage.findFirst({
    where: { id: rowId, OR: [{ htmlBody: null }, { htmlBody: "" }] },
    select: { id: true },
  });
  if (missing) return true;
  if (storedHtmlSeen.size >= STORED_HTML_SEEN_MAX) storedHtmlSeen.clear();
  storedHtmlSeen.add(rowId);
  return false;
}

function sameStoredValue(stored: unknown, next: unknown): boolean {
  if (Array.isArray(stored) && Array.isArray(next)) {
    return stored.length === next.length && stored.every((value, i) => value === next[i]);
  }
  return stored === next;
}

/// True when writing `data` would change the stored row. A column the read did
/// not select counts as changed, so a field added to the write cannot be skipped.
function changesStoredRow(stored: object, data: Record<string, unknown>): boolean {
  const row = stored as Record<string, unknown>;
  return Object.entries(data).some(([column, value]) => !sameStoredValue(row[column], value));
}

/// The columns a re-sync writes when any of them differs from the stored row.
async function resyncedColumns(
  existing: StoredMail,
  email: GmailRawEmail,
  options: ResyncOptions,
): Promise<Prisma.EmailMessageUncheckedUpdateInput> {
  return {
    isRead: email.isRead,
    isStarred: email.isStarred,
    labels: email.labels,
    // Backfill the normalized address on re-sync so already-persisted mail
    // gets an indexed fromAddress without a separate backfill pass.
    fromAddress: normalizedFromAddress(email.from),
    ...(await refreshedBodyFields(existing, email, options.refreshBody === true)),
    // Same backfill contract for the List-Unsubscribe targets: rows that
    // predate the columns pick them up on the next re-sync. Guarded on
    // "the producer parsed the header at all" so a non-Gmail path that
    // never sets these can't null out stored values.
    ...(email.listUnsubscribeMailto !== undefined || email.listUnsubscribeUrl !== undefined
      ? {
          listUnsubscribeMailto: email.listUnsubscribeMailto ?? null,
          listUnsubscribeUrl: email.listUnsubscribeUrl ?? null,
          listUnsubscribeOneClick: email.listUnsubscribeOneClick ?? false,
        }
      : {}),
    // (Re)stamp provenance only when the caller holds a REAL account id:
    // the Naver poll re-touches its recent window every cycle, so pre-0b
    // rows adopt their account id without a data migration. Truthy-only on
    // purpose — every caller passes the key (primary sync passes null), so
    // an undefined-check would be dead code, and an update must never be
    // able to null out a linked row's provenance.
    ...(options.linkedInboxAccountId ? { linkedInboxAccountId: options.linkedInboxAccountId } : {}),
    // An IMAP row that predates the column picks up its Message-ID the next
    // time the poll re-touches it; a stored value is never rewritten or cleared.
    ...(email.messageIdHeader && !existing.messageIdHeader
      ? { messageIdHeader: email.messageIdHeader }
      : {}),
  };
}

interface ResyncOptions {
  linkedInboxAccountId?: string | null;
  refreshBody?: boolean;
  /// The row as storedMails (mail/stored-mails.ts) just read it for the whole
  /// batch. It only spares the read of a mail that needs no write; a write is
  /// always decided on a fresh read.
  stored?: StoredMail;
}

/// The stored row of a message that a re-sync would leave as it is, or null.
async function unchangedStored(
  email: GmailRawEmail,
  options: ResyncOptions,
): Promise<StoredMail | null> {
  const { stored } = options;
  if (!stored || email.attachments.length > 0) return null;
  return changesStoredRow(stored, await resyncedColumns(stored, email, options)) ? null : stored;
}

/**
 * Bring the stored row of a message up to date (flags, labels, backfills) and
 * resolve with its id, or null when it has no row. Never creates one: the IMAP
 * poll calls it for a message it listed without its body, and a row deleted in
 * between must not come back empty.
 */
export async function resyncStoredEmail(
  userId: string,
  email: GmailRawEmail,
  options: ResyncOptions = {},
): Promise<string | null> {
  const unchanged = await unchangedStored(email, options);
  const existing =
    unchanged ??
    (await prisma.emailMessage.findUnique({
      where: { userId_gmailId: { userId, gmailId: email.gmailId } },
      select: RESYNC_SELECT,
    }));

  if (!existing) return null;

  // Most re-syncs change nothing (the IMAP poll re-reads its window every
  // cycle, the spam sweep every minute). Writing those back cost an UPDATE
  // per message per pass, and returning the whole row made its SQL ~1.7 KB.
  if (!unchanged) {
    const resynced = await resyncedColumns(existing, email, options);
    if (changesStoredRow(existing, resynced)) {
      await prisma.emailMessage.update({
        where: { id: existing.id },
        data: resynced,
        select: { id: true },
      });
    }
  }
  if (email.attachments.length > 0) {
    await upsertEmailAttachments({
      userId,
      emailId: existing.id,
      attachments: email.attachments,
    });
  }
  // Label mode's other half: if the user dragged this message to a different
  // Klorn/* label in Gmail, that is the same act as moving the row in the
  // app, and it must reach the same ledger. Fire-and-forget — a sync must
  // never fail because a correction could not be recorded, and
  // reconcileLabelCorrection is a no-op when label mode is off.
  void reconcileLabelCorrection(
    userId,
    existing.id,
    email.labels,
    options.linkedInboxAccountId ?? null,
  ).catch((err) =>
    captureDbFailure("[FIREWALL] sync label correction failed", err, {
      tags: { scope: "sync-label-correction" },
      extra: { userId, emailId: existing.id },
    }),
  );

  return existing.id;
}

export async function persistGmailEmail(
  userId: string,
  email: GmailRawEmail,
  options: {
    userEmail?: string | null;
    linkedInboxAccountId?: string | null;
    /// Re-sync rewrites body and snippet when they changed. The IMAP poll sets
    /// it: rows stored as raw MIME before decoding pick up the decoded text.
    /// Gmail never sets it, so its stored body is never touched on re-sync.
    refreshBody?: boolean;
    /// The undo of a mail cleanup action (docs/design/mail-cleanup-actions.md,
    /// PR2): re-create the row under the id it had, so its attention item and
    /// lane come back with it, and run no judge, commitment mining or attachment
    /// analysis — the mail was judged when it first arrived. Never set by a sync.
    restoreEmailId?: string;
    /// See ResyncOptions.
    stored?: StoredMail;
    /// With restoreEmailId: read it for a coupon or a higher bill again, because what
    /// was kept of it was deleted with it (mail/kept-rows.ts).
    keepAgain?: boolean;
  } = {},
): Promise<{ emailId: string; isNew: boolean }> {
  const storedId = await resyncStoredEmail(userId, email, options);
  if (storedId) return { emailId: storedId, isNew: false };

  const userEmail = options.userEmail ?? (await resolveUserEmail(userId));
  const priority = classifyPriority(email.from, email.subject, email.labels);
  const replyNeeded = classifyNeedsReplyFromSignals({
    from: email.from,
    subject: email.subject,
    labels: email.labels,
    priority,
    userEmail,
  });

  const createdEmail = await prisma.emailMessage.create({
    data: {
      ...(options.restoreEmailId ? { id: options.restoreEmailId } : {}),
      userId,
      gmailId: email.gmailId,
      linkedInboxAccountId: options.linkedInboxAccountId ?? null,
      threadId: email.threadId,
      from: email.from,
      fromAddress: normalizedFromAddress(email.from),
      to: email.to,
      cc: email.cc || null,
      subject: email.subject,
      snippet: email.snippet,
      // Some senders put raw HTML source into the text/plain part (observed
      // 2026-08-13, Paddle) — coerce at the shared persist choke point so
      // every provider path (Gmail, Outlook Graph, IMAP) stores real text.
      body: coercePlainBody(email.body || null, email.htmlBody || null),
      htmlBody: email.htmlBody || null,
      labels: email.labels,
      isRead: email.isRead,
      isStarred: email.isStarred,
      priority,
      needsReply: replyNeeded.needsReply,
      needsReplyReason: replyNeeded.reason,
      needsReplyConfidence: replyNeeded.confidence,
      receivedAt: email.receivedAt,
      listUnsubscribeMailto: email.listUnsubscribeMailto ?? null,
      listUnsubscribeUrl: email.listUnsubscribeUrl ?? null,
      listUnsubscribeOneClick: email.listUnsubscribeOneClick ?? false,
      // Only the Klorn mailbox has verdicts (step E1b); every other producer
      // leaves the column out, so it stays null.
      ...(email.authentication ? { authentication: email.authentication } : {}),
      // DMARC for the From domain (Gmail's own verdict, or the Klorn
      // mailbox's); null when the producer has none. Gates auto-mode replies.
      ...dmarcPassColumn(email),
      // The RFC 3834 headers, as received (Gmail, the Klorn mailbox); null =
      // not captured, which every unattended reply refuses.
      ...(email.autoResponseHeaders
        ? { autoResponseHeaders: { ...email.autoResponseHeaders } }
        : {}),
      // Only IMAP producers have it (imap-sync.ts); every other row stays null.
      ...(email.messageIdHeader ? { messageIdHeader: email.messageIdHeader } : {}),
      // Only the IMAP producer reports it (imap-sync.ts); evidence for auto-tidy.
      ...(email.hasListHeader === undefined ? {} : { hasListHeader: email.hasListHeader }),
    },
  });
  // Code alerts are time-bound. Wake the Mac after the row commits;
  // neither the code nor any mail text travels in the wake frame.
  if (
    !options.restoreEmailId &&
    !email.isRead &&
    email.labels.includes("INBOX") &&
    isVerificationSubject(email.subject)
  ) {
    notifyConversationsUpdated(userId);
  }
  if (email.attachments.length > 0) {
    await upsertEmailAttachments({
      userId,
      emailId: createdEmail.id,
      attachments: email.attachments,
    });
    if (!options.restoreEmailId) {
      analyzePendingEmailAttachments(userId, email.attachments.length).catch((err) => {
        logLlmFailure("[FIREWALL] attachment analysis failed", err);
        captureLlmFailure("[FIREWALL] attachment analysis failed", err, {
          tags: { scope: "email_attachment.analysis" },
          extra: { userId, emailId: createdEmail.id, gmailId: email.gmailId },
        });
      });
    }
  }
  // A restored mail keeps what it had: no fresh judge, mining or interrupt.
  if (options.restoreEmailId) {
    if (options.keepAgain) {
      const accountId = options.linkedInboxAccountId ?? null;
      void track("keep-from-mail", keepFromMail(userId, createdEmail.id, email, accountId, true));
    }
    return { emailId: createdEmail.id, isNew: true };
  }
  const commitmentText = [email.subject, email.body || email.snippet].filter(Boolean).join("\n\n");
  // Skip commitment mining for promotional/marketing mail: it never carries a
  // personal promise, and its "X will …" copy otherwise becomes a fake ledger
  // commitment. Automated/no-reply senders are gated inside the ingestion call
  // itself (it also runs from non-email sources, so the guard belongs there).
  if (
    commitmentText.trim() &&
    !isClearMarketing({ labels: email.labels, subject: email.subject })
  ) {
    extractAndUpsertCommitmentsFromText({
      userId,
      sourceType: "EMAIL",
      sourceId: createdEmail.id,
      threadId: email.threadId,
      text: commitmentText,
      contextTitle: email.subject,
      referenceDate: email.receivedAt,
      senderEmail: email.from,
      // First-person text in this email belongs to its author: only when the
      // user sent it to themselves does "I'll…" mean the user owes it.
      senderIsUser:
        userEmail != null && normalizedFromAddress(email.from) === userEmail.toLowerCase(),
      // Whether that From can be believed: only with the domain's DMARC pass
      // is the mail the user's own words (Commitment.madeBy).
      senderAuthenticated: dmarcPassColumn(email).dmarcPass === true,
      listUnsubscribe: email.hasListUnsubscribe === true,
    }).catch((err) => {
      captureLlmFailure("[FIREWALL] email commitment ingestion failed", err, {
        tags: { scope: "commitment.email_ingestion" },
        extra: { userId, emailId: createdEmail.id, gmailId: email.gmailId },
      });
    });
  }

  // POC firewall: classify the email into one lane and mirror it to an
  // AttentionItem so the firewall route surfaces it. Fire-and-forget
  // so sync never blocks on the LLM. If this rejects (or the process dies
  // mid-flight) the email is persisted but has no AttentionItem — the
  // backfill sweep (backfillEmailAttentionItems, run by the scheduler) is the
  // safety net that re-judges any email left without one.
  void track(
    "sort-new-mail",
    judgeAndMirrorEmail(
      userId,
      {
        id: createdEmail.id,
        gmailId: email.gmailId,
        from: email.from,
        subject: email.subject,
        snippet: email.snippet,
        body: email.body,
        labels: email.labels,
        receivedAt: email.receivedAt,
        hasListUnsubscribe: email.hasListUnsubscribe,
        linkedInboxAccountId: options.linkedInboxAccountId ?? null,
      },
      undefined,
      undefined,
      { liveRaw: email },
    ),
  )
    .then((tier) => {
      // Actionable tiers (PUSH/QUEUE) trigger an immediate agent run so the
      // user sees a draft proposal without waiting for the cron. Debounced
      // inside the trigger to bound LLM cost.
      scheduleAgentForActionableEmail(userId, tier);
      // Attention engine v3 facts (shadow or every mail): after the v2 lane
      // is decided, never changing it. Fire-and-forget.
      startFactsAfterJudge(userId, createdEmail.id, email, tier);
      // Promotional / marketing mail (the judge's fast-path SILENT bucket) is
      // noise the user never needs to open — mark it read in Gmail so it
      // doesn't sit unread. Promotional-ONLY by product decision: QUEUE/PUSH/
      // AUTO and non-promotional SILENT keep their unread state + alerts. Gated
      // on the judge's TIER (must be SILENT) AND the SAME deterministic signal
      // the judge's fast-path uses (isClearMarketing) — without the tier gate a
      // PUSH/QUEUE email whose subject merely contains "unsubscribe" would be
      // silently marked read while ALSO firing a notification. Gmail-only by
      // construction (this is the Gmail ingest path). Fire-and-forget.
      if (tier === "SILENT" && isClearMarketing({ labels: email.labels, subject: email.subject })) {
        void markPromotionalEmailRead(userId, {
          id: createdEmail.id,
          gmailId: email.gmailId,
          linkedInboxAccountId: options.linkedInboxAccountId ?? null,
          wasUnread: !email.isRead,
        });
        // Flag-gated automation (AUTO_UNSUBSCRIBE_ENABLED, default OFF):
        // one-click ONLY — a mailto sends as the user and a link needs a
        // browser, so neither may run unattended. Same double gate as the
        // read-marking above; fire-and-forget for the same reason.
        if (autoUnsubscribeEnabled() && email.listUnsubscribeOneClick && email.listUnsubscribeUrl) {
          void autoUnsubscribePromotional(userId, email.listUnsubscribeUrl);
        }
      }
      return tier;
    })
    .catch((err): null => {
      // console first: captureError is a no-op without a Sentry DSN, so in
      // dev/self-host a classify+mirror failure would drop this email from the
      // firewall (the user silently misses it) with no trace. Static message +
      // the failure's facts only (never the error object) — the ids live in
      // the Sentry `extra` below, never interpolated into the log sink
      // (log-injection / format-string safe).
      logLlmFailure("[FIREWALL] classify+mirror failed (ids in Sentry extra)", err);
      captureLlmFailure("[FIREWALL] classify+mirror failed (ids in Sentry extra)", err, {
        tags: { scope: "poc-judge.email_sync" },
        extra: { userId, emailId: createdEmail.id, gmailId: email.gmailId },
      });
      return null;
    })
    // Coupons and higher bills: after the lane is set and rung for, so they can neither
    // delay nor change it, and the judge's suspicion of fraud is known.
    .then((tier) => {
      void track(
        "keep-from-mail",
        keepFromMail(
          userId,
          createdEmail.id,
          email,
          options.linkedInboxAccountId ?? null,
          tier !== null,
        ),
      );
      void track("mail-state-intake", startMailState(userId, createdEmail.id));
      return tier;
    })
    // Sender block (docs/design/mail-cleanup-actions.md, PR4): once the judge
    // settled (its item written, or failed), mail from a sender the user blocked
    // is moved at its provider. The block's SILENT pin already kept it from
    // ringing. A no-op with no query while SENDER_BLOCK_ENABLED is off for the
    // user; never rejects. Every provider persists here, so this is the one
    // enforcement point (a restored or re-synced row returned above).
    .then((tier) =>
      enforceSenderBlockOnArrival(
        userId,
        {
          emailId: createdEmail.id,
          providerMessageId: email.gmailId,
          from: email.from,
          labels: email.labels,
          isStarred: email.isStarred === true,
          linkedInboxAccountId: options.linkedInboxAccountId ?? null,
        },
        tier,
      ),
    );

  return { emailId: createdEmail.id, isNew: true };
}

/**
 * Auto-mark a promotional/marketing email read in Gmail. Called only for mail
 * the judge silences via the marketing fast-path, so the user's inbox isn't
 * littered with unread ads. Best-effort by contract: markAsRead already
 * updates the local `isRead` mirror and returns `{ error }` (rather than
 * throwing) when Gmail is disconnected, so neither outcome can break sync or
 * classification — but we still surface a log signal on every skip/failure so
 * a silently-never-marked inbox stays diagnosable (captureError is a no-op
 * without a Sentry DSN).
 */
async function markPromotionalEmailRead(
  userId: string,
  email: {
    id: string;
    gmailId: string;
    linkedInboxAccountId?: string | null;
    wasUnread: boolean;
  },
): Promise<void> {
  try {
    // With auto-delete on, "read" must mean the user read it: that is what keeps a mail.
    if (await promotionTidyOn(userId)) return;
    const actions = await mailActionsFor(userId, email.linkedInboxAccountId);
    const result = await actions.markAsRead(userId, email.gmailId, email.linkedInboxAccountId);
    // An unsupported provider (IMAP read surface doesn't exist yet) lands in
    // the same benign branch — the local isRead mirror is judge-side anyway.
    if ("error" in result && result.error) {
      // Gmail not connected / token expired — an expected, benign state (the
      // user simply hasn't linked Gmail). Log it but do NOT captureError: this
      // would fire on every promo email for every keyless user and bury real
      // signal. The unexpected failures (thrown below) are the ones worth Sentry.
      console.warn(`[FIREWALL] promo auto-read skipped (user ${userId}): ${result.error}`);
    } else if (email.wasUnread && mailAutoTidyOpenTo(userId)) {
      // Auto-tidy must tell this read from the user's own (mail/auto-tidy-rule.ts).
      await prisma.emailMessage.updateMany({
        where: { id: email.id, userId },
        data: { autoReadAt: new Date() },
      });
    }
  } catch (err) {
    logDbFailure("[FIREWALL] promo auto-read failed (ids in Sentry extra)", err);
    captureDbFailure("[FIREWALL] promo auto-read failed (ids in Sentry extra)", err, {
      tags: { scope: "firewall.promo_auto_read" },
      extra: { userId, emailId: email.id, gmailId: email.gmailId },
    });
  }
}

/**
 * The flag-gated automatic half of unsubscribe. executeOneClickUnsubscribe
 * never throws; failures are a warn only — list servers fail routinely, and
 * Sentry noise here would bury real signal (same rationale as the benign
 * branch of promo auto-read above).
 */
async function autoUnsubscribePromotional(userId: string, url: string): Promise<void> {
  // Capped per user, per target domain and fleet-wide (unsubscribe-quota.ts).
  // Fail closed: if the caps cannot be checked, nothing is sent.
  let quota: Awaited<ReturnType<typeof reserveAutoUnsubscribe>>;
  try {
    quota = await reserveAutoUnsubscribe(userId, url);
  } catch (err) {
    logDbFailure("[FIREWALL] auto-unsubscribe skipped: quota check failed", err);
    captureDbFailure("[FIREWALL] auto-unsubscribe skipped: quota check failed", err, {
      tags: { scope: "firewall.auto_unsubscribe_quota" },
      extra: { userId },
    });
    return;
  }
  if (!quota.ok) {
    console.warn(`[FIREWALL] auto-unsubscribe skipped: ${quota.reason}`);
    return;
  }
  const result = await executeOneClickUnsubscribe(url);
  if (!result.ok) {
    console.warn(`[FIREWALL] auto-unsubscribe failed: ${unsubscribeFailureReason(result.reason)}`);
  }
}

/**
 * Only a code-defined reason (list-unsubscribe.ts) is logged. Anything else
 * would be a transport error's message, which can quote the unsubscribe URL (a
 * per-recipient token) or the host, so only its presence is logged.
 */
function unsubscribeFailureReason(reason: string): string {
  return isKnownOneClickFailure(reason) ? reason : "request-error";
}

/** A judgeable row as SELECTed from the DB (re-judge paths): the stored
 * List-Unsubscribe targets instead of the sync-time boolean. */
export interface StoredJudgeableEmailRow extends Omit<JudgeableEmailRow, "hasListUnsubscribe"> {
  listUnsubscribeMailto: string | null;
  listUnsubscribeUrl: string | null;
}

/**
 * The ONE derivation of the judge's bulk-mail boolean from the stored
 * columns — shared by the backfill sweep and the read-path heal
 * (routes/firewall.ts) so the two re-judge paths can't drift.
 */
export function toJudgeableEmailRow(row: StoredJudgeableEmailRow): JudgeableEmailRow {
  const { listUnsubscribeMailto, listUnsubscribeUrl, ...rest } = row;
  return {
    ...rest,
    // Loose != so an undefined field (a row shape that never selected the
    // columns) reads as "no header", never as a bulk-mail signal.
    hasListUnsubscribe: listUnsubscribeMailto != null || listUnsubscribeUrl != null,
  };
}

export interface JudgeableEmailRow {
  id: string;
  gmailId: string;
  from: string;
  subject: string;
  snippet: string | null;
  body?: string | null;
  labels: string[];
  receivedAt: Date;
  /** Bulk-mail marker from sync; feeds the v2 transactional detector. */
  hasListUnsubscribe?: boolean;
  /**
   * Which linked inbox this message belongs to (null = the primary account).
   * Threaded so label mode writes to the account the message actually lives
   * in — CLAUDE.md: never assume the primary account for a Gmail action.
   */
  linkedInboxAccountId?: string | null;
  /** The provider thread id, when the caller selected it (NT0 push `threadId`). */
  threadId?: string | null;
}

/**
 * A bill clearly higher than usual (BILL_COMPARE_ENABLED) and a coupon the mail gives the
 * user (COUPON_KEEP_ENABLED), by fixed rules. Then one question to the model about a mail
 * that may hold either (VALUE_MODEL_READ_ENABLED), only for a mail that has its lane, and
 * only once the rules have written what they keep: the answer corrects it. Each is loaded
 * only while its switch is on. Never rejects.
 */
async function keepFromMail(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  accountId: string | null,
  hasLane: boolean,
): Promise<void> {
  if (billCompareOpenTo(userId)) await startBillKeep(userId, emailId, email, accountId);
  if (couponKeepOpenTo(userId)) await startCouponKeep(userId, emailId, email, accountId);
  if (hasLane && valueAskMayRun(userId)) {
    await startValueAsk(userId, emailId, email, accountId);
  }
}

/** Whose move it is (mail-state/, FOUR_STATES_ENABLED). Loaded only while on; never rejects. */
async function startMailState(userId: string, emailId: string): Promise<void> {
  if (!fourStatesOpenTo(userId)) return;
  try {
    const { noteNewMail } = await import("../mail-state/intake.js");
    await noteNewMail(userId, emailId);
  } catch (err) {
    captureDbFailure("[FIREWALL] mail state failed", err, {
      tags: { scope: "mail-state.intake" },
      extra: { userId, emailId },
    });
  }
}

async function startBillKeep(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  accountId: string | null,
): Promise<void> {
  try {
    const { keepBillFrom } = await import("../mail/kept-bills.js");
    await keepBillFrom(userId, {
      id: emailId,
      from: email.from,
      subject: email.subject,
      snippet: email.snippet,
      body: coercePlainBody(email.body || null, email.htmlBody || null),
      fromAddress: normalizedFromAddress(email.from),
      linkedInboxAccountId: accountId,
      dmarcPass: dmarcPassColumn(email).dmarcPass ?? null,
      receivedAt: email.receivedAt,
      html: email.htmlBody,
    });
  } catch (err) {
    captureDbFailure("[FIREWALL] bill keep failed", err, {
      tags: { scope: "bill.keep-load" },
      extra: { userId, emailId },
    });
  }
}

async function startCouponKeep(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  accountId: string | null,
): Promise<void> {
  try {
    const { keepCouponFrom } = await import("../mail/kept-coupons.js");
    await keepCouponFrom(userId, emailId, {
      from: email.from,
      subject: email.subject,
      body: coercePlainBody(email.body || null, email.htmlBody || null) || email.snippet,
      accountId,
      labels: email.labels,
      receivedAt: email.receivedAt,
      hasListUnsubscribe: email.hasListUnsubscribe,
      dmarcPass: dmarcPassColumn(email).dmarcPass === true,
      html: email.htmlBody,
    });
  } catch (err) {
    captureDbFailure("[FIREWALL] coupon keep failed", err, {
      tags: { scope: "coupon.keep-load" },
      extra: { userId, emailId },
    });
  }
}

async function startValueAsk(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  accountId: string | null,
): Promise<void> {
  try {
    const { queueValueAsk } = await import("../mail/value-ask-queue.js");
    queueValueAsk(userId, {
      id: emailId,
      from: email.from,
      subject: email.subject,
      snippet: email.snippet,
      body: coercePlainBody(email.body || null, email.htmlBody || null),
      html: email.htmlBody,
      labels: email.labels,
      receivedAt: email.receivedAt,
      hasListUnsubscribe: email.hasListUnsubscribe,
      fromAddress: normalizedFromAddress(email.from),
      linkedInboxAccountId: accountId,
      dmarcPass: dmarcPassColumn(email).dmarcPass ?? null,
    });
  } catch (err) {
    captureDbFailure("[FIREWALL] value ask not queued", err, {
      tags: { scope: "value-ask.load" },
      extra: { userId, emailId },
    });
  }
}

/**
 * Run the v3 facts shadow for a new mail. The module graph loads only when
 * the flag is on, so a flag-off install pays nothing. runFactsShadow never
 * throws; the catch covers a failed module load.
 */
async function startFactsShadow(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  tier: PocTier,
): Promise<void> {
  try {
    const { runFactsShadow, shadowMailFromRaw } = await import("./v3/shadow.js");
    await runFactsShadow(userId, shadowMailFromRaw(emailId, email), tier);
  } catch (err) {
    captureLlmFailure("[FIREWALL] v3 facts shadow failed", err, {
      tags: { scope: "judge-v3-shadow-load" },
      extra: { userId, emailId },
    });
  }
}

/**
 * v3 facts for a new mail, after its v2 lane is decided. A user under policy
 * v3 already got live facts inside the judge, so either path would only spend
 * a second call. V3_FACTS_ALL_MAIL (OFF by default) extracts every new mail
 * and replaces the sampled JUDGE_V3_SHADOW (OFF by default) for that user.
 */
function startFactsAfterJudge(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  tier: PocTier,
): void {
  if (isJudgeV3PolicyEnabled(userId)) return;
  if (isV3FactsAllMailEnabled(userId)) {
    void track("facts", startFactsAllMail(userId, emailId, email, tier));
  } else if (isJudgeV3ShadowEnabled(userId)) {
    void track("facts", startFactsShadow(userId, emailId, email, tier));
  }
}

/**
 * Queue a new mail for v3 facts extraction (V3_FACTS_ALL_MAIL). Like the
 * shadow, the runner's module graph loads only when the flag is on; it never
 * throws, and the catch covers a failed module load.
 */
async function startFactsAllMail(
  userId: string,
  emailId: string,
  email: GmailRawEmail,
  tier: PocTier,
): Promise<void> {
  try {
    const { enqueueFactsForNewMail } = await import("./v3/facts-all-mail.js");
    enqueueFactsForNewMail(userId, emailId, email, tier);
  } catch (err) {
    captureLlmFailure("[FIREWALL] v3 facts-all-mail failed", err, {
      tags: { scope: "judge-v3-facts-all-mail-load" },
      extra: { userId, emailId },
    });
  }
}

/**
 * Classify one stored email into a tier and mirror it to an AttentionItem.
 * Shared by the inline sync path and the backfill sweep. buildJudgeContext
 * never throws, judgeEmail falls back to keyword features when the LLM is
 * down, and a failed v3 plan falls back to the v2 lane, so the only way this
 * produces no AttentionItem is the upsert itself throwing — in which case the
 * next backfill pass retries it.
 */
export async function judgeAndMirrorEmail(
  userId: string,
  email: JudgeableEmailRow,
  credentials?: ProviderCredentials,
  language?: string | null,
  /**
   * `rejudge`: the item already exists (the stale-hash heal). See EmailUpsertOptions.
   * `liveRaw`: the message just ingested. For a user under policy v3 it feeds the
   * live facts call; without it (re-judge, backfill) v3 reads stored facts.
   */
  options: { rejudge?: boolean; liveRaw?: GmailRawEmail } = {},
): Promise<PocTier> {
  // BYOK: route this user's classify call to their own provider key when they
  // have set one (billing.ts), so per-user load never lands on the shared env
  // key. A user without a key resolves to {quotaScope, no keys}, which
  // getProviderChain falls through to the shared env provider exactly as
  // before — so this is a no-op for keyless users. Callers that judge many
  // emails for one user (the backfill sweep) pass `credentials` so the lookup
  // happens once, not per email.
  const llmCredentials = credentials ?? (await getUserLlmCredentials(userId));
  // The reason is shown as "why this was PUSH", so it follows the user's
  // notification language — the same setting the banners use. Resolved by the
  // caller when there is one (the backfill sweep judges many emails for one
  // user and must not re-read the config per email), like `credentials`.
  const reasonLanguage = language ?? (await getUserNotificationLanguage(userId));
  const judgeContext = await buildJudgeContext(userId, {
    from: email.from,
    subject: email.subject,
    excludeEmailId: email.id,
  });
  const judgement = await judgeEmail(
    {
      from: email.from,
      subject: email.subject,
      snippet: email.snippet,
      body: email.body,
      labels: email.labels,
      hasListUnsubscribe: email.hasListUnsubscribe,
      receivedAt: email.receivedAt,
      // Known only for a message just ingested; read by the judge only while
      // JUDGE_PHISHING_FLOOR is on.
      senderAuthenticated: options.liveRaw
        ? (dmarcPassColumn(options.liveRaw).dmarcPass ?? null)
        : null,
      ...(isJudgePhishingFloorEnabled() && options.liveRaw?.htmlBody !== undefined
        ? { linkHosts: mailLinkHosts(options.liveRaw) }
        : {}),
    },
    userId,
    judgeContext,
    llmCredentials,
    undefined,
    undefined,
    reasonLanguage,
  );
  // Judge heartbeat (#742). Prod path only — the eval harness calls judgeEmail
  // directly. Observability: a throw here must never skip the upsert below.
  try {
    recordJudgeSource(judgement.source);
  } catch (err) {
    logDbFailure("[JUDGE-HEALTH] recordJudgeSource failed", err);
    captureDbFailure("[JUDGE-HEALTH] recordJudgeSource failed", err, {
      tags: { scope: "judge-health.record" },
    });
  }
  // Attention engine v3 (JUDGE_V3_POLICY, for the users it covers): the lane
  // and any interrupt-budget hold are decided here, before the item is written.
  const v3 = await v3PlanFor(userId, email, judgement, llmCredentials, options);
  const written = v3?.written ?? judgement;
  const outcome = await writeJudgedItem(userId, email, written, judgeContext, options, v3);
  // A human override or an agent lane landed while the judge ran, so the write
  // was refused and their decision stands. Nothing below may run: no wake-up, no
  // push and no Gmail label for a tier that is not the one the item carries. A
  // budget slot already claimed stays spent; its bell row is hidden.
  if (outcome === "preserved") {
    if (v3?.push.kind === "deliver") {
      const { hideClaimedBellRow } = await import("./v3/push-budget-gate.js");
      await hideClaimedBellRow(userId, v3.push.notification.id);
    }
    return written.tier;
  }
  // The email just became visible on the firewall surfaces — they read
  // AttentionItem, which is written only here, post-judge. Wake every open
  // client so it refetches NOW: without this, only PUSH-tier mail produced
  // any signal after classification, and the desktop app (whose queue is
  // AttentionItem-only) waited out its 60 s poll for every other tier even
  // though the Pub/Sub → sync leg was sub-second. Best-effort by design
  // (broadcast to open sockets; no throw path).
  notifyConversationsUpdated(userId);

  // The whole point of the firewall: a PUSH tier should actually interrupt
  // you. MEETING (v2 only — v1 never emits it) notifies like PUSH: the
  // founder's 기본 모드 contract is "important mail + calendar/scheduling
  // interrupt, everything else is silent" (docs/design/tier-ontology-v2.md).
  // Best-effort: never block or fail classification on the notification.
  await ringForFirewallEmail(userId, email, written.tier, v3);

  // Label mode: mirror the decided lane back into Gmail so the classification
  // is visible in whatever client the user already reads mail in. Best-effort
  // and flag-gated — applyLaneLabel never throws, and returns "skipped" when
  // the flag is off, the account is IMAP, or the tier is the retired AUTO.
  void applyLaneLabel(
    userId,
    email.gmailId,
    written.tier,
    email.linkedInboxAccountId ?? null,
  ).catch((err) =>
    captureDbFailure("[FIREWALL] lane label failed", err, {
      tags: { scope: "firewall-label-mode" },
      extra: { userId, emailId: email.id },
    }),
  );

  return written.tier;
}

interface V3Write {
  written: PocJudgement;
  v3?: V3ItemFields;
  push: V3PushPlan;
}

/**
 * The v3 plan for a user under the policy; null for everyone else. A plan that
 * fails (a database error) falls back to the v2 lane with no v3 columns and no
 * PUSH notification, so the mail is still written and the budget is never
 * bypassed. MEETING still rings: it is not budgeted.
 */
async function v3PlanFor(
  userId: string,
  email: JudgeableEmailRow,
  judgement: PocJudgement,
  credentials: ProviderCredentials,
  options: { rejudge?: boolean; liveRaw?: GmailRawEmail },
): Promise<V3Write | null> {
  if (!isJudgeV3PolicyEnabled(userId)) return null;
  try {
    const { judgementUnderPlan, planV3Write } = await import("./v3/live-judge.js");
    const plan = await planV3Write({
      userId,
      email,
      judgement,
      rejudge: options.rejudge === true,
      liveRaw: options.liveRaw,
      credentials,
      allowPush: true,
    });
    return { written: judgementUnderPlan(judgement, plan), v3: plan.v3, push: plan.push };
  } catch (err) {
    logLlmFailure("[FIREWALL] v3 plan failed; writing the v2 lane (ids in Sentry extra)", err);
    captureLlmFailure("[FIREWALL] v3 plan failed; writing the v2 lane (ids in Sentry extra)", err, {
      tags: { scope: "judge-v3-plan" },
      extra: { userId, emailId: email.id },
    });
    const push: V3PushPlan = judgement.tier === "MEETING" ? { kind: "meeting" } : { kind: "none" };
    return { written: judgement, push };
  }
}

/**
 * Write the item. If the write throws after a budget slot was claimed, the
 * claim is released: nothing rang, and the retry (the backfill sweep) must be
 * able to claim and ring again rather than find its own bell row as a dedupe.
 */
async function writeJudgedItem(
  userId: string,
  email: JudgeableEmailRow,
  written: PocJudgement,
  judgeContext: Awaited<ReturnType<typeof buildJudgeContext>>,
  options: { rejudge?: boolean },
  v3: V3Write | null,
) {
  try {
    return await upsertAttentionForEmailJudgement(
      { userId, ...email },
      written,
      engagementKindOf(judgeContext.senderFacts),
      { rejudge: options.rejudge, v3: v3?.v3 },
    );
  } catch (err) {
    if (v3?.push.kind === "deliver") {
      const { releaseClaimedBellRow } = await import("./v3/push-budget-gate.js");
      await releaseClaimedBellRow(userId, v3.push.notification.id).catch((releaseErr) =>
        captureDbFailure("[FIREWALL] v3 release claimed bell row failed", releaseErr, {
          tags: { scope: "judge-v3-release-claim" },
          extra: { userId, emailId: email.id },
        }),
      );
    }
    throw err;
  }
}

/** The policy names a suspected phishing among its reasons, whatever the lane. */
function readAsPhishing({ v3 }: V3Write): boolean {
  return v3?.v3Decision.reasons.some(({ params }) => params.risk === "phishing_suspect") ?? false;
}

/**
 * Ring for a judged email. v2 (plan null): PUSH and MEETING through the usual
 * gates. v3: the plan already ran the gates and claimed any budget slot for a
 * PUSH, so only delivery is left; MEETING takes the usual unbudgeted path. A
 * mail read as phishing never rings for the "code" in it.
 */
async function ringForFirewallEmail(
  userId: string,
  email: JudgeableEmailRow,
  tier: PocTier,
  v3: V3Write | null,
): Promise<void> {
  try {
    if (v3 === null) {
      if (tier === "PUSH" || tier === "MEETING") await pushForFirewallEmail(userId, email, false);
      else await pushForCodeEmail(userId, email, tier, { policyUser: false, factsRead: false });
      return;
    }
    const { push } = v3;
    if (push.kind === "deliver") await deliverFirewallPush(userId, email, push.notification);
    else if (push.kind === "meeting") await pushForFirewallEmail(userId, email, true);
    else if (!readAsPhishing(v3)) {
      const factsRead = v3.v3?.v3Decision.basis === "llm";
      await pushForCodeEmail(userId, email, tier, { policyUser: true, factsRead });
    }
  } catch (err) {
    captureDbFailure("[FIREWALL] push failed", err, {
      tags: { scope: "firewall-push" },
      extra: { userId, emailId: email.id },
    });
  }
}

const BACKFILL_LOOKBACK_DAYS = 14;
const BACKFILL_LOOKBACK_MS = BACKFILL_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
// For a user under policy v3 the inline judge can run for the live facts
// deadline plus a wait for a model slot. The sweep leaves mail that young to
// the inline judge, so the two never judge (and claim a budget slot for) the
// same mail at once.
const V3_BACKFILL_MIN_AGE_MS = 5 * 60 * 1000;
const BACKFILL_SCAN_LIMIT = 200;
const BACKFILL_BATCH = 10;

/**
 * Among the BACKFILL_SCAN_LIMIT newest recent mails, those without an
 * AttentionItem: at most BACKFILL_BATCH, the oldest first so a backlog drains in
 * arrival order. The database compares the two tables, because this runs on
 * every sync tick for every user and almost always finds nothing.
 */
async function unjudgedMailIds(userId: string): Promise<string[]> {
  const cutoff = new Date(Date.now() - BACKFILL_LOOKBACK_MS);
  const oldEnough = isJudgeV3PolicyEnabled(userId)
    ? Prisma.sql`AND e."createdAt" <= ${new Date(Date.now() - V3_BACKFILL_MIN_AGE_MS)}`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT r."id"
    FROM (
      SELECT e."id", e."receivedAt" FROM "EmailMessage" e
      WHERE e."userId" = ${userId} AND e."receivedAt" >= ${cutoff} ${oldEnough}
      ORDER BY e."receivedAt" DESC
      LIMIT ${BACKFILL_SCAN_LIMIT}
    ) r
    WHERE NOT EXISTS (
      SELECT 1 FROM "AttentionItem" a
      WHERE a."userId" = ${userId} AND a."source" = 'EMAIL' AND a."sourceId" = r."id"
    )
    ORDER BY r."receivedAt" ASC
    LIMIT ${BACKFILL_BATCH}`);
  return rows.map(({ id }) => id);
}

/**
 * Re-judge recently-synced emails that have no AttentionItem.
 *
 * The inline judge (above) is fire-and-forget: a transient LLM/DB failure, or
 * a dyno killed mid-flight (free-tier sleep), strands the email — it shows in
 * the mail view but never appears in the firewall tiers, and can't even be
 * re-tiered (no row → no override target). This sweep is the durable safety
 * net. Bounded per call (BACKFILL_BATCH) so a large backlog (e.g. mail that
 * arrived while the instance slept) drains over a few scheduler ticks instead
 * of bursting the paid judge model. A no-op once caught up. Returns the count
 * re-judged.
 */
export async function backfillEmailAttentionItems(userId: string): Promise<number> {
  const unjudgedIds = await unjudgedMailIds(userId);
  if (unjudgedIds.length === 0) return 0;

  const rows = (await prisma.emailMessage.findMany({
    where: { userId, id: { in: unjudgedIds } },
    select: {
      id: true,
      gmailId: true,
      from: true,
      subject: true,
      snippet: true,
      body: true,
      labels: true,
      receivedAt: true,
      linkedInboxAccountId: true,
      listUnsubscribeMailto: true,
      listUnsubscribeUrl: true,
    },
  })) as StoredJudgeableEmailRow[];
  // Back in the scan's order; a row deleted between the two reads is skipped.
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const unjudged = unjudgedIds
    .map((id) => rowById.get(id))
    .filter((row): row is StoredJudgeableEmailRow => row !== undefined)
    .map(toJudgeableEmailRow);

  // Resolve the user's BYOK credentials once for the whole sweep — a backlog
  // can be hundreds of emails for the same user, so fetching per email would
  // be a needless query per row.
  const llmCredentials = await getUserLlmCredentials(userId);
  // Resolve once for the whole sweep, like the credentials above — this loop
  // judges many emails for one user and must not re-read the config per email.
  const reasonLanguage = await getUserNotificationLanguage(userId);

  let done = 0;
  for (const email of unjudged) {
    try {
      await judgeAndMirrorEmail(userId, email, llmCredentials, reasonLanguage);
      done++;
    } catch (err) {
      // console first: captureError is silent without a Sentry DSN, and a
      // backfill that fails every email would otherwise look like a no-op.
      // Static message + the failure's facts only; the id lives in the Sentry `extra`.
      logLlmFailure("[FIREWALL] backfill judge+mirror failed (id in Sentry extra)", err);
      captureLlmFailure("[FIREWALL] backfill judge+mirror failed (id in Sentry extra)", err, {
        tags: { scope: "email-backfill" },
        extra: { userId, emailId: email.id },
      });
    }
  }
  return done;
}
