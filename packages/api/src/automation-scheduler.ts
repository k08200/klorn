/**
 * Automation Scheduler — Executes user-configured automations
 *
 * Handles:
 * - Daily Briefing: generates and delivers at user's configured briefingTime
 * - Email Auto-Classify: periodically classifies inbox emails
 * - Calendar Auto-Sync: syncs Google Calendar every 15 minutes
 *
 * Runs every 60 seconds, checks all users with active automation configs.
 */

import type { DesktopMailToast, NotificationPresentation } from "@klorn/contract";
import { drainActionOutbox } from "./agentcore/action-outbox.js";
import { findAutoModeCandidates } from "./agentcore/auto-mode-candidates.js";
import {
  autoModeReplyFailureReporter,
  recipientFromHeader,
  runAutoModeSweep,
} from "./agentcore/auto-mode-sweep.js";
import {
  saveFollowUpTodo,
  settleFollowUpAfterFailedSend,
} from "./agentcore/auto-reply-follow-up.js";
import {
  HIDDEN_CLAIM_TYPE,
  replyLedgerKey,
  replyLedgerKeys,
} from "./agentcore/auto-reply-ledger-keys.js";
import {
  AutoReplyNotSentError,
  AutoReplyRefusedError,
  AutoReplyThreadSlotError,
  isSingleRecipient,
  sendAutoReplyViaFloor,
} from "./agentcore/auto-reply-send.js";
import { hasActiveReplyGrant } from "./agentcore/autonomy-grants.js";
import { runProactiveActions } from "./agentcore/proactive-actions.js";
import { type Consent, type ConsentQuery, consentFor } from "./agentcore/unattended-consent.js";
import { unattendedReplyBlock } from "./agentcore/unattended-reply-guards.js";
import { syncsEveryLinkedInbox } from "./billing/mail-sync-scope.js";
import { isEntitled, planHasFeature } from "./billing/stripe.js";
import { OPEN_USERS_CHECK_MS } from "./boot-stagger.js";
import {
  AUTO_REPLY_LINKED_INBOX_ENABLED,
  attentionAgingEnabled,
  checklistOpenTo,
  deviceCalendarEnabled,
  keyboardTriageEnabled,
  linkedCalendarSyncEnabled,
  MULTI_INBOX_SYNC_ENABLED,
  PROACTIVE_CHECK_INTERVAL_MS,
  SCHEDULER_CALENDAR_SYNC_INTERVAL_MS,
  SCHEDULER_CHECK_INTERVAL_MS,
  SCHEDULER_EMAIL_SYNC_INTERVAL_MS,
  SCHEDULER_RECONCILE_INTERVAL_MS,
  SCHEDULER_WATCH_RENEWAL_INTERVAL_MS,
} from "./config.js";
import { prisma } from "./db.js";
import { escapeLikePattern } from "./db-like.js";
import { withDbRetry } from "./db-retry.js";
import { currentRole, mayStartBackgroundWork } from "./handover/role.js";
import { track } from "./handover/running-work.js";
import { endIfStopping, finishAlways, isBackgroundStopped } from "./handover/stop-signal.js";
import { sweepAttentionAging } from "./judge/attention-aging.js";
import { sweepOverrideUndoSnapshots } from "./judge/attention-override.js";
import { findRungEmailIds, stampDecisionRang } from "./judge/decision-label.js";
import { sweepFallbackRejudge } from "./judge/fallback-rejudge.js";
import { FIREWALL_PUSH_RECENCY_MS } from "./judge/firewall-push.js";
import { maybeLogBesideDay } from "./judge/v3/beside-flag.js";
import { startFactsAllMailSweep } from "./judge/v3/facts-all-mail-flag.js";
import { isJudgeV3PolicyEnabled } from "./judge/v3/flags.js";
import { keptSettings } from "./kept-settings.js";
import {
  effectiveAutoReplyGuideline,
  normalizeAttentionMode,
} from "./learning/auto-reply-guideline.js";
import { captureLlmFailure, logLlmFailure } from "./llm/report-llm-failure.js";
import { autoReplyEmailWhere } from "./mail/auto-reply-scope.js";
import { sweepPromotions, TIDY_SWEEP_INTERVAL_MS } from "./mail/auto-tidy.js";
import { CODE_SWEEP_INTERVAL_MS, sweepCodeMail } from "./mail/auto-tidy-codes.js";
import { syncRecentCandidateIntakes } from "./mail/email-candidate-intake.js";
import {
  backfillEmailAttentionItems,
  checkAutoReplyRules,
  generateSmartReply,
  summarizeUnsummarizedEmails,
  syncEmails,
  syncLinkedInboxesForUser,
  syncSpamLane,
} from "./mail/email-sync.js";
import { getLinkedInboxClients, renewExpiringGmailWatches } from "./mail/gmail.js";
import { findReingestedHistoryFailClosed } from "./mail/imap-history.js";
import { imapPollOpenTo } from "./mail/imap-poll-now.js";
import { enabledImapProviderKeys } from "./mail/imap-providers.js";
import { COUPON_SWEEP_INTERVAL_MS, sweepCouponReminders } from "./mail/kept-coupons.js";
import { runProactiveDrafts } from "./mail/proactive-drafts.js";
import { startDetachedReconcile } from "./mail/reconcile-job.js";
import { retryBlockedMoves } from "./mail/sender-block-retry.js";
import { importSentHistory } from "./mail/sent-history-import.js";
import { syncSentMessages } from "./mail/sent-messages.js";
import { firstInThread } from "./mail/thread-position.js";
import {
  draftGuidelineReply,
  draftRuleReply,
  type UnattendedDraft,
} from "./mail/unattended-reply-check.js";
import { usableGoogleTokenWhere } from "./mail/usable-google-token.js";
import { announceConsentRolloutOnce } from "./notify/autonomy-notices.js";
import { notifyConversationsUpdated } from "./notify/conversations-updated.js";
import { desktopAlertTag } from "./notify/desktop-alert.js";
import { mailOpenPath } from "./notify/mail-path.js";
import { formatUrgentEmailBody, senderName } from "./notify/notification-format.js";
import { notificationCopy, URGENT_EMAIL_TITLES } from "./notify/notification-strings.js";
import { urgentLeadPush, urgentSweepItemIdsFailClosed } from "./notify/open-push-mail.js";
import { escalateUnackedPush } from "./notify/phone-escalation.js";
import { sendPushNotification } from "./notify/push.js";
import { sendQuietHoursSummaries } from "./notify/quiet-hours-summary.js";
import { sendSms } from "./notify/sms.js";
import {
  buildUrgentDedupMessage,
  latestNotifiedAt,
  NOTIFIED_LOOKBACK_MS,
  unnotifiedEmails,
  urgentDedupeKey,
} from "./notify/urgent-dedup.js";
import { autoModeSendEnabled, tierV2Enabled } from "./ops/feature-flags.js";
import { AutoReplyBlockedByOrgError } from "./org/ceilings.js";
import { effectivePlansOrOwn } from "./org/effective-tier.js";
import { maybeSyncAskCommitments } from "./pim/ask-commitments.js";
import { createDailyBriefingDelivery } from "./pim/briefing.js";
import { connectPrimaryCalendar } from "./pim/calendar-providers/dispatch.js";
import {
  readSyncTimezone,
  syncLinkedCalendars,
  syncPrimaryCalendarWindow,
} from "./pim/calendar-sync.js";
import { type MorningConfig, sendChecklistMornings } from "./pim/checklist/morning.js";
import { enqueueCoAttendance } from "./pim/coattendance/coattendance-job.js";
import { expireStaleDeviceSources } from "./pim/device-calendar/device-sources.js";
import { maybeSendDueDigest } from "./pim/due-digest.js";
import { sendFocusWindowDigests } from "./pim/focus-digest.js";
import { createProactiveCadence } from "./proactive-cadence.js";
import { captureDbFailure, logDbFailure } from "./report-db-failure.js";
import { draftReplyForEmailId } from "./routes/email-replies.js";
import { recordSchedulerTick, registerScheduler } from "./scheduler-heartbeat.js";
import { createSchedulerLease } from "./scheduler-lease.js";
import { captureError } from "./sentry.js";
import {
  localDateKey,
  localDayUtcRange,
  localMinuteOfDay,
  normalizeTimeZone,
} from "./time-zone.js";
import { openUserIds, pushNotification } from "./websocket.js";
import { withTimeout } from "./with-timeout.js";
import { newWork } from "./work-context.js";

let intervalId: ReturnType<typeof setInterval> | null = null;
let openUsersTimer: ReturnType<typeof setInterval> | null = null;
let firstRoundTimer: ReturnType<typeof setTimeout> | null = null;
/** Who had a pass before the first round. */
const checkedEarly = new Set<string>();
// Self-overlap guard: true while a tick is mid-flight. The scheduler lease is
// re-entrant for its holder (this process), so it does NOT stop the scheduler
// from overlapping ITSELF when a tick runs longer than the interval — this
// boolean does. Cleared in a finally, whatever the tick does.
let schedulerInFlight = false;

const CHECK_INTERVAL_MS = SCHEDULER_CHECK_INTERVAL_MS;
const WATCH_RENEWAL_INTERVAL_MS = SCHEDULER_WATCH_RENEWAL_INTERVAL_MS;

// Wall-clock bound on ONE user's per-tick work (calendar/email sync, etc.; the
// INBOX reconcile runs detached, see mail/reconcile-job.ts). The scheduler
// processes users serially and awaits per-user work that calls Gmail via
// googleapis with no request timeout — a single hung call
// (network partition / Google-side stall) would otherwise stall the ENTIRE tick
// until an OS-level TCP timeout, starving every later user (fleet-wide outage
// from one bad account). Bounding each user isolates that hang so the loop moves
// on. Kept well under the 60s tick interval so a timed-out user can't overrun
// into the next tick. See withTimeout: this unblocks the loop but does not
// cancel the underlying hung call (AbortController into googleapis is a
// follow-up).
const PER_USER_AUTOMATION_TIMEOUT_MS = 30_000;
const DB_HEARTBEAT_ENABLED = process.env.DB_HEARTBEAT_ENABLED === "true";
const PROACTIVE_ACTIONS_ENABLED = process.env.PROACTIVE_ACTIONS_ENABLED === "true";
const PHONE_ESCALATION_ENABLED = process.env.PHONE_ESCALATION_ENABLED === "true";

// Cross-instance mutual exclusion for the tick (scheduler-lease.ts): a row
// lease, not a session advisory lock. The advisory lock leaked behind
// Supavisor (lock and unlock on different pooled backends) and silently
// skipped ticks for hours on 2026-11-11.
const automationLease = createSchedulerLease({ name: "automation", logPrefix: "[AUTOMATION]" });

// In-memory cache to skip redundant DB queries within same process lifetime.
// Actual dedup is DB-based (survives server restarts).
const briefingSentToday = new Map<string, string>(); // userId -> date string
let lastWatchRenewalAt = 0;
let lastAttentionAgingAt = 0;
let lastOverrideUndoSweepAt = 0;
let lastAutoTidySweepAt = 0;
let lastCouponSweepAt = 0;
let lastCodeSweepAt = 0;
// Own constant on purpose: piggybacking WATCH_RENEWAL_INTERVAL_MS would let
// a Gmail-quota retune silently change the aging cadence too.
const ATTENTION_AGING_INTERVAL_MS = 60 * 60 * 1000;
// Judge fallback alarm (#1572): DB-backed, so the cadence only bounds how fast
// an outage is noticed. Own constant; mirrors JUDGE_FALLBACK_CHECK_INTERVAL_MS
// in judge-fallback-check.ts (lazy-imported, so not importable here).
const JUDGE_FALLBACK_CHECK_INTERVAL_MS = 60 * 60 * 1000;
let lastDeviceSourceExpiryAt = 0;
const DEVICE_SOURCE_EXPIRY_INTERVAL_MS = 60 * 60 * 1000;
// The first check runs this long after the process starts, not on the first
// tick: a deploy's warm-up tick stays off the extra query, and unit tests that
// drive one tick never reach the DB through it (a real $queryRaw under a
// partial prisma mock made automation-scheduler-calendar-sync flaky).
const JUDGE_FALLBACK_CHECK_BOOT_DELAY_MS = 5 * 60 * 1000;
let lastJudgeFallbackCheckAt =
  Date.now() - JUDGE_FALLBACK_CHECK_INTERVAL_MS + JUDGE_FALLBACK_CHECK_BOOT_DELAY_MS;
// Database size alarm (ops/db-size-check.ts): hourly, same boot delay and the
// same reason.
const DB_SIZE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
let lastDbSizeCheckAt = Date.now() - DB_SIZE_CHECK_INTERVAL_MS + JUDGE_FALLBACK_CHECK_BOOT_DELAY_MS;
// LLM unit-cost alert (billing/llm-unit-cost-alert.ts): once per UTC day for
// the day before, after the same boot delay. No-op while
// LLM_UNIT_ECONOMICS_ENABLED is off; the ops Notification is deduped by day,
// so a restart re-running it sends nothing twice.
let lastUnitCostCheckDay = "";
const unitCostCheckEarliestAt = Date.now() + JUDGE_FALLBACK_CHECK_BOOT_DELAY_MS;
// Once-per-user-per-UTC-day Sentry alert for the "Gmail not connected"
// per-tick skip: every tick warns to stdout only, which is how a dead
// primary token ran silently for weeks (2026-08-10 diagnosis). One alert a
// day is signal; 1440 a day is noise.
const syncSkipAlertedDay = new Map<string, string>();
// UTC date ("YYYY-MM-DD") of the last calibration snapshot run. In-memory is
// fine: the daily job upserts on (userId, dayKey), so a restart re-running it
// is idempotent.
let lastCalibrationSnapshotDate = "";
// UTC date of the last run of the weekly (Sunday) jobs. runAutomations() ticks
// every 60s, so a bare `getDay() === 0` guard fires these ~1440 times every
// Sunday; these in-memory date gates make them fire once (mirrors the
// calibration gate above).
let lastVoiceProfileDate = "";
let lastWeeklyReportDate = "";
// UTC date of the last daily-digest sweep, same tick-guard pattern.
let lastDailyDigestDate = "";
// UTC hour ("YYYY-MM-DDTHH") of the last trial-ending reminder sweep. Hourly,
// not daily: a sleeping instance may miss a day's tick, and the 48h window
// must still be hit. The sweep's WebhookEvent claim makes a re-run harmless.
let lastTrialReminderHour = "";
let lastSenderTraitDate = "";
let lastLearnedRuleDate = "";

/** DB-based check: did we already send a briefing notification today? */
export async function hasBriefingBeenSentToday(userId: string, timeZone: string): Promise<boolean> {
  const today = localDayUtcRange(new Date(), timeZone);
  const existing = await prisma.notification.findFirst({
    where: {
      userId,
      type: "briefing",
      createdAt: { gte: today.gte, lt: today.lt },
    },
  });
  return !!existing;
}

/**
 * Per-user gate: "has at least INTERVAL_MIN minutes passed since the last
 * sync for this user?" The previous `minute % 15 === 0` check silently
 * skipped a whole 15-minute window whenever the 60-second tick landed on
 * minute :01 instead of :00 (server restart, busy loop, DB pause), so
 * brand-new emails could sit unsynced for 15–29 minutes. Tracking
 * per-user timestamps removes that class of misses.
 */
const lastEmailSyncAt = new Map<string, number>();

// Moved next to the push route that shares it; re-exported for existing callers.
export { usableGoogleTokenWhere };

function isEmailSyncDue(userId: string): boolean {
  const last = lastEmailSyncAt.get(userId);
  if (!last) return true;
  return Date.now() - last >= SCHEDULER_EMAIL_SYNC_INTERVAL_MS;
}

const lastReconcileAt = new Map<string, number>();
function isReconcileDue(userId: string): boolean {
  const last = lastReconcileAt.get(userId);
  if (!last) return true;
  return Date.now() - last >= SCHEDULER_RECONCILE_INTERVAL_MS;
}

// Every tick unless PROACTIVE_CHECK_INTERVAL_MS is set wider than the tick.
const proactiveCadence = createProactiveCadence(
  PROACTIVE_CHECK_INTERVAL_MS,
  SCHEDULER_CHECK_INTERVAL_MS,
);
const lastProactiveAt = proactiveCadence.lastRunAt;

const lastCalendarSyncAt = new Map<string, number>();
function isCalendarSyncDue(userId: string): boolean {
  const last = lastCalendarSyncAt.get(userId);
  if (!last) return true;
  return Date.now() - last >= SCHEDULER_CALENDAR_SYNC_INTERVAL_MS;
}

async function notifyCandidateEmails(userId: string): Promise<void> {
  const candidateEmails = await prisma.emailMessage.findMany({
    where: {
      userId,
      syncedAt: { gte: new Date(Date.now() - 2 * 60 * 60 * 1000) },
      attachments: {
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
      },
    },
    orderBy: { receivedAt: "desc" },
    take: 5,
    select: {
      id: true,
      from: true,
      subject: true,
      summary: true,
      attachments: { select: { id: true }, take: 3 },
    },
  });

  // Batch the dedup lookup: one query for all candidate emails instead of a
  // findFirst per email (N+1). The per-email create/push below stay in the loop
  // because they are genuine per-item side effects, not a foldable query.
  const notifiedRows = await prisma.notification.findMany({
    where: {
      userId,
      type: "email",
      OR: [{ title: "Candidate materials received" }, { title: "후보자 자료 도착" }],
      sourceEmailId: { in: candidateEmails.map((e) => e.id) },
    },
    select: { sourceEmailId: true },
  });
  // sourceEmailId is nullable in the schema; drop nulls so the dedup Set is
  // Set<string> and a future null row can't silently weaken the membership test.
  const alreadyNotified = new Set(
    notifiedRows.flatMap((n) => (n.sourceEmailId ? [n.sourceEmailId] : [])),
  );

  for (const email of candidateEmails) {
    endIfStopping();
    if (alreadyNotified.has(email.id)) continue;

    const message = `${senderName(email.from)} · ${email.summary || email.subject}`;
    const notification = await prisma.notification.create({
      data: {
        userId,
        type: "email",
        title: "Candidate materials received",
        message,
        link: `/email/${email.id}`,
        sourceEmailId: email.id,
      },
      select: { id: true, createdAt: true },
    });
    pushNotification(userId, {
      id: notification.id,
      type: "email",
      title: "Candidate materials received",
      message,
      link: `/email/${email.id}`,
      createdAt: notification.createdAt.toISOString(),
    });
    sendPushNotification(
      userId,
      {
        title: "Candidate materials received",
        body: message,
        url: `/email/${email.id}`,
        notificationId: notification.id,
      },
      "email_candidate",
    ).catch((err) => {
      logDbFailure("[AUTOMATION] Candidate email push failed", err, { ids: { userId } });
      captureDbFailure("[AUTOMATION] Candidate email push failed", err, {
        tags: { scope: "automation.candidate-push", userId },
      });
    });
  }
}

/**
 * True if the scheduled briefing time has arrived or recently passed. Using
 * a small grace window prevents missed briefings when the 60-second tick
 * slips (server under load, restart, DB round-trip, etc.). We still rely on
 * DB-based dedup to avoid double-sending within the same day.
 */
export function isBriefingDue(
  briefingTime: string | null | undefined,
  timeZone: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!briefingTime) return false;
  const match = /^(\d{2}):(\d{2})$/.exec(briefingTime);
  if (!match) return false;
  const targetHour = Number(match[1]);
  const targetMinute = Number(match[2]);

  const targetMinutes = targetHour * 60 + targetMinute;
  const currentMinutes = localMinuteOfDay(now, normalizeTimeZone(timeZone));
  const delta = currentMinutes - targetMinutes;

  // Fire if we're within 60 minutes after the target. Don't fire early.
  // DB dedup (hasBriefingBeenSentToday) prevents double-sends within the window.
  return delta >= 0 && delta <= 60;
}

/**
 * Optional DB heartbeat. Keep this off on free serverless Postgres tiers:
 * Neon's free compute budget assumes scale-to-zero, and a 60s heartbeat is
 * effectively always-on. Paid deployments can enable it with
 * DB_HEARTBEAT_ENABLED=true when login latency matters more than idle cost.
 */
async function dbHeartbeat(): Promise<void> {
  if (!DB_HEARTBEAT_ENABLED) return;

  try {
    await withDbRetry(() => prisma.$queryRaw`SELECT 1`, {
      label: "scheduler.heartbeat",
      maxAttempts: 3,
    });
  } catch (err) {
    // Don't crash the scheduler on a stuck DB — the next tick will try again.
    logDbFailure("[AUTOMATION] DB heartbeat failed (will retry next tick)", err);
  }
}

// Title used both to create and to dedup the free-tier limit nudge, so the two
// stay in lockstep (a title drift would break the once-a-day guard).
const FREE_LIMIT_NUDGE_TITLE = "Daily free limit reached";
// Pro has a daily cap too (a larger one) — never promise "unlimited".
const FREE_LIMIT_NUDGE_MESSAGE =
  "You've reached today's free limit. Upgrade to Pro for a larger daily limit.";

function startOfUtcDay(): Date {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * Run each step in order; a DailyCostCapExceededError ends only that step.
 * Any other error propagates exactly as before. Returns whether the budget
 * stopped a step, so the caller can log and nudge once.
 */
export async function runBudgetedExtras(
  steps: ReadonlyArray<() => Promise<unknown>>,
): Promise<boolean> {
  let capped = false;
  for (const step of steps) {
    endIfStopping();
    try {
      await step();
    } catch (err) {
      if (!(err instanceof Error && err.name === "DailyCostCapExceededError")) throw err;
      capped = true;
    }
  }
  return capped;
}

/**
 * When a FREE user's classify cycle is stopped by the daily cost cap, drop one
 * in-app nudge per UTC day pointing at the upgrade path. No-op for entitled
 * users (paid/trial/admin) and — because isEntitled is always true then — a
 * no-op while the paywall is off. Best-effort: a failure here must never break
 * the tick, so it's caught and logged rather than propagated.
 */
export async function maybeNudgeFreeDailyLimit(
  userId: string,
  plan: string,
  role: string | undefined,
): Promise<void> {
  if (isEntitled(plan, role)) return;
  try {
    const existing = await prisma.notification.findFirst({
      where: {
        userId,
        type: "reminder",
        title: FREE_LIMIT_NUDGE_TITLE,
        createdAt: { gte: startOfUtcDay() },
      },
      select: { id: true },
    });
    if (existing) return;

    const notification = await prisma.notification.create({
      data: {
        userId,
        type: "reminder",
        title: FREE_LIMIT_NUDGE_TITLE,
        message: FREE_LIMIT_NUDGE_MESSAGE,
        link: "/settings/account-billing",
      },
    });
    pushNotification(userId, {
      id: notification.id,
      type: "reminder",
      title: FREE_LIMIT_NUDGE_TITLE,
      message: FREE_LIMIT_NUDGE_MESSAGE,
      link: "/settings/account-billing",
      createdAt: notification.createdAt.toISOString(),
    });
  } catch (err) {
    // The nudge is best-effort UX — never let it break the classify tick or
    // spam retries. Log a signal (console + Sentry) instead of swallowing.
    logDbFailure("[AUTOMATION] free-limit nudge failed", err, { ids: { userId } });
    captureDbFailure("[AUTOMATION] free-limit nudge failed", err, {
      tags: { scope: "automation.free-limit-nudge", userId },
    });
  }
}

/**
 * Detect the Prisma unique-violation used as an atomic at-most-once gate. Matches
 * the create-catch-P2002 idiom in briefing.ts / routes/webhook.ts: on P2002 the
 * create lost the race to a concurrent tick, so the loser skips its push.
 */
function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === "P2002";
}

/**
 * "Google disconnected" calendar alert — WINNER-ONLY and atomic, at most once per
 * user per local day. A `(userId, dedupeKey)` unique on Notification
 * (dedupeKey = "calendar-disconnect:<dayKey>") replaces the previous
 * findFirst-then-create (TOCTOU) so concurrent ticks can't double-create the alert
 * or double-push. The create is the gate: the P2002 loser returns null WITHOUT
 * pushing.
 */
export async function ensureCalendarDisconnectNotification(
  userId: string,
  dayKey: string,
): Promise<{ id: string; createdAt: Date } | null> {
  let notification: { id: string; createdAt: Date };
  try {
    notification = await prisma.notification.create({
      data: {
        userId,
        type: "calendar",
        dedupeKey: `calendar-disconnect:${dayKey}`,
        title: "Google disconnected",
        message: "Calendar sync stopped. Reconnect your Google account in settings.",
        link: "/settings/accounts",
      },
      select: { id: true, createdAt: true },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return null; // already alerted today → no re-push
    throw err;
  }

  pushNotification(userId, {
    id: notification.id,
    type: "calendar",
    title: "Google disconnected",
    message: "Reconnect your Google account in settings.",
    link: "/settings/accounts",
  });
  return notification;
}

/**
 * True when an unattended reply already claimed this mail: a rule or auto-mode
 * claim (`auto-reply:<gmailId>`), a claim an older version wrote under
 * `auto-mode-reply:`, or a legacy "Auto-reply sent" row from before the
 * dedupeKey. A failed send keeps its claim so nothing retries it (Gmail can
 * accept a send while the client sees an error). Both sweeps use this lookup
 * as a cheap pre-filter; the unique claim below is the real lock.
 */
export async function hasAutoReplyClaim(userId: string, gmailId: string): Promise<boolean> {
  // Index hit on (userId, dedupeKey) first — the common case for any real claim.
  const claim = await prisma.notification.findFirst({
    where: { userId, dedupeKey: { in: replyLedgerKeys(gmailId) } },
    select: { id: true },
  });
  if (claim) return true;
  // Legacy rows carry the id only inside the message, as " [<gmailId>]".
  const legacy = await prisma.notification.findFirst({
    where: {
      userId,
      type: "email",
      title: "Auto-reply sent",
      message: { contains: escapeLikePattern(`[${gmailId}]`) },
    },
    select: { id: true },
  });
  return legacy !== null;
}

/**
 * Claim the unattended-reply lock for one mail — WINNER-ONLY and atomic,
 * written BEFORE the send. The `(userId, dedupeKey)` unique
 * (dedupeKey = "auto-reply:<gmailId>", shared with auto-mode) is the
 * cross-tick, cross-path at-most-once lock: a P2002 loser (null) must never
 * send. The row stays hidden from the bell (type "claim", read) until the send
 * settles, so it never claims a success it has not had and no bell client can
 * hold a stale "pending" entry.
 */
export async function claimAutoReplyLedger(
  userId: string,
  gmailId: string,
  toAddr: string,
  ruleName: string,
  // The ContactAutonomyGrant the reply relies on, if any (epic #1844); a rule
  // naming the exact address is its own consent and stamps none.
  autonomyGrantId?: string,
): Promise<{ id: string } | null> {
  try {
    return await prisma.notification.create({
      data: {
        userId,
        type: HIDDEN_CLAIM_TYPE,
        isRead: true,
        dedupeKey: replyLedgerKey(gmailId),
        ...(autonomyGrantId ? { autonomyGrantId } : {}),
        title: "Auto-reply pending",
        message: `Auto-reply to ${toAddr} (rule: "${ruleName}") is being sent [${gmailId}]`,
      },
      select: { id: true },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return null; // another tick or path already claimed this email
    throw err;
  }
}

/**
 * Best-effort ledger rewrite used for failure records. The dedupeKey is never
 * touched, so the claim survives. A failed rewrite leaves the row claiming a
 * send that did not happen, so it is reported (captureError), not just logged.
 */
async function rewriteLedgerAsFailed(
  ledgerId: string,
  data: { title: string; message: string; type?: string; isRead?: boolean },
  scope: string,
): Promise<void> {
  try {
    await prisma.notification.update({ where: { id: ledgerId }, data });
  } catch (err) {
    logDbFailure("[AUTOMATION] failure-ledger update failed", err, { ids: { scope, ledgerId } });
    captureDbFailure("[AUTOMATION] failure-ledger update failed", err, {
      tags: { scope },
      extra: { ledgerId },
    });
  }
}

/**
 * Only `unsupported` proves nothing was sent. Any other failure — a provider
 * `{ error }` (Gmail can accept a send and still surface an error), an
 * unrecognised result — leaves delivery UNKNOWN, and the record must say so
 * rather than tell the user the reply "failed" and invite a second one.
 */
function deliveryUnknown(sendErr: unknown): boolean {
  // The organization's auto-reply ceiling refused it before anything left.
  if (sendErr instanceof AutoReplyBlockedByOrgError) return false;
  // The floor refused it (consent withdrawn, thread slot taken): nothing left.
  if (sendErr instanceof AutoReplyRefusedError) return false;
  return !(sendErr instanceof AutoReplyNotSentError && sendErr.reason === "unsupported");
}

/** Auto-mode send did not go through — rewrite the ledger as a failure record. */
export async function markAutoModeLedgerFailed(
  ledgerId: string,
  toAddr: string,
  gmailId: string,
  sendErr?: unknown,
): Promise<void> {
  // Another reply in this conversation went out in the last 24h (or it has no
  // conversation id): an expected skip, not a failure. Hidden, like a mail the
  // guards skipped before the draft; the item stays in the queue.
  if (sendErr instanceof AutoReplyThreadSlotError) {
    await rewriteLedgerAsFailed(
      ledgerId,
      {
        title: "Auto-mode reply skipped",
        message: `Auto-mode did not reply to ${toAddr}: this conversation already had an automatic reply in the last 24 hours. The mail is still in your queue [${gmailId}]`,
        type: HIDDEN_CLAIM_TYPE,
        isRead: true,
      },
      "automation.auto-mode-ledger-skipped",
    );
    return;
  }
  const unknown = deliveryUnknown(sendErr);
  await rewriteLedgerAsFailed(
    ledgerId,
    unknown
      ? {
          title: "Auto-mode reply not confirmed",
          message: `Auto-mode reply to ${toAddr} could not be confirmed — check your Sent folder before replying; the mail is still in your queue [${gmailId}]`,
        }
      : {
          title: "Auto-mode reply failed",
          message: `Auto-mode reply to ${toAddr} failed — the mail is still in your queue [${gmailId}]`,
        },
    "automation.auto-mode-ledger-failed",
  );
}

/**
 * Send an AUTO_REPLY rule's reply under an at-most-once ledger:
 *   1. claim `auto-reply:<gmailId>` (a P2002 loser never sends),
 *   2. send through the deterministic floor (mint receipt → executeToolCall
 *      re-verifies the payloadHash) — the single gated, audited path (W1). The
 *      executor resolves `email.id`'s account server-side for per-account
 *      routing,
 *   3. only after the provider ACCEPTED the send, flip the row to
 *      "Auto-reply sent", make it visible to the bell, and push.
 * A send that did not provably succeed rewrites the row as a failure record
 * with its dedupeKey kept, then rethrows to the caller's catch (logged +
 * captured). Nothing retries it: Gmail can accept a send while the client sees
 * an error, so a retry could double-reply.
 */
export async function deliverRuleAutoReply(
  userId: string,
  email: { id: string; gmailId: string; from: string; subject: string },
  replyBody: string,
  ruleName: string,
  // The consent this reply relies on (unattended-consent.ts consentFor):
  // stamped on the ledger and re-checked at the floor.
  consent: Consent,
): Promise<void> {
  const toAddr = recipientFromHeader(email.from);
  // Defence in depth — runRuleAutoReply already refused this before the LLM.
  if (!isSingleRecipient(toAddr)) {
    throw new Error("auto-reply recipient is not a single valid address");
  }
  const ledger = await claimAutoReplyLedger(
    userId,
    email.gmailId,
    toAddr,
    ruleName,
    consent.kind === "grant" ? consent.grantId : undefined,
  );
  if (!ledger) return;
  try {
    await sendAutoReplyViaFloor(
      userId,
      toAddr,
      `Re: ${email.subject}`,
      replyBody,
      email.id,
      consent,
    );
  } catch (sendErr) {
    // Another reply in this conversation went out in the last 24h: an expected
    // skip. Hidden record (the key keeps this mail from being retried), no
    // bell, nothing reported; the mail is still in the inbox.
    if (sendErr instanceof AutoReplyThreadSlotError) {
      await rewriteLedgerAsFailed(
        ledger.id,
        {
          title: "Auto-reply skipped",
          message: `Auto-reply to ${toAddr} (rule: "${ruleName}") was not sent: this conversation already had an automatic reply in the last 24 hours [${email.gmailId}]`,
          type: HIDDEN_CLAIM_TYPE,
          isRead: true,
        },
        "automation.auto-reply-ledger-skipped",
      );
      console.log(
        `[AUTOMATION] auto-reply skipped (thread-slot) — ${email.gmailId} (user ${userId})`,
      );
      return;
    }
    await rewriteLedgerAsFailed(
      ledger.id,
      deliveryUnknown(sendErr)
        ? {
            title: "Auto-reply not confirmed",
            message: `Auto-reply to ${toAddr} (rule: "${ruleName}") could not be confirmed — check your Sent folder before replying [${email.gmailId}]`,
            type: "email",
            isRead: false,
          }
        : {
            title: "Auto-reply failed",
            message: `Auto-reply to ${toAddr} (rule: "${ruleName}") was not sent — the mail is still in your inbox [${email.gmailId}]`,
            type: "email",
            isRead: false,
          },
      "automation.auto-reply-ledger-failed",
    );
    throw sendErr;
  }
  // Outside the try on purpose: the send succeeded, so a failure here must
  // never be recorded as a failed send.
  const settled = await prisma.notification.update({
    where: { id: ledger.id },
    data: {
      type: "email",
      isRead: false,
      title: "Auto-reply sent",
      message: `Auto-replied to ${toAddr} (rule: "${ruleName}") [${email.gmailId}]`,
    },
    select: { id: true, createdAt: true },
  });
  pushNotification(userId, {
    id: settled.id,
    type: "email",
    title: "Auto-reply sent",
    message: `Auto-replied to ${toAddr}`,
    createdAt: settled.createdAt.toISOString(),
  });
}

/**
 * One AUTO_REPLY rule match, in the order that spends nothing until it must:
 * recipient check (no LLM spend on a crafted From) → the shared unattended
 * guards (machine/list mail, own address, daily cap:
 * agentcore/unattended-reply-guards.ts) → draft → source-row re-check →
 * claim + send (deliverRuleAutoReply).
 *
 * The draft took real seconds, so the source row is re-checked before sending.
 * A row deleted mid-window (user trashed it, reconcile pruned it) would make
 * the executor's account resolution silently fall back to the PRIMARY client —
 * for a linked-inbox email that leaks the primary address to a sender who only
 * knows the linked one (and auto-replying to deleted mail is wrong regardless).
 */
export async function runRuleAutoReply(
  userId: string,
  email: {
    id: string;
    gmailId: string;
    from: string;
    subject: string;
    listUnsubscribeUrl?: string | null;
    listUnsubscribeMailto?: string | null;
    /** EmailMessage.dmarcPass: required so a caller cannot forget it. */
    dmarcPass: boolean | null;
    /** EmailMessage.linkedInboxAccountId (null = primary): consent is per inbox. */
    linkedInboxAccountId: string | null;
    /** EmailMessage.threadId: at most one unattended reply per thread per 24h. */
    threadId: string | null;
    /** EmailMessage.autoResponseHeaders: RFC 3834; null (not captured) refuses. */
    autoResponseHeaders: unknown;
  },
  rule: { ruleId: string; ruleName: string; namesSenderExactly: boolean },
  deps: {
    /** The checked draft (mail/unattended-reply-check.ts); only a reply is sent. */
    draftReply: () => Promise<UnattendedDraft>;
    emailStillExists: (emailRowId: string) => Promise<boolean>;
    /** unattended-consent.ts consentFor in production. */
    consent: (userId: string, query: ConsentQuery) => Promise<Consent | null>;
  },
): Promise<void> {
  if (!isSingleRecipient(recipientFromHeader(email.from))) {
    console.warn(
      `[AUTOMATION] auto-reply skipped — non-single recipient on ${email.gmailId} (user ${userId})`,
    );
    return;
  }
  const blocked = await unattendedReplyBlock(userId, email);
  if (blocked) {
    console.log(`[AUTOMATION] auto-reply skipped (${blocked}) — ${email.gmailId} (user ${userId})`);
    return;
  }
  // Same boundary as auto-mode (#678 residual): an unattended, LLM-drafted
  // reply only answers a sender the receiving server authenticated (DMARC
  // pass). A spoofed contact on a domain without enforcement gets nothing.
  if (email.dmarcPass !== true) {
    console.log(
      `[AUTOMATION] auto-reply skipped (sender-not-authenticated) — ${email.gmailId} (user ${userId})`,
    );
    return;
  }
  // Consent (epic #1844): a grant for this person on this inbox, or the rule
  // naming this exact address. A domain rule alone is not consent. Fail closed.
  let consent: Consent | null = null;
  try {
    consent = await deps.consent(userId, {
      linkedInboxAccountId: email.linkedInboxAccountId,
      recipient: recipientFromHeader(email.from),
      rule: { ruleId: rule.ruleId, namesSenderExactly: rule.namesSenderExactly },
    });
  } catch (err) {
    logDbFailure("[AUTOMATION] auto-reply consent lookup failed", err, {
      ids: { userId, gmailId: email.gmailId },
    });
  }
  if (!consent) {
    console.log(`[AUTOMATION] auto-reply skipped (no-consent) — ${email.gmailId} (user ${userId})`);
    return;
  }
  const draft = await deps.draftReply();
  // Held or empty: no promise or unsupported claim leaves unattended (rule 11).
  // The mail stays in the inbox for the user; nothing is claimed.
  if (draft.kind !== "reply") {
    const why = draft.kind === "held" ? draft.reason : "no-draft";
    console.log(`[AUTOMATION] auto-reply held (${why}) — ${email.gmailId} (user ${userId})`);
    return;
  }
  if (!(await deps.emailStillExists(email.id))) {
    console.log(
      `[AUTOMATION] auto-reply skipped — source email ${email.gmailId} was deleted mid-draft (user ${userId})`,
    );
    return;
  }
  endIfStopping();
  // Claimed, sent and noted as one: from here on a stop waits for it.
  await finishAlways(() => deliverRuleAutoReply(userId, email, draft.body, rule.ruleName, consent));
}

/**
 * Auto-MODE reply ledger entry (ontology v2 — guideline-driven unattended
 * replies, not EmailRule ones). The SAME winner-only atomic claim key as
 * claimAutoReplyLedger (`auto-reply:<gmailId>`): whichever path claims first
 * wins via the unique, so the two SEND paths are mutually exclusive per email
 * even when cycles overlap. hasAutoReplyClaim is only the cheap pre-filter.
 * Notification-free by design beyond the in-app bell: the founder contract
 * says auto mode only interrupts for PUSH/MEETING, and an auto-handled reply
 * is exactly the thing that shouldn't interrupt.
 */
export async function ensureAutoModeReplyNotification(
  userId: string,
  gmailId: string,
  toAddr: string,
  // The consent the reply relies on (epic #1844): its grant id is stamped.
  consent: Consent,
  // The reply says the user will get back to them, and their to-do is saved.
  followUp = false,
): Promise<{ id: string; createdAt: Date } | null> {
  try {
    return await prisma.notification.create({
      data: {
        userId,
        type: "email",
        dedupeKey: replyLedgerKey(gmailId),
        ...(consent.kind === "grant" ? { autonomyGrantId: consent.grantId } : {}),
        title: "Klorn replied for you",
        message: followUp
          ? `Auto-mode replied to ${toAddr} and said you will get back to them; it is in your to-dos [${gmailId}]`
          : `Auto-mode replied to ${toAddr} [${gmailId}]`,
      },
      select: { id: true, createdAt: true },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return null; // already replied to this email
    throw err;
  }
}

/**
 * Urgent-email bell notification — WINNER-ONLY and atomic. The read-based
 * marker filter (unnotifiedEmails) still does the primary per-message dedup; this
 * closes the residual concurrent-tick race on a single batch via a
 * `(userId, dedupeKey)` unique (urgentDedupeKey: "urgent:<leadGmailId>", plus the
 * row id for an IMAP lead, step B2b).
 * `dbMessage` KEEPS the trailing `[id1,id2,…]` marker so every notified id is
 * recorded for the next tick's read-back — the accumulation logic is preserved.
 * The winner returns its notification so the CALLER runs the follow-on web-push /
 * SMS side-effects; a P2002 loser returns null and the caller skips them.
 * The title follows the user's notification language; the dedupe reads match
 * every language's title (URGENT_EMAIL_TITLES).
 */
export async function ensureUrgentEmailNotification(
  userId: string,
  lead: { id: string; gmailId: string },
  dbMessage: string,
  userBody: string,
  language?: string | null,
  /** A batch of ONE mail: its N1 toast for the desktop shell, and the mail id
   *  on the row for the desktop catch-up (decision N6). */
  mail?: DesktopMailToast,
  /** A batch of ONE mail: its NT0 fields on the live frame, as the firewall push's frame. */
  presentation?: NotificationPresentation,
): Promise<{ id: string; createdAt: Date } | null> {
  const title = notificationCopy(language).urgentMailTitle;
  let notification: { id: string; createdAt: Date };
  try {
    notification = await prisma.notification.create({
      data: {
        userId,
        type: "email",
        dedupeKey: urgentDedupeKey(lead),
        title,
        message: dbMessage,
        // A batch of one opens its mail from the bell; a batch of several has
        // no single mail to open, and the bell opens the mail list.
        ...(mail ? { sourceEmailId: mail.emailId, link: mailOpenPath(mail.emailId) } : {}),
      },
      select: { id: true, createdAt: true },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return null; // another tick already notified this batch
    throw err;
  }

  pushNotification(userId, {
    id: notification.id,
    type: "email",
    title,
    message: userBody,
    createdAt: notification.createdAt.toISOString(),
    // Same interrupt as the firewall PUSH bell row (shared title + dedupe) →
    // OS banner in the desktop shell, under the Web Push gate.
    ...(await desktopAlertTag(userId, "push")),
    ...(mail ? { mail, link: mailOpenPath(mail.emailId) } : {}),
    ...(presentation ?? {}),
  });
  return notification;
}

/**
 * The device push for an urgent-mail bell row (the winner of
 * ensureUrgentEmailNotification). Native deep link only when the push is about
 * ONE mail; a batch keeps opening the briefing. No pendingActionId here (no
 * draft lookup on the sweep's hot path). `bellNotificationId` names the row,
 * so the web push's OS tag matches the one an open tab uses for it. A push
 * about one mail also carries lane PUSH and the user's language, so it offers
 * the same action buttons as the firewall ring (decision N1). The sweep rings
 * only interrupts, so PUSH is the action set even for the QUEUE mail the keyword
 * fallback left (urgentSweepItemIdsFailClosed).
 */
export function urgentMailPushPayload(input: {
  notificationId: string;
  title: string;
  body: string;
  leads: ReadonlyArray<{ id: string }>;
  attentionItemId: string | null;
  language: string | null | undefined;
  /** The one mail's NT0 fields (open-push-mail.ts urgentLeadPush); a batch has none. */
  presentation?: NotificationPresentation;
}) {
  const { notificationId, title, body, leads, attentionItemId, language, presentation } = input;
  return {
    title,
    body,
    url: "/briefing",
    attentionItemId: attentionItemId ?? undefined,
    bellNotificationId: notificationId,
    ...(leads.length === 1
      ? {
          emailId: leads[0].id,
          lane: "PUSH" as const,
          ...(language ? { language } : {}),
          ...(presentation ? { presentation } : {}),
        }
      : {}),
  };
}

/**
 * The urgent-mail sweep, run at the end of each user cycle: unread mail marked
 * URGENT, synced in the last hour, rings once as an interrupt. Throws what its
 * reads throw; the user cycle catches it like any other failure of the tick.
 */
export async function sweepUrgentEmails(config: {
  userId: string;
  notificationLanguage?: string | null;
}): Promise<void> {
  // Check for urgent unread emails — notify only for NEW urgent emails
  // Only check truly new emails (synced in last hour) to avoid re-notifying old unread emails
  // and, like the firewall push, received in its recency window: a late sync
  // or backfill that surfaces old mail does not ring it as urgent now.
  // For a user under policy v3 (JUDGE_V3_POLICY), the judge's PUSH lane
  // under the daily interrupt budget is the only email interrupt
  // (attention-engine-v3.md §3(5)); this keyword sweep would ring outside
  // the budget, so it stands down for that user.
  const keywordUrgent = isJudgeV3PolicyEnabled(config.userId)
    ? []
    : await prisma.emailMessage.findMany({
        where: {
          userId: config.userId,
          priority: "URGENT",
          isRead: false,
          syncedAt: { gte: new Date(Date.now() - 60 * 60 * 1000) },
          receivedAt: { gte: new Date(Date.now() - FIREWALL_PUSH_RECENCY_MS) },
        },
        orderBy: { receivedAt: "desc" },
        select: {
          id: true,
          gmailId: true,
          subject: true,
          from: true,
          summary: true,
          createdAt: true,
          receivedAt: true,
          linkedInboxAccountId: true,
          // NT0: a one-mail ring carries its thread, as the firewall push does.
          threadId: true,
        },
      });
  // Lane contract (tier-ontology-v2.md): the keyword priority never
  // outranks the judge's lane, so only mail whose OPEN item is PUSH rings
  // here: a safety net for PUSH mail the firewall push did not ring (its
  // bell row's [gmailId] marker dedupes below). When the judge's LLM did
  // not run (outage, spend cap, unusable key) the keyword fallback cannot
  // reach PUSH for an ordinary sender, so mail it left in QUEUE (and nobody
  // moved since) rings here too. Mail the judge has not reached yet waits
  // for the judge's own push.
  const ringItemByEmail = await urgentSweepItemIdsFailClosed(config.userId, keywordUrgent);
  const urgentEmails = keywordUrgent.filter((e) => ringItemByEmail.has(e.id));
  // Step B2b: tombstones and mail an IMAP UIDVALIDITY repair re-ingested are
  // history: rung once already, never again. Gmail rows read nothing more.
  // Fail-closed on a lookup failure (IMAP rows skipped), never thrown: the Gmail
  // alert of a mixed batch must still go out.
  const urgentHistory = await findReingestedHistoryFailClosed(
    config.userId,
    urgentEmails,
    "urgent-sweep",
  );
  const ringableUrgent = urgentEmails.filter((e) => !urgentHistory.has(e.id));

  if (ringableUrgent.length > 0) {
    // Check which urgent emails we already notified about (by gmailId in message, last 7
    // days). A row the user cleared from the bell is kept (clearedAt) and still counts.
    const recentUrgentNotifs = await prisma.notification.findMany({
      where: {
        userId: config.userId,
        type: "email",
        // Every language's title plus the legacy ones: a row written
        // before a language switch (or before the title was localized)
        // still marks its mails as notified.
        title: { in: [...URGENT_EMAIL_TITLES] },
        createdAt: { gte: new Date(Date.now() - NOTIFIED_LOOKBACK_MS) },
      },
      select: { message: true, createdAt: true },
    });
    // Only notify for urgent emails we haven't notified about yet. For an IMAP
    // id a marker counts only from the row's creation on (step B2b: a repair
    // can hand a re-keyed row's id to a new message); Gmail ids as before.
    const unmarked = unnotifiedEmails(ringableUrgent, latestNotifiedAt(recentUrgentNotifs));
    // ...and never for one that already rang (this sweep, the firewall push or a
    // quiet-hours summary): the ledger's per-mail fact, which no bell action
    // erases. A new message is a new row, with its own ledger row, and rings.
    const rung = await findRungEmailIds(
      config.userId,
      unmarked.map((e) => e.id),
    );
    const newUrgent = unmarked.filter((e) => !rung.has(e.id));
    if (rung.size > 0) {
      // Not silent: a mail skipped here is the first thing to check when a PUSH
      // mail rang nothing (the firewall gate logs its own ledger dedupe too).
      console.log(
        `[AUTOMATION] Urgent sweep skipped ${rung.size} mail that already rang for user ${config.userId}`,
      );
    }

    if (newUrgent.length > 0) {
      // User-visible body: who + what, no internal IDs.
      // DB message keeps a trailing [id1,id2,…] marker for EVERY
      // notified email so the dedup read above records all of them
      // (not just the first) and they aren't re-notified next tick.
      // Klorn's own copy follows the user's notification language;
      // the email subject/summary inside it stays as written.
      const notificationLanguage = config.notificationLanguage;
      const userBody = formatUrgentEmailBody(newUrgent, notificationLanguage);
      const dbMessage = buildUrgentDedupMessage(
        userBody,
        newUrgent.map((e) => e.gmailId),
      );

      // Atomic + winner-only (dedupeKey = urgentDedupeKey(lead)): the
      // read-based marker filter above is the primary per-message
      // dedup; this closes the residual concurrent-tick race on one batch so
      // the bell + web-push + SMS fire at most once. A P2002 loser returns
      // null and we skip ALL follow-on side-effects below.
      // A push about ONE mail says what every surface says about it
      // (decision N1 + NC1 reason line): the live frame, the device
      // push, Telegram. A batch keeps the digest.
      const leadPush =
        newUrgent.length === 1
          ? await urgentLeadPush(config.userId, newUrgent[0], notificationLanguage ?? "en")
          : null;
      const leadContent = leadPush?.content ?? null;
      const notification = await ensureUrgentEmailNotification(
        config.userId,
        newUrgent[0],
        dbMessage,
        userBody,
        notificationLanguage,
        leadContent ? { emailId: newUrgent[0].id, ...leadContent } : undefined,
        leadPush?.presentation,
      );

      // WINNER-ONLY: a concurrent tick lost the create (null) and must NOT
      // re-fire the web-push / SMS side-effects for the same batch.
      if (notification) {
        // The lead's open item (read with the lane above). Lets the
        // Telegram channel attach tier-override buttons.
        const attentionItemId = ringItemByEmail.get(newUrgent[0].id) ?? null;

        sendPushNotification(
          config.userId,
          urgentMailPushPayload({
            notificationId: notification.id,
            title: leadContent?.title ?? notificationCopy(notificationLanguage).urgentMailTitle,
            body: leadContent?.body ?? userBody,
            leads: newUrgent,
            attentionItemId,
            language: notificationLanguage,
            presentation: leadPush?.presentation,
          }),
          "email_urgent",
          // The urgent keyword sweep: an interrupt caller (push-bucket.ts).
          { bucket: "interrupt" },
          // Unawaited (don't block the tick) but guarded: an
          // unhandled rejection from the push internals would
          // otherwise crash the single dyno. Matches the candidate
          // push path above.
        )
          // A ring past every hold gate is recorded on each named
          // mail's ledger row (IP24; stampDecisionRang never throws).
          .then((summary) =>
            summary.dispatchedAt
              ? stampDecisionRang(
                  config.userId,
                  newUrgent.map((e) => e.id),
                  summary.dispatchedAt,
                )
              : undefined,
          )
          .catch((err) => {
            logDbFailure("[AUTOMATION] Urgent email push failed", err, {
              ids: { userId: config.userId },
            });
            captureDbFailure("[AUTOMATION] Urgent email push failed", err, {
              tags: { scope: "automation.urgent-push", userId: config.userId },
            });
          });

        // Admin-only SMS escalation. Gated inside sendSms (admin +
        // phone + daily cap). Best-effort: never throws, never
        // blocks the scheduler. Body covers the first urgent email;
        // if many landed at once the user still gets the bell + push
        // for the rest via the existing notification record.
        const lead = newUrgent[0];
        const smsBody = `Urgent: ${lead.subject || "(no subject)"} — from ${senderName(lead.from)}`;
        sendSms(config.userId, smsBody).catch((err) => {
          logDbFailure("[AUTOMATION] Urgent email SMS failed", err, {
            ids: { userId: config.userId },
          });
          captureDbFailure("[AUTOMATION] Urgent email SMS failed", err, {
            tags: { scope: "automation.urgent-sms", userId: config.userId },
          });
        });
      }
    }
  }
}

async function runAutomations() {
  recordSchedulerTick("automation");
  // Skip if this process is still running the previous tick (see schedulerInFlight).
  if (schedulerInFlight) return;
  schedulerInFlight = true;
  try {
    await dbHeartbeat();
    // Cross-instance mutual exclusion. If another instance holds the lease,
    // skip this tick entirely — prevents duplicate briefings, sync, and pushes
    // while two instances overlap (a zero-downtime deploy). The lease logs a
    // skipped tick itself (rate-limited), so a long run of them is never silent.
    await automationLease.runExclusive(runAutomationTick);
  } catch (err) {
    // The tick catches its own errors; this keeps anything that escapes from
    // becoming an unhandled rejection of the interval callback.
    logDbFailure("[AUTOMATION] Scheduler tick failed", err, { level: "error" });
    captureDbFailure("[AUTOMATION] Scheduler tick failed", err, {
      tags: { scope: "automation.scheduler" },
    });
  } finally {
    schedulerInFlight = false;
  }
}

/**
 * One pass over the users who have something to do in the background, or over
 * `only` of them: mail, calendar, summaries. Returns every user seen, or null
 * when a hand-over ended the pass.
 */
async function runUserCycles(only?: string[]): Promise<Set<string> | null> {
  const BATCH_SIZE = 100;
  let cursor: string | undefined;
  // Every active userId seen across ALL batches this run. Used after the loop
  // to prune the per-user dedup Maps so they don't grow unbounded with users
  // who were later deleted/disabled (accumulate-then-prune, never per-batch —
  // a per-batch prune would evict users paginated into other batches).
  const activeUserIds = new Set<string>();
  const mornings: MorningConfig[] = [];

  for (;;) {
    const after = cursor;
    const read = () =>
      prisma.automationConfig.findMany({
        where: {
          ...(only ? { userId: { in: only } } : {}),
          OR: [
            { dailyBriefing: true },
            { emailAutoClassify: true },
            { autonomousAgent: true },
            { phoneEscalationEnabled: true },
            // A user who enabled ONLY proactive actions still needs a tick.
            { proactiveActions: true },
            // Auto-mode users need the sweep even with everything else off.
            { attentionMode: "AUTO" },
            // Focus-window users need the block-end digest sweep.
            { focusWindowEnabled: true },
          ],
        },
        take: BATCH_SIZE,
        skip: after ? 1 : 0,
        cursor: after ? { userId: after } : undefined,
        orderBy: { userId: "asc" },
      });
    const configs = only ? await read() : await keptSettings(`automation:${after ?? ""}`, read);
    if (configs.length === 0) break;

    // Fetch user plans for feature gating
    const configUserIds = configs.map((c) => c.userId);
    for (const id of configUserIds) activeUserIds.add(id);
    const automationUsers = await prisma.user.findMany({
      where: { id: { in: configUserIds } },
      select: { id: true, plan: true, role: true },
    });
    // Keep role alongside plan so planHasFeature's ADMIN bypass works here too
    // — without it, an ADMIN on a FREE plan would have background jobs
    // silently suppressed once the paywall locks FREE.
    // A Klorn Teams seat counts (org/effective-tier.ts): one batch lookup per
    // batch, none while TEAMS_ENABLED is off. Every gate below reads this map.
    const plans = await effectivePlansOrOwn(automationUsers);
    const automationPlanMap = new Map(
      automationUsers.map((u) => [u.id, { plan: plans.get(u.id) ?? "FREE", role: u.role }]),
    );

    // Pre-fetch which users have a usable Google token. Abandoned signups
    // never OAuth-connect, and a dead token (no refresh token, access token
    // expired) can never sync again until the user reconnects; trying either
    // on every tick is wasted DB+OAuth lookups and log noise. One query per
    // batch beats N per-user roundtrips.
    const googleTokens = await prisma.userToken.findMany({
      where: usableGoogleTokenWhere(configUserIds, new Date()),
      select: { userId: true },
    });
    const googleConnectedUserIds = new Set(googleTokens.map((t) => t.userId));
    // Users with a linked Google inbox, for the linked-only sync below (users
    // WITHOUT a primary token). One query per batch, and none while linked
    // sync is dark.
    const linkedGoogleRows = MULTI_INBOX_SYNC_ENABLED
      ? await prisma.linkedInboxAccount.findMany({
          where: { userId: { in: configUserIds }, provider: "GOOGLE" },
          select: { userId: true },
        })
      : [];
    const linkedGoogleUserIds = new Set(linkedGoogleRows.map((r) => r.userId));

    // Users with an IMAP mailbox, for the summaries of those WITHOUT a primary
    // token (the poll itself is mail/imap-scheduler.ts). One query per batch.
    const imapRows = await prisma.linkedInboxAccount.findMany({
      where: { userId: { in: configUserIds }, provider: { in: enabledImapProviderKeys() } },
      select: { userId: true, provider: true },
    });
    const imapUserIds = new Set(
      imapRows.filter((r) => imapPollOpenTo(r.userId, r.provider)).map((r) => r.userId),
    );

    for (const config of configs) {
      if (!checklistOpenTo(config.userId)) continue;
      const user = automationPlanMap.get(config.userId);
      mornings.push({
        ...config,
        // effective-tier: resolved (automationPlanMap holds effectivePlansOrOwn)
        briefingOnPlan: planHasFeature(user?.plan ?? "FREE", "daily_briefing", user?.role),
      });
    }

    const ctx: UserCycleContext = {
      automationPlanMap,
      googleConnectedUserIds,
      linkedGoogleUserIds,
      imapUserIds,
    };

    for (const config of configs) {
      // A hand-over waits for this tick: leave the rest to the next process.
      if (!mayStartBackgroundWork()) return null;
      // Bound each user's per-tick work by wall-clock time. One hung Gmail
      // call (no request timeout in googleapis) would otherwise block every
      // later user in this serial loop until an OS-level TCP timeout — a
      // fleet-wide stall from a single bad account. On timeout/throw we log a
      // signal (console + Sentry) and CONTINUE to the next user. The NORMAL
      // fast path is unchanged: runUserCycle resolves well under the bound.
      // runUserCycle already isolates each sub-step (briefing/calendar/email)
      // in its own try/catch, so this wrapper only catches a top-level hang or
      // an unexpected escape — never double-logs a benign per-step error.
      const progress: UserCycleProgress = { step: "start" };
      try {
        await withTimeout(
          // Counted on its own: the timeout stops the wait, not the work.
          track("user-cycle", runUserCycle(config, ctx, progress)),
          PER_USER_AUTOMATION_TIMEOUT_MS,
          config.userId,
        );
      } catch (err) {
        // Ended by a stop: this user and the rest are the next process's.
        if (isBackgroundStopped(err)) return null;
        logLlmFailure("[scheduler] user cycle skipped (timeout or error)", err, {
          ids: { userId: config.userId, step: progress.step },
        });
        captureLlmFailure("[scheduler] user cycle skipped (timeout or error)", err, {
          tags: { scope: "scheduler.user-cycle", step: progress.step },
          extra: { userId: config.userId },
        });
      }
    }
    if (configs.length < BATCH_SIZE) break;
    cursor = configs[configs.length - 1].userId;
  }

  // The checklist's morning line (CHECKLIST_ENABLED, OFF by default: no query). One
  // query for everybody, and none outside their mornings. Detached; never rejects.
  if (!only) void track("checklist-morning", sendChecklistMornings(mornings));
  return activeUserIds;
}

/**
 * Between the start and the first round (boot-stagger.ts): snoozed mail that is
 * due, and one pass for each user who has Klorn open and has had none yet.
 */
async function runForOpenUsers(): Promise<void> {
  if (schedulerInFlight) return;
  schedulerInFlight = true;
  try {
    await automationLease.runExclusive(async () => {
      await resurrectSnoozedItems();
      const open = openUserIds().filter((id) => !checkedEarly.has(id));
      if (open.length === 0) return;
      for (const id of open) checkedEarly.add(id);
      await runUserCycles(open);
    });
  } catch (err) {
    logDbFailure("[AUTOMATION] check before the first round failed", err, { level: "error" });
    captureDbFailure("[AUTOMATION] check before the first round failed", err, {
      tags: { scope: "automation.open-users" },
    });
  } finally {
    schedulerInFlight = false;
  }
}

/** One scheduler tick's work. Runs only while this process holds the lease. */
async function runAutomationTick(): Promise<void> {
  try {
    // Drain the action-execution outbox first: retry transient failures from
    // the inline approve fast-path and reclaim rows orphaned by a crash.
    // Cheap (one indexed query for due rows) and runs under the scheduler
    // lease, so no duplicate execution across dynos. A no-op when empty.
    // Awaited so the drain finishes INSIDE the scheduler lease — otherwise a
    // fire-and-forget drain can outlive the lease and run concurrently with the
    // next tick's drain, double-executing approved actions.
    try {
      const { completed, retried, dead, reclaimed } = await drainActionOutbox();
      if (completed + retried + dead + reclaimed > 0) {
        console.log(
          `[OUTBOX] drain: ${completed} completed, ${retried} retried, ${dead} dead, ${reclaimed} reclaimed`,
        );
      }
    } catch (err) {
      // Escalate: a systemic outbox failure must not look like a routine
      // skipped tick. Contained so the rest of the tick runs.
      logDbFailure("[OUTBOX] drain errored", err, { level: "error" });
      captureDbFailure("[OUTBOX] drain errored", err, {
        tags: { scope: "automation.outbox-drain" },
      });
    }

    // Attention aging (flag-gated, hourly): resolve items the user already
    // acted on elsewhere + age out low-stakes lanes. See judge/attention-aging.
    if (
      attentionAgingEnabled() &&
      Date.now() - lastAttentionAgingAt >= ATTENTION_AGING_INTERVAL_MS
    ) {
      lastAttentionAgingAt = Date.now();
      void track(
        "sweep-attention-aging",
        sweepAttentionAging()
          .then(({ resolvedActed, resolvedAged }) => {
            if (resolvedActed + resolvedAged > 0) {
              console.log(`[ATTENTION-AGING] resolved acted=${resolvedActed} aged=${resolvedAged}`);
            }
          })
          .catch((err) => {
            logDbFailure("[ATTENTION-AGING] sweep errored", err);
            captureDbFailure("[ATTENTION-AGING] sweep errored", err, {
              tags: { scope: "automation.attention-aging" },
            });
          }),
      );
    }

    // Override-undo snapshots (KEYBOARD_TRIAGE, hourly): drop the ones older
    // than a day. Dark while the flag is off, like everything else it gates.
    if (
      keyboardTriageEnabled() &&
      Date.now() - lastOverrideUndoSweepAt >= ATTENTION_AGING_INTERVAL_MS
    ) {
      lastOverrideUndoSweepAt = Date.now();
      void track(
        "sweep-override-undo-snapshots",
        sweepOverrideUndoSnapshots().catch((err) => {
          logDbFailure("[OVERRIDE-UNDO] snapshot sweep errored", err);
          captureDbFailure("[OVERRIDE-UNDO] snapshot sweep errored", err, {
            tags: { scope: "automation.override-undo-sweep" },
          });
        }),
      );
    }

    // Sender block (PR4): moves a block could not make when the mail arrived
    // (provider down, rate limited, a restart mid-move) are retried here, at
    // most a few per tick, each claimed so no two ticks move one mail. Awaited
    // inside the lease. No query at all while SENDER_BLOCK_ENABLED is off; never
    // rejects.
    const blockRetries = await retryBlockedMoves();
    if (blockRetries > 0) console.log(`[SENDER-BLOCK] retried moves=${blockRetries}`);

    // Auto-tidy (mail/auto-tidy.ts, mail/auto-tidy-codes.ts): moves clear
    // promotions and expired code mail to Trash for users who turned it on. No
    // query at all while MAIL_AUTO_TIDY_ENABLED is off; detached, never rejects.
    if (Date.now() - lastAutoTidySweepAt >= TIDY_SWEEP_INTERVAL_MS) {
      lastAutoTidySweepAt = Date.now();
      void track("auto-tidy", sweepPromotions());
    }
    if (Date.now() - lastCodeSweepAt >= CODE_SWEEP_INTERVAL_MS) {
      lastCodeSweepAt = Date.now();
      void track("auto-tidy-codes", sweepCodeMail());
    }

    // Coupons kept from mail (mail/kept-coupons.ts): one reminder before the last
    // day. No query while COUPON_KEEP_ENABLED is off; detached, never rejects.
    if (Date.now() - lastCouponSweepAt >= COUPON_SWEEP_INTERVAL_MS) {
      lastCouponSweepAt = Date.now();
      void track("coupon-reminders", sweepCouponReminders());
    }

    // --- Hourly: device calendar sources no device refreshes any more (C6, P4) ---
    // A Mac wiped, uninstalled or left offline stops sending snapshots; its source
    // and rows go after DEVICE_SOURCE_EXPIRY_DAYS, through the same unlink as a
    // switch-off. One read of the DEVICE accounts per hour; no index serves it, and the table
    // holds one row per linked calendar, so it is a short scan.
    // Only while DEVICE_CALENDAR_ENABLED is on (rows are hidden while it is off;
    // a flip back on sweeps what went stale meanwhile within the hour).
    if (
      deviceCalendarEnabled() &&
      Date.now() - lastDeviceSourceExpiryAt >= DEVICE_SOURCE_EXPIRY_INTERVAL_MS
    ) {
      lastDeviceSourceExpiryAt = Date.now();
      void track(
        "expire-stale-device-sources",
        expireStaleDeviceSources(new Date())
          .then((removed) => {
            if (removed > 0) console.log(`[CALENDAR] expired device calendar sources=${removed}`);
          })
          .catch((err) => {
            logDbFailure("[CALENDAR] device source expiry errored", err);
            captureDbFailure("[CALENDAR] device source expiry errored", err, {
              tags: { scope: "automation.device-source-expiry" },
            });
          }),
      );
    }

    // --- Hourly: judge fallback alarm (#1572) ---
    // Reads the last 24 h of judged-by sources from AttentionItem (one
    // aggregate query) and raises a deduped ops Notification when the LLM
    // judge has been falling back to keywords. Runs under the scheduler lease;
    // the per-tick "automation" heartbeat above covers its liveness.
    if (Date.now() - lastJudgeFallbackCheckAt >= JUDGE_FALLBACK_CHECK_INTERVAL_MS) {
      lastJudgeFallbackCheckAt = Date.now();
      void track(
        "judge-fallback-check",
        import("./judge/judge-fallback-check.js")
          .then(({ runJudgeFallbackCheck }) => runJudgeFallbackCheck())
          .catch((err) => {
            logDbFailure("[AUTOMATION] Judge fallback check failed", err);
            captureDbFailure("[AUTOMATION] Judge fallback check failed", err, {
              tags: { scope: "automation.judge-fallback-check" },
            });
          }),
      );
    }

    // --- Hourly: database size alarm ---
    // One pg_database_size() read against DB_SIZE_LIMIT_MB; a deduped ops
    // Notification from 80%, Sentry from 90% (the plan goes read-only at 100%).
    if (Date.now() - lastDbSizeCheckAt >= DB_SIZE_CHECK_INTERVAL_MS) {
      lastDbSizeCheckAt = Date.now();
      void track(
        "db-size-check",
        import("./ops/db-size-check.js")
          .then(({ runDbSizeCheck }) => runDbSizeCheck())
          .catch((err) => {
            logDbFailure("[AUTOMATION] Database size check failed", err);
            captureDbFailure("[AUTOMATION] Database size check failed", err, {
              tags: { scope: "automation.db-size-check" },
            });
          }),
      );
    }

    // --- Daily: LLM unit-cost alert (flagged, see above) ---
    const unitCostDay = new Date().toISOString().slice(0, 10);
    if (unitCostDay !== lastUnitCostCheckDay && Date.now() >= unitCostCheckEarliestAt) {
      lastUnitCostCheckDay = unitCostDay;
      void track(
        "llm-unit-cost-alert",
        import("./billing/llm-unit-cost-alert.js")
          .then(({ runUnitCostAlertCheck }) => runUnitCostAlertCheck())
          .catch((err) => {
            logDbFailure("[AUTOMATION] LLM unit-cost check failed", err);
            captureDbFailure("[AUTOMATION] LLM unit-cost check failed", err, {
              tags: { scope: "automation.llm-unit-cost-check" },
            });
          }),
      );
    }

    // Gmail watch renewal runs once per hour regardless of configs.
    // It is a no-op when GMAIL_PUBSUB_TOPIC is unset or no watches are due.
    if (Date.now() - lastWatchRenewalAt >= WATCH_RENEWAL_INTERVAL_MS) {
      lastWatchRenewalAt = Date.now();
      void track(
        "renew-expiring-gmail-watches",
        renewExpiringGmailWatches()
          .then(({ renewed, failed }) => {
            if (renewed + failed > 0) {
              console.log(`[GMAIL-WATCH] Renewal: ${renewed} renewed, ${failed} failed`);
            }
          })
          .catch((err) => {
            logDbFailure("[GMAIL-WATCH] Renewal sweep errored", err);
            captureDbFailure("[GMAIL-WATCH] Renewal sweep errored", err, {
              tags: { scope: "automation.gmail-watch-renewal" },
            });
          }),
      );
    }

    const activeUserIds = await runUserCycles();
    if (!activeUserIds) return;
    endIfStopping();

    // Reclaim per-user dedup Map entries for users no longer in any automation
    // config (deleted/disabled). Pruned once against the full active set so a
    // user paginated into another batch is never wrongly evicted.
    for (const map of [
      briefingSentToday,
      lastEmailSyncAt,
      lastReconcileAt,
      lastCalendarSyncAt,
      lastProactiveAt,
    ]) {
      for (const userId of map.keys()) {
        if (!activeUserIds.has(userId)) map.delete(userId);
      }
    }

    // Gate the once-per-day / once-per-week jobs below so they fire once, not on
    // every 60s tick. In-memory is fine: a restart re-running an idempotent job
    // the same day is harmless.
    // --- Focus window: release one digest when a calendar block ends ---
    try {
      await sendFocusWindowDigests();
    } catch (err) {
      logDbFailure("[SCHEDULER] focus digest sweep failed", err);
    }

    // --- Quiet hours: ring held urgent mail once when the window ends ---
    // Idempotent per user per window (claim row), so a restart or a second
    // worker never rings twice. PUSH_QUIET_HOLD_DISABLED=true turns it off.
    try {
      await sendQuietHoursSummaries();
    } catch (err) {
      logDbFailure("[SCHEDULER] quiet-hours summary sweep failed", err);
    }

    endIfStopping();
    const todayUtc = new Date().toISOString().slice(0, 10);
    const isSunday = new Date().getDay() === 0;

    // --- Daily: digest of what was filed out of the way ---
    // Once per UTC day. The sweep is itself idempotent (Note dayKey), so this
    // guard is only about not re-running the query set on every tick.
    if (lastDailyDigestDate !== todayUtc) {
      lastDailyDigestDate = todayUtc;
      void track(
        "daily-digest",
        import("./pim/daily-digest.js")
          .then(({ sendDailyDigests }) => sendDailyDigests())
          .catch((err) => {
            logDbFailure("[AUTOMATION] Daily digest failed", err, { level: "error" });
          }),
      );
    }

    // --- Hourly: trial-ending reminder mail (paid-launch B5) ---
    // Paddle sends no reminder for a 7-day trial (billing/trial-lifecycle.ts).
    const hourUtc = new Date().toISOString().slice(0, 13);
    if (lastTrialReminderHour !== hourUtc) {
      lastTrialReminderHour = hourUtc;
      void track(
        "trial-lifecycle",
        import("./billing/trial-lifecycle.js")
          .then(({ sendTrialEndingReminders }) => sendTrialEndingReminders())
          .then((tally) => {
            // Counts only (no ids, no addresses): a trace of runs that did something.
            if (tally.sent > 0 || tally.errors > 0) {
              console.log("[AUTOMATION] trial-ending reminders", tally);
            }
          })
          .catch((err) => {
            logDbFailure("[AUTOMATION] Trial-ending reminders failed", err, { level: "error" });
            captureDbFailure("[AUTOMATION] Trial-ending reminders failed", err, {
              tags: { scope: "automation.trial-ending" },
            });
          }),
      );
    }

    // --- Weekly: Signal report (Monday only) ---
    // Measured last-7-days numbers per active user (no LLM). Idempotent per
    // ISO week via the Note (userId, dayKey) unique key, so the in-memory
    // date gate is just a cheap same-day re-run guard.
    const isMonday = new Date().getDay() === 1;
    if (isMonday && lastWeeklyReportDate !== todayUtc) {
      lastWeeklyReportDate = todayUtc;
      void track(
        "weekly-report",
        import("./pim/weekly-report.js")
          .then(({ sendWeeklySignalReports }) => sendWeeklySignalReports())
          .catch((err) => {
            logDbFailure("[AUTOMATION] Weekly signal report failed", err, { level: "error" });
            captureDbFailure("[AUTOMATION] Weekly signal report failed", err, {
              tags: { scope: "automation.weekly-report" },
            });
          }),
      );
    }

    // --- Weekly: Voice Profile Extraction (Sunday only) ---
    // Runs once per week for all users with Google connected. Each user is
    // skipped automatically if their profile was updated within the last 7 days.
    if (isSunday && lastVoiceProfileDate !== todayUtc) {
      lastVoiceProfileDate = todayUtc;
      void track(
        "voice-profile-extractor",
        import("./learning/voice-profile-extractor.js")
          .then(({ extractVoiceProfilesForAllUsers }) => extractVoiceProfilesForAllUsers())
          .catch((err) => {
            logLlmFailure("[AUTOMATION] Voice profile extraction failed", err, { level: "error" });
            captureLlmFailure("[AUTOMATION] Voice profile extraction failed", err, {
              tags: { scope: "automation.voice-profile" },
            });
          }),
      );
    }

    // --- Weekly: Sender Trait Extraction (Sunday only) ---
    // Off-hot-path per-user extraction of relationship/recurring_intent facts
    // (consumed by the judge only behind the SENDER_TRAITS_IN_JUDGE flag).
    if (isSunday && lastSenderTraitDate !== todayUtc) {
      lastSenderTraitDate = todayUtc;
      void track(
        "sender-trait-extractor",
        import("./learning/sender-trait-extractor.js")
          .then(({ extractSenderTraitsForAllUsers }) => extractSenderTraitsForAllUsers())
          .catch((err) => {
            logLlmFailure("[AUTOMATION] Sender trait extraction failed", err, { level: "error" });
            captureLlmFailure("[AUTOMATION] Sender trait extraction failed", err, {
              tags: { scope: "automation.sender-traits" },
            });
          }),
      );
    }

    // --- Weekly: Learned-rule recompute (Sunday only) ---
    // Mine each user's repeated manual overrides into generalising rules
    // (learned-rule-store.ts). Rules are written OPEN (advisory) — the
    // classifier reads only APPLIED rules, so this never changes classification.
    if (isSunday && lastLearnedRuleDate !== todayUtc) {
      lastLearnedRuleDate = todayUtc;
      void track(
        "learned-rule-store",
        import("./learning/learned-rule-store.js")
          .then(({ recomputeLearnedRulesForAllUsers }) => recomputeLearnedRulesForAllUsers())
          .catch((err) => {
            logDbFailure("[AUTOMATION] Learned-rule recompute failed", err, { level: "error" });
            captureDbFailure("[AUTOMATION] Learned-rule recompute failed", err, {
              tags: { scope: "automation.learned-rules" },
            });
          }),
      );
    }

    // --- Daily: calibration snapshot ---
    // Persists per-user classification-quality KPIs (override rate, judge
    // source mix incl. keyword-fallback demotion, drift) as one
    // CalibrationSnapshot row per UTC day, so /api/admin/calibration can
    // trend the product KPI instead of waiting for a manual CLI run.
    if (lastCalibrationSnapshotDate !== todayUtc) {
      lastCalibrationSnapshotDate = todayUtc;
      const snapshots = import("./judge/calibration-snapshot.js")
        .then(({ runDailyCalibrationSnapshots }) => runDailyCalibrationSnapshots())
        .catch((err) => {
          logDbFailure("[AUTOMATION] Calibration snapshot failed", err);
          captureDbFailure("[AUTOMATION] Calibration snapshot failed", err, {
            tags: { scope: "automation.calibration-snapshot" },
          });
        });
      void track("calibration-snapshot", snapshots);
      // --- Daily: ontology write-side proposals ---
      // Turn the same override ledger into advisory threshold-change proposals
      // (the read/write ontology's write side). Best-effort: never throws, never
      // mutates the classifier — proposals are applied by a human via a code PR.
      // It reads the whole ledger, so a start later in the day does not repeat it.
      void track(
        "ontology-proposals-store",
        Promise.all([import("./learning/ontology-proposals-store.js"), snapshots])
          .then(([{ recomputeOntologyProposalsSafe }, run]) =>
            run?.dayCounted ? undefined : recomputeOntologyProposalsSafe(),
          )
          .catch((err) => {
            logDbFailure("[AUTOMATION] Ontology proposal recompute failed", err);
            captureDbFailure("[AUTOMATION] Ontology proposal recompute failed", err, {
              tags: { scope: "automation.ontology-proposals" },
            });
          }),
      );

      // --- Daily: judge-health heartbeat ---
      // computeHealth() alone can't tell "no drift" from "the tripwire's feed
      // died" — both leave its rolling window frozen and reading as healthy.
      // This is the canary of the canary (#742): alarms if NO judge decision
      // has been recorded fleet-wide (per dyno) within the max-silence window.
      void track(
        "judge-health",
        import("./judge/judge-health.js")
          .then(({ runJudgeHeartbeatCheck }) => runJudgeHeartbeatCheck())
          .catch((err) => {
            logDbFailure("[AUTOMATION] Judge heartbeat check failed", err);
            captureDbFailure("[AUTOMATION] Judge heartbeat check failed", err, {
              tags: { scope: "automation.judge-heartbeat" },
            });
          }),
      );
    }

    // --- Every tick: Resurrect snoozed AttentionItems whose snooze has expired ---
    await resurrectSnoozedItems().catch((err) => {
      logDbFailure("[AUTOMATION] Snooze resurrection failed", err);
      captureDbFailure("[AUTOMATION] Snooze resurrection failed", err, {
        tags: { scope: "automation.snooze-resurrection" },
      });
    });
  } catch (err) {
    logDbFailure("[AUTOMATION] Scheduler error", err, { level: "error" });
    captureDbFailure("[AUTOMATION] Scheduler error", err, {
      tags: { scope: "automation.scheduler" },
    });
  }
}

// The plan/role value cached per user for feature gating. Element type of the
// `prisma.user.findMany({ select: { plan, role } })` result so `role` stays the
// Prisma `UserRole` enum (planHasFeature's ADMIN bypass) rather than a widened
// `string | null` — matching the inline map this cycle was extracted from.
/** The effective plan (effectivePlans: own plan or a Klorn Teams seat) and the role. */
type PlanRole = { plan: string } & Pick<
  Awaited<ReturnType<typeof prisma.user.findMany>>[number],
  "role"
>;

/**
 * Per-batch locals a user cycle closes over. Bundled so `runUserCycle` can be
 * extracted from the loop without changing behavior: `automationPlanMap` gates
 * features by plan/role, `googleConnectedUserIds` pre-filters users who never
 * OAuth-connected Google.
 */
/**
 * The stage a user cycle is in, written as it goes. The timeout does not cancel
 * the cycle, so this is the stage it was still in when the 30 s ran out: the
 * "user cycle skipped" line carries it, to show which step overran.
 */
export interface UserCycleProgress {
  step: string;
}

interface UserCycleContext {
  automationPlanMap: Map<string, PlanRole>;
  googleConnectedUserIds: Set<string>;
  /** Users with at least one linked GOOGLE inbox (empty while MULTI_INBOX_SYNC_ENABLED is off). */
  linkedGoogleUserIds: Set<string>;
  /** Users with at least one IMAP mailbox (Naver, iCloud, presets, generic) that is polled. */
  imapUserIds: Set<string>;
}

/**
 * Scheduled sync for a user whose mailbox is a linked Google inbox and who has
 * no primary Google token: sync (billing-scoped inside). Never throws — a failure is logged and reported, and the tick
 * moves on.
 */
async function syncLinkedOnlyMailbox(userId: string): Promise<void> {
  try {
    const { newCount } = await syncLinkedInboxesForUser(userId);
    if (newCount > 0) notifyConversationsUpdated(userId);
  } catch (err) {
    logLlmFailure("[AUTOMATION] Linked-only mailbox sync failed", err, { ids: { userId } });
    captureLlmFailure("[AUTOMATION] Linked-only mailbox sync failed", err, {
      tags: { scope: "automation.linked-only-sync", userId },
    });
  }
}

/**
 * The steps that follow a Gmail sync in the primary block, for a user without a
 * primary Google token: summaries (with candidate intake) and the re-judging of
 * stranded rows. Their mail arrives through the linked-inbox sync above or the
 * IMAP poll (mail/imap-scheduler.ts), so nobody ran these for a Naver- or
 * iCloud-only user. Same daily cost cap and nudge as the primary block. Never throws.
 */
async function finishMailWithoutPrimary(
  userId: string,
  plan: string,
  role: string | undefined,
): Promise<void> {
  try {
    const capped = await runBudgetedExtras([
      () => summarizeUnsummarizedEmails(userId, SUMMARY_FLOOR),
      () => syncRecentCandidateIntakes(userId, SUMMARY_FLOOR),
      () => notifyCandidateEmails(userId),
    ]);
    if (capped) {
      console.log(`[AUTOMATION] Summaries paused for ${userId} — daily cost cap`);
      await maybeNudgeFreeDailyLimit(userId, plan, role);
    }
  } catch (err) {
    logLlmFailure("[AUTOMATION] Summaries without a primary mailbox failed", err, {
      ids: { userId },
    });
    captureLlmFailure("[AUTOMATION] Summaries without a primary mailbox failed", err, {
      tags: { scope: "automation.no-primary-summaries", userId },
    });
  }
  try {
    await backfillEmailAttentionItems(userId);
  } catch (err) {
    logLlmFailure("[AUTOMATION] Judge backfill without a primary mailbox failed", err, {
      ids: { userId },
    });
    captureLlmFailure("[AUTOMATION] Judge backfill without a primary mailbox failed", err, {
      tags: { scope: "automation.no-primary-backfill", userId },
    });
  }
}

async function autoModeStillOn(userId: string): Promise<boolean> {
  const now = await prisma.automationConfig.findUnique({
    where: { userId },
    select: { attentionMode: true },
  });
  return normalizeAttentionMode(now?.attentionMode) === "AUTO";
}

/** How far before a take-over the other process may have stored mail it did not finish. */
const TAKE_OVER_LOOKBACK_MS = 5 * 60_000;

/**
 * How many mails were stored since shortly before this process took the work
 * over. The pass that stored them may have ended before its rules looked at
 * them, and they are no longer new to this one. A reply's claim keeps an
 * answered mail from a second answer. 0 for a process that took nothing over.
 */
async function mailStoredAroundTakeOver(userId: string, linkedInboxIds: string[]): Promise<number> {
  const role = currentRole();
  if (!role) return 0;
  const since = new Date(Date.now() - role.forMs - TAKE_OVER_LOOKBACK_MS);
  return prisma.emailMessage.count({
    where: { ...autoReplyEmailWhere(userId, linkedInboxIds), syncedAt: { gte: since } },
  });
}

/** The next step of a user's cycle; none begins once the process shall stop. */
function beginStep(progress: UserCycleProgress, step: string): void {
  endIfStopping();
  progress.step = step;
}

/** Summaries asked for per tick when the sync itself brought nothing new. */
const SUMMARY_FLOOR = 10;

/**
 * Runs ONE user's per-tick automation work (briefing, calendar sync, email
 * sync + classify + auto-reply, starting the detached reconcile, urgent
 * notify, proactive, phone escalation) — the exact body that previously lived
 * inline in the `for (const config of configs)` loop, extracted verbatim so it can be bounded
 * by {@link withTimeout}. Each sub-step keeps its own try/catch; a hang or an
 * unexpected escape is isolated by the caller's timeout wrapper.
 */
async function runUserCycle(
  config: Awaited<ReturnType<typeof prisma.automationConfig.findMany>>[number],
  ctx: UserCycleContext,
  progress: UserCycleProgress = { step: "start" },
): Promise<void> {
  const { automationPlanMap, googleConnectedUserIds, linkedGoogleUserIds, imapUserIds } = ctx;
  const configUserEntry = automationPlanMap.get(config.userId);
  // effective-tier: resolved (automationPlanMap holds effectivePlansOrOwn)
  const configUserPlan = configUserEntry?.plan || "FREE";
  const configUserRole = configUserEntry?.role;
  const timeZone = normalizeTimeZone(config.timezone);
  const today = localDateKey(new Date(), timeZone);

  // v3 facts catch-up (V3_FACTS_ALL_MAIL, OFF by default: no query). Judged
  // recent mail with no facts row is queued again, whatever the provider.
  // Detached: throttled per user inside, never rejects, and its LLM calls only
  // take a free background pacer slot, so it cannot eat this tick's budget.
  void track("facts-sweep", startFactsAllMailSweep(config.userId));
  // Policy v3 beside v2 (LANE_BESIDE_V2, OFF by default, cohort only): one log
  // line a day with yesterday's counts. Detached; never rejects.
  void track("beside-day", maybeLogBesideDay(config.userId));

  // Due soon (DUE_DIGEST, OFF by default: no query). The asks of recent mail
  // into the ledger (throttled inside), then the one bundle a day in the
  // user's local morning. Detached; neither rejects.
  void track("ask-commitments", maybeSyncAskCommitments(config.userId)).catch((err: unknown) => {
    logDbFailure("[SCHEDULER] ask commitments sync failed", err, {
      ids: { userId: config.userId },
    });
  });
  void track("due-digest", maybeSendDueDigest(config.userId, timeZone));

  // --- Daily Briefing ---
  if (
    config.dailyBriefing &&
    briefingSentToday.get(config.userId) !== today &&
    planHasFeature(configUserPlan, "daily_briefing", configUserRole)
  ) {
    if (isBriefingDue(config.briefingTime, timeZone)) {
      // DB-based dedup: check if briefing was already sent today (survives restarts)
      beginStep(progress, "briefing");
      const alreadySent = await hasBriefingBeenSentToday(config.userId, timeZone);
      // Skip ONLY the briefing send when already-sent or cost-capped,
      // then fall through to the rest of this user's tick (calendar +
      // email sync). These branches used to `continue`, skipping the whole
      // tick for the user — one stale cycle after a restart cleared the
      // in-memory map.
      if (alreadySent) {
        briefingSentToday.set(config.userId, today);
      } else {
        try {
          console.log(`[AUTOMATION] Generating daily briefing for ${config.userId}`);
          await createDailyBriefingDelivery(config.userId);
          briefingSentToday.set(config.userId, today);
          console.log(`[AUTOMATION] Briefing delivered to ${config.userId}`);
        } catch (err) {
          const errName = err instanceof Error ? err.name : "";
          // Daily cost-cap hits are expected back-pressure, not bugs.
          if (errName === "DailyCostCapExceededError") {
            console.log(`[AUTOMATION] Briefing skipped for ${config.userId} — daily cost cap`);
            briefingSentToday.set(config.userId, today);
          } else {
            logLlmFailure("[AUTOMATION] Briefing failed", err, {
              level: "error",
              ids: { userId: config.userId },
            });
            captureLlmFailure("[AUTOMATION] Briefing failed", err, {
              tags: { scope: "automation.briefing", userId: config.userId },
              extra: { briefingTime: config.briefingTime, timeZone },
            });
          }
        }
      }
    }
  }

  // --- Calendar Auto-Sync (every 15 minutes) ---
  if (isCalendarSyncDue(config.userId) && googleConnectedUserIds.has(config.userId)) {
    lastCalendarSyncAt.set(config.userId, Date.now());
    try {
      beginStep(progress, "calendar");
      const session = await connectPrimaryCalendar(config.userId);
      if (session) {
        // The user's timezone is passed to Google (canonicalize the response) and
        // to the defensive parser for any stray naive strings — see the note in
        // routes/calendar.ts /sync.
        const userTimezone = await readSyncTimezone(config.userId);
        await syncPrimaryCalendarWindow(session, config.userId, userTimezone);
      }
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      // The provider's message can quote the event it rejected; the facts
      // carry the HTTP status.
      logDbFailure("[AUTOMATION] Calendar sync failed", err, {
        level: "error",
        ids: { userId: config.userId },
      });

      // 401/403 = token invalid — notify user to reconnect. Atomic + winner-only
      // (dedupeKey = "calendar-disconnect:<dayKey>") so concurrent ticks can't
      // double-alert; at most once per user per local day.
      if (status === 401 || status === 403) {
        await ensureCalendarDisconnectNotification(config.userId, today);
      }
    }

    // Linked Google calendars (step C2), behind LINKED_CALENDAR_SYNC_ENABLED and
    // read per tick. Off: nothing below runs, so no linked-account lookup and no
    // extra Google call. Entitled users only, exactly like linking one (the
    // link-calendar callback in routes/auth.ts): linked calendars are a Pro
    // feature, so a lapsed user's accounts stop syncing. Isolated from the primary
    // sync above: neither one's failure skips the other, and a linked failure
    // never raises the "Google disconnected" alert (that is about the primary token).
    if (linkedCalendarSyncEnabled() && isEntitled(configUserPlan, configUserRole)) {
      try {
        beginStep(progress, "calendar-linked");
        await syncLinkedCalendars(config.userId);
      } catch (err) {
        logDbFailure("[AUTOMATION] Linked calendar sync failed", err, {
          ids: { userId: config.userId },
        });
        captureDbFailure("[AUTOMATION] Linked calendar sync failed", err, {
          tags: { scope: "automation.linked-calendar-sync", userId: config.userId },
        });
      }
    }

    // Calendar co-attendance (pim/coattendance/), behind CALENDAR_COATTENDANCE_ENABLED:
    // queued, never awaited, so it runs outside this user's per-tick budget and
    // never delays the email step below. The job checks each source's interval.
    enqueueCoAttendance(config.userId, {
      includeLinked: linkedCalendarSyncEnabled() && isEntitled(configUserPlan, configUserRole),
    });
  }

  // --- Email Sync + AI Classify (requires PRO+ for classify, TEAM+ for auto-reply) ---
  // emailAutoClassify now defaults to true in schema — we still honor an
  // explicit opt-out, but for the vast majority of users sync runs on
  // its own interval without any config step.
  if (
    config.emailAutoClassify &&
    planHasFeature(configUserPlan, "email_auto_classify", configUserRole) &&
    googleConnectedUserIds.has(config.userId)
  ) {
    if (isEmailSyncDue(config.userId)) {
      const firstSync = !lastEmailSyncAt.has(config.userId);
      lastEmailSyncAt.set(config.userId, Date.now());
      try {
        // Sync from Gmail → DB
        beginStep(progress, "email-sync");
        const syncResult = await syncEmails(config.userId, 20);
        // The gmail-push route emits this after every sync with new mail; the
        // poll fallback never did, so mail that arrived via THIS path reached
        // clients only when their own polling caught up (desktop: 60 s).
        if (syncResult.newCount > 0) notifyConversationsUpdated(config.userId);
        // Spam lane (SPAM_INTAKE_ENABLED, no-op while off): catch real mail
        // Gmail wrongly spammed. Capped snapshot query; never touches the
        // INBOX watermark.
        beginStep(progress, "spam-lane");
        const spamNew = await syncSpamLane(config.userId);
        if (spamNew > 0) notifyConversationsUpdated(config.userId);
        // Sent-folder scan for "waiting on" — throttled to every 30 min per
        // user inside, fail-soft, so it can ride every sync tick.
        beginStep(progress, "sent-scan");
        await syncSentMessages(config.userId);
        // One-time import of the last 12 months of Sent headers for the same
        // inboxes (SENT_HISTORY_BACKFILL_ENABLED, default OFF: no DB read, no
        // Gmail call). Detached on purpose: a batch is up to 100 metadata
        // fetches, which must not eat this serial loop's per-user time budget.
        // It never rejects, runs one batch per user at a time (2 minutes at
        // most), and stops once each inbox is marked imported (a reconnect
        // resets the mark).
        void track("sent-history", importSentHistory(config.userId));

        // AI summarize new emails — floor 10 so a zero-new tick still drains
        // the backlog (same #725 floor the interactive routes already have;
        // this background path was the one left gated on newCount > 0). The
        // backlog is the last SUMMARY_BACKLOG_MAX_AGE_DAYS only; older mail is
        // summarized when opened.
        // A budget refusal here ends only these extras, not the cycle: the
        // linked inboxes, the judge backfill and auto-reply below still run.
        // Ending the cycle used to stop linked-inbox sync for the rest of the
        // day once the cap was reached with unsummarized mail left.
        beginStep(progress, "summarize");
        const extrasCapped = await runBudgetedExtras([
          () => summarizeUnsummarizedEmails(config.userId, Math.max(syncResult.newCount, 10)),
          () => syncRecentCandidateIntakes(config.userId, Math.max(syncResult.newCount, 10)),
          () => notifyCandidateEmails(config.userId),
        ]);
        if (extrasCapped) {
          console.log(`[AUTOMATION] Summaries paused for ${config.userId} — daily cost cap`);
          await maybeNudgeFreeDailyLimit(config.userId, configUserPlan, configUserRole).catch(
            (nudgeErr) => {
              logDbFailure("[AUTOMATION] free-limit nudge threw unexpectedly", nudgeErr, {
                ids: { userId: config.userId },
              });
            },
          );
        }

        // Multi-account (Pro): also sync each LINKED secondary inbox via
        // its own OAuth client so the firewall classifies its mail too.
        // Flag-gated (default off) so this path stays dark in production
        // until verified against real accounts — it can never touch the
        // primary sync above. Per-account isolation: one bad linked inbox
        // (revoked token, quota) is logged and skipped, never aborting the
        // others or the tick. The per-user daily cost cap covers all
        // inboxes, so on a cap hit we stop the rest of the fan-out.
        // Linked GOOGLE inboxes that synced successfully this tick, and how
        // much new mail they brought — feeds the flag-gated auto-reply
        // widening below (per-account send routing, Phase 1).
        const syncedLinkedInboxIds: string[] = [];
        let linkedNewCount = 0;
        // Scoped like connecting (billing/mail-sync-scope.ts): paywall off or
        // multi_account → every linked inbox. A user without either has the
        // primary Gmail as their first (free) mailbox, so a linked one here is
        // a second mailbox and is not synced.
        if (MULTI_INBOX_SYNC_ENABLED && syncsEveryLinkedInbox(configUserPlan, configUserRole)) {
          // The lookup itself is wrapped so a DB blip degrades to "skip the
          // fan-out this tick" — never escaping to the outer catch and
          // silently skipping the primary account's backfill/auto-reply/
          // reconcile below.
          let linkedInboxes: Awaited<ReturnType<typeof getLinkedInboxClients>> = [];
          try {
            beginStep(progress, "linked-inboxes");
            linkedInboxes = await getLinkedInboxClients(config.userId);
          } catch (err) {
            logDbFailure(
              "[AUTOMATION] Linked-inbox lookup failed — skipping fan-out this tick",
              err,
              {
                ids: { userId: config.userId },
              },
            );
            captureDbFailure(
              "[AUTOMATION] Linked-inbox lookup failed — skipping fan-out this tick",
              err,
              { tags: { scope: "automation.linked-inbox-lookup", userId: config.userId } },
            );
          }
          for (const inbox of linkedInboxes) {
            endIfStopping();
            try {
              const linkedResult = await syncEmails(config.userId, 20, undefined, {
                id: inbox.id,
                email: inbox.email,
                client: inbox.client,
              });
              // Scope the auto-reply sweep IMMEDIATELY after a successful
              // sync, before summarize: persistGmailEmail is an idempotent
              // upsert, so rows committed by this sync report newCount=0 on
              // every later tick — if a summarize failure below skipped this
              // push, that mail would be stranded outside the sweep forever.
              syncedLinkedInboxIds.push(inbox.id);
              linkedNewCount += linkedResult.newCount;
              // A budget refusal ends only the summaries: this inbox still gets
              // its lastSyncedAt and the next inboxes still sync.
              if (linkedResult.newCount > 0) {
                await runBudgetedExtras([
                  () => summarizeUnsummarizedEmails(config.userId, linkedResult.newCount),
                ]);
              }
              // Stamp the last successful sync so the UI's "Synced Xm ago" is real
              // (the column had a reader but no writer — it showed "Not yet synced"
              // forever even while syncing). Runs on every successful tick, incl.
              // 0-new, so it reflects the last CHECK, not just the last new mail.
              await prisma.linkedInboxAccount.updateMany({
                where: { id: inbox.id, userId: config.userId },
                data: { lastSyncedAt: new Date() },
              });
            } catch (err) {
              const errName = err instanceof Error ? err.name : "";
              if (errName === "DailyCostCapExceededError") {
                console.log(
                  `[AUTOMATION] Linked-inbox sync stopped for ${config.userId} — daily cost cap`,
                );
                break;
              }
              if (err instanceof Error && err.message === "Gmail not connected") {
                console.warn(
                  `[AUTOMATION] Linked inbox ${inbox.id} not connected (revoked?) for ${config.userId}`,
                );
                continue;
              }
              logLlmFailure("[AUTOMATION] Linked-inbox sync failed", err, {
                ids: { userId: config.userId, linkedInboxAccountId: inbox.id },
              });
              captureLlmFailure("[AUTOMATION] Linked-inbox sync failed", err, {
                tags: { scope: "automation.linked-inbox-sync", userId: config.userId },
                extra: { linkedInboxAccountId: inbox.id },
              });
            }
          }
        }

        // Backfill: re-judge recently-synced emails that never got an
        // AttentionItem (the inline judge is fire-and-forget; a transient
        // failure or a dyno killed mid-flight strands the email out of
        // the firewall). Runs every sync cycle regardless of newCount so
        // mail that arrived while the instance slept gets tiered on wake.
        // Bounded per call; no-op once caught up.
        beginStep(progress, "judge-backfill");
        const backfilled = await backfillEmailAttentionItems(config.userId);
        if (backfilled > 0) {
          console.log(
            `[EMAIL-BACKFILL] re-judged ${backfilled} stranded email(s) for ${config.userId}`,
          );
        }

        // Proactive reply drafts for fresh PUSH mail that needs an answer.
        // After the backfill so stranded mail has its lane. Detached on
        // purpose: its LLM calls run at background priority and may park in
        // the pacer, which must not eat this cycle's per-user time budget.
        // No-op unless PROACTIVE_DRAFT_ENABLED; it never rejects, refuses to
        // overlap itself per user, and its caps are enforced in the database.
        void track("proactive-drafts", runProactiveDrafts(config.userId, draftReplyForEmailId));

        // Self-heal provider-outage residue: recent keyword-fallback tiers
        // (human-untouched, still OPEN) get re-judged through the real judge.
        // Flag-gated (FALLBACK_REJUDGE_SWEEP, default OFF), bounded per tick,
        // aborts while the provider is still degraded.
        beginStep(progress, "fallback-rejudge");
        const repaired = await sweepFallbackRejudge(config.userId);
        if (repaired > 0) {
          console.log(
            `[FALLBACK-REJUDGE] repaired ${repaired} fallback tier(s) for ${config.userId}`,
          );
        }

        // LOW-priority mail is a quarantine signal, not a destructive
        // action. Keep the local/Gmail records intact so the user can audit
        // EVE's classification and approve any cleanup later.

        // Auto-reply: check rules for newly synced emails (dedup by gmailId)
        // Requires TEAM+ plan for auto-reply
        //
        // Scope: primary rows always; linked GOOGLE rows only behind
        // AUTO_REPLY_LINKED_INBOX_ENABLED (per-account send routing —
        // sendAutoReplyViaFloor passes the source row id and the executor
        // resolves THAT account's client, so the reply leaves from the
        // address the sender actually wrote to). Flag OFF is byte-identical
        // to the historical primary-only sweep, including `take`.
        const syncedNewCount = AUTO_REPLY_LINKED_INBOX_ENABLED
          ? syncResult.newCount + linkedNewCount
          : syncResult.newCount;
        const autoReplyNewCount = firstSync
          ? Math.max(
              syncedNewCount,
              await mailStoredAroundTakeOver(
                config.userId,
                AUTO_REPLY_LINKED_INBOX_ENABLED ? syncedLinkedInboxIds : [],
              ),
            )
          : syncedNewCount;
        if (
          autoReplyNewCount > 0 &&
          planHasFeature(configUserPlan, "email_auto_reply", configUserRole)
        ) {
          const newEmails = await prisma.emailMessage.findMany({
            where: autoReplyEmailWhere(
              config.userId,
              AUTO_REPLY_LINKED_INBOX_ENABLED ? syncedLinkedInboxIds : [],
            ),
            orderBy: { syncedAt: "desc" },
            take: autoReplyNewCount,
          });
          // Step B2b: mail an IMAP UIDVALIDITY repair re-ingested (and the re-keyed
          // tombstones) was already seen, maybe answered: no unattended reply, even
          // though its `auto-reply:<gmailId>` claim would be fresh. Gmail rows read nothing.
          // Fail-closed on a lookup failure (IMAP rows skipped), never thrown.
          const autoReplyHistory = await findReingestedHistoryFailClosed(
            config.userId,
            newEmails,
            "rule-auto-reply",
          );
          for (const email of newEmails) {
            endIfStopping();
            if (autoReplyHistory.has(email.id)) continue;
            try {
              // Skip if an unattended reply (rule or auto-mode, sent OR failed)
              // already claimed this email
              if (await hasAutoReplyClaim(config.userId, email.gmailId)) continue;

              const matched = await checkAutoReplyRules(config.userId, email);
              if (
                matched &&
                (matched.actionType === "AUTO_REPLY" || matched.actionType === "DRAFT_REPLY")
              ) {
                const draftReply = () =>
                  generateSmartReply(
                    matched.actionValue,
                    {
                      from: email.from,
                      subject: email.subject,
                      body: email.body || "",
                    },
                    config.userId,
                  );
                if (matched.actionType === "AUTO_REPLY") {
                  await runRuleAutoReply(config.userId, email, matched, {
                    // Nobody reads it first: drafted from the whole mail, then
                    // checked for promises and unsupported claims.
                    draftReply: async () =>
                      draftRuleReply({
                        userId: config.userId,
                        incoming: {
                          from: email.from,
                          subject: email.subject,
                          body: email.body || "",
                        },
                        template: matched.actionValue,
                        firstInThread: await firstInThread(config.userId, email.id),
                      }),
                    emailStillExists: async (emailRowId) =>
                      (await prisma.emailMessage.findFirst({
                        where: { id: emailRowId, userId: config.userId },
                        select: { id: true },
                      })) !== null,
                    // A grant for this person, or the rule naming the exact address.
                    consent: (userId, query) => consentFor(userId, query),
                  });
                } else {
                  await draftReply();
                }
              }
            } catch (err) {
              // Auto-reply touches an outbound send — a silent failure
              // here means a configured rule fired nothing with no trace.
              // The claim row keeps the mail from being retried. console
              // first: captureError is a no-op without a Sentry DSN. Facts
              // only: the reply model's error can quote this mail.
              const label = "[AUTOMATION] auto-reply failed";
              logLlmFailure(label, err, {
                ids: { gmailId: email.gmailId, userId: config.userId },
              });
              captureLlmFailure(label, err, {
                tags: { scope: "automation.auto-reply" },
                extra: { userId: config.userId, gmailId: email.gmailId },
              });
            }
          }
        }

        // ─── Auto-MODE replies (ontology v2, guideline-driven) ────────────
        // Klorn answers autoEligible QUEUE/MEETING items unattended when the
        // user opted into attentionMode=AUTO. Double-flagged: TIER_V2_ENABLED
        // (autoEligible rows exist at all) and AUTO_MODE_SEND_ENABLED (the
        // send itself). Reuses the receipt-bound floor send — no new path.
        if (
          tierV2Enabled() &&
          autoModeSendEnabled() &&
          normalizeAttentionMode(config.attentionMode) === "AUTO" &&
          planHasFeature(configUserPlan, "email_auto_reply", configUserRole) &&
          // `config` was read before the plan: a trial of Pro that began in between
          // has switched auto mode off (billing/pro-trial-start.ts).
          (await autoModeStillOn(config.userId))
        ) {
          const guideline = effectiveAutoReplyGuideline(config.autoReplyGuideline);
          // Ordering contracts (dedupe-before-LLM, ledger-before-send,
          // failure-ledger rewrite, draft-retry cap) live in
          // agentcore/auto-mode-sweep.ts and are pinned by its tests.
          beginStep(progress, "auto-mode");
          await runAutoModeSweep(config.userId, guideline, {
            // Primary + linked-GOOGLE mail only (auto-mode-candidates.ts).
            findCandidates: findAutoModeCandidates,
            findEmail: (userId, emailRowId) =>
              prisma.emailMessage.findFirst({
                where: { id: emailRowId, userId },
                select: {
                  id: true,
                  gmailId: true,
                  from: true,
                  subject: true,
                  body: true,
                  listUnsubscribeUrl: true,
                  listUnsubscribeMailto: true,
                  // The sweep refuses unless the sender passed DMARC.
                  dmarcPass: true,
                  // Consent is per inbox (epic #1844).
                  linkedInboxAccountId: true,
                  // The reply-loop guard: one reply per thread per 24h, and
                  // RFC 3834 headers (epic #1844, PR1b).
                  threadId: true,
                  autoResponseHeaders: true,
                },
              }),
            alreadyReplied: hasAutoReplyClaim,
            isSingleRecipient,
            replyBlocked: unattendedReplyBlock,
            // Per-contact consent (epic #1844): only people the user approved.
            hasAnyConsent: (userId) => hasActiveReplyGrant(userId),
            // Nobody approved yet: nothing to send. Ask once, ever, whom Klorn
            // may reply to (a bell notice that links to the approvals screen).
            onNoConsent: announceConsentRolloutOnce,
            consent: (userId, query) => consentFor(userId, query),
            // Drafted from the user's guideline, then checked for promises and
            // unsupported claims (mail/unattended-reply-check.ts).
            draftReply: async (email, userId, guideline) =>
              draftGuidelineReply({
                userId,
                incoming: { from: email.from, subject: email.subject, body: email.body },
                guideline,
                firstInThread: await firstInThread(userId, email.id),
              }),
            emailStillExists: async (emailRowId) =>
              (await prisma.emailMessage.findFirst({
                where: { id: emailRowId },
                select: { id: true },
              })) !== null,
            writeLedger: ensureAutoModeReplyNotification,
            send: (userId, toAddr, subject, body, inReplyToEmailId, consent) =>
              sendAutoReplyViaFloor(userId, toAddr, subject, body, inReplyToEmailId, consent),
            markLedgerFailed: markAutoModeLedgerFailed,
            // "I'll get back to you" only with the user's to-do saved first
            // (rule 11), and dropped again only when nothing can have left.
            saveFollowUp: (userId, email, toAddr) =>
              saveFollowUpTodo(userId, {
                emailId: email.id,
                gmailId: email.gmailId,
                threadId: email.threadId,
                subject: email.subject,
                toAddr,
              }),
            dropFollowUp: (todoId, sendErr) =>
              settleFollowUpAfterFailedSend(config.userId, todoId, {
                nothingLeft: !deliveryUnknown(sendErr),
              }),
            resolveItem: async (itemId) => {
              await prisma.attentionItem
                .update({ where: { id: itemId }, data: { status: "RESOLVED" } })
                .catch((err) =>
                  logDbFailure("[AUTOMATION] auto-mode resolve failed", err, {
                    ids: { attentionItemId: itemId },
                  }),
                );
            },
            warn: (message) => console.warn(message),
            reportError: autoModeReplyFailureReporter(config.userId),
            now: Date.now,
          });
        }

        // Reconcile DB with Gmail (remove deleted/archived emails), primary and
        // (behind MULTI_INBOX_SYNC_ENABLED, like the sync fan-out above) linked.
        // At most once every 30 minutes per user, independent of wall-clock
        // minute so a slipped tick doesn't skip the window. Detached on
        // purpose (mail/reconcile-job.ts): it lists the whole INBOX and
        // re-reads up to 500 messages per inbox, which for a mailbox of a few
        // thousand messages takes longer than this cycle's whole budget. Due
        // only once it starts, so a user turned away at the concurrency cap is
        // tried again next tick.
        if (
          isReconcileDue(config.userId) &&
          startDetachedReconcile(config.userId, { includeLinked: MULTI_INBOX_SYNC_ENABLED }) !==
            null
        ) {
          lastReconcileAt.set(config.userId, Date.now());
        }

        beginStep(progress, "urgent-sweep");
        await sweepUrgentEmails(config);
      } catch (err) {
        if (isBackgroundStopped(err)) throw err;
        const errName = err instanceof Error ? err.name : "";
        // "Gmail not connected" is an expected state: the pre-filter
        // catches it before we even try, but a token can be revoked
        // mid-tick (race). Warn without Sentry to avoid noise.
        if (err instanceof Error && err.message === "Gmail not connected") {
          console.warn(`[AUTOMATION] Email sync skipped for ${config.userId}: Gmail not connected`);
          const day = new Date().toISOString().slice(0, 10);
          if (syncSkipAlertedDay.get(config.userId) !== day) {
            syncSkipAlertedDay.set(config.userId, day);
            captureError(new Error("Email sync skipped every tick: Gmail not connected"), {
              tags: { scope: "automation.email-sync.dead-token" },
              extra: { userId: config.userId },
            });
          }
        } else if (errName === "DailyCostCapExceededError") {
          // Expected back-pressure, not an outage — don't Sentry-spam it
          // (mirrors the briefing handler above). For a FREE user this is
          // their daily limit; nudge them toward Pro at most once a day.
          console.log(`[AUTOMATION] Classify skipped for ${config.userId} — daily cost cap`);
          // .catch() isolates the blast radius to this one user: the helper
          // already self-catches, but if its own catch ever threw the await
          // would abort the rest of this tick's users. Belt and suspenders.
          await maybeNudgeFreeDailyLimit(config.userId, configUserPlan, configUserRole).catch(
            (nudgeErr) => {
              logDbFailure("[AUTOMATION] free-limit nudge threw unexpectedly", nudgeErr, {
                ids: { userId: config.userId },
              });
            },
          );
        } else {
          // Token expired, rate-limited, or network flake — log +
          // capture so "Eve stopped reading email" doesn't become an
          // invisible outage. Returns early so the next tick still tries.
          logLlmFailure("[AUTOMATION] Email sync failed", err, {
            level: "error",
            ids: { userId: config.userId },
          });
          captureLlmFailure("[AUTOMATION] Email sync failed", err, {
            tags: { scope: "automation.email-sync", userId: config.userId },
          });
        }
      }
    }
  }

  // --- No primary Google token: a linked Google inbox, or IMAP mailboxes ---
  // The fan-out above lives inside the primary Gmail block, so a user whose
  // mailbox is a LINKED Google inbox (e.g. a Free user's first, free mailbox
  // after an Apple or password sign-in) was only synced on a manual /sync.
  // syncLinkedInboxesForUser applies the same billing scope as connecting
  // (all with multi_account, else only the first mailbox) and stays behind
  // MULTI_INBOX_SYNC_ENABLED like every linked Google sync.
  if (
    config.emailAutoClassify &&
    planHasFeature(configUserPlan, "email_auto_classify", configUserRole) &&
    !googleConnectedUserIds.has(config.userId) &&
    (linkedGoogleUserIds.has(config.userId) || imapUserIds.has(config.userId)) &&
    isEmailSyncDue(config.userId)
  ) {
    lastEmailSyncAt.set(config.userId, Date.now());
    if (linkedGoogleUserIds.has(config.userId)) {
      beginStep(progress, "linked-only-mailbox");
      await syncLinkedOnlyMailbox(config.userId);
    }
    beginStep(progress, "no-primary-summaries");
    await finishMailWithoutPrimary(config.userId, configUserPlan, configUserRole);
  }

  endIfStopping();
  // --- Proactive Actions (rule-based, no LLM cost) ---
  // Enabled either via global env flag (PROACTIVE_ACTIONS_ENABLED=true for all users)
  // or the per-user AutomationConfig.proactiveActions toggle.
  const perUserProactive = config.proactiveActions === true;
  if (
    (PROACTIVE_ACTIONS_ENABLED || perUserProactive) &&
    proactiveCadence.isDue(config.userId, Date.now())
  ) {
    runProactiveActions(config.userId).catch((err) => {
      logDbFailure("[PROACTIVE] Failed", err, { level: "error", ids: { userId: config.userId } });
      captureDbFailure("[PROACTIVE] Failed", err, {
        tags: { scope: "automation.proactive", userId: config.userId },
      });
    });
  }

  // --- Phone escalation v0 (opt-in delivery channel for PUSH, not a tier) ---
  // Doubly gated: global PHONE_ESCALATION_ENABLED flag AND the per-user
  // AutomationConfig.phoneEscalationEnabled opt-in. All hard rails
  // (1-call-per-notification, daily cap, cooldown, quiet hours) live
  // inside escalateUnackedPush/placeEscalationCall. Best-effort: never
  // blocks or crashes the tick.
  const phoneOptIn = (config as unknown as Record<string, unknown>).phoneEscalationEnabled === true;
  if (PHONE_ESCALATION_ENABLED && phoneOptIn) {
    escalateUnackedPush(config.userId).catch((err) => {
      logDbFailure("[PHONE] Escalation sweep failed", err, { ids: { userId: config.userId } });
      captureDbFailure("[PHONE] Escalation sweep failed", err, {
        tags: { scope: "automation.phone-escalation", userId: config.userId },
      });
    });
  }
}

/**
 * Finds AttentionItems that were snoozed and whose snoozeUntil has passed,
 * then sets them back to OPEN so they resurface in the inbox.
 */
async function resurrectSnoozedItems(): Promise<void> {
  const now = new Date();
  await (
    prisma.attentionItem as unknown as {
      updateMany: (args: unknown) => Promise<{ count: number }>;
    }
  ).updateMany({
    where: {
      status: "SNOOZED",
      snoozedUntil: { lte: now },
    } as unknown,
    // surfacedAt resets on wake: resurrection IS a re-surfacing, and the
    // aging sweep keys off surfacedAt — without this, un-snoozing an item
    // that was already old would age it out on the next hourly pass, before
    // the user ever saw it come back (2026-08-10 review).
    data: { status: "OPEN", snoozedUntil: null, surfacedAt: now },
  });
}

/**
 * What this process remembers as done, when it does the background work again:
 * a stop may have ended a run half way, and the other process worked meanwhile.
 * Each of these runs is safe to repeat, as after a restart.
 */
function forgetRuns(): void {
  lastEmailSyncAt.clear();
  lastCalendarSyncAt.clear();
  lastCalibrationSnapshotDate = "";
  lastVoiceProfileDate = "";
  lastWeeklyReportDate = "";
  lastDailyDigestDate = "";
  lastTrialReminderHour = "";
  lastSenderTraitDate = "";
  lastLearnedRuleDate = "";
}

/** Start the automation scheduler; the first round over all users comes after `firstRoundMs`. */
export function startAutomationScheduler(firstRoundMs = 0) {
  if (intervalId || firstRoundTimer) return;

  console.log(
    `[AUTOMATION] Scheduler started (checking every 60s, dbHeartbeat=${DB_HEARTBEAT_ENABLED ? "on" : "off"}, proactive=${PROACTIVE_ACTIONS_ENABLED ? "on" : "off"})`,
  );
  registerScheduler("automation", CHECK_INTERVAL_MS);
  forgetRuns();

  const begin = () => {
    stopWaiting();
    // Run once on start
    newWork(runAutomations)();
    // Then check every minute
    intervalId = setInterval(newWork(runAutomations), CHECK_INTERVAL_MS);
  };
  if (firstRoundMs <= 0) return begin();
  checkedEarly.clear();
  openUsersTimer = setInterval(newWork(runForOpenUsers), OPEN_USERS_CHECK_MS);
  firstRoundTimer = setTimeout(newWork(begin), firstRoundMs);
}

function stopWaiting() {
  if (openUsersTimer) clearInterval(openUsersTimer);
  if (firstRoundTimer) clearTimeout(firstRoundTimer);
  openUsersTimer = null;
  firstRoundTimer = null;
}

/** Stop the automation scheduler */
export function stopAutomationScheduler() {
  stopWaiting();
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    console.log("[AUTOMATION] Scheduler stopped");
  }
}
