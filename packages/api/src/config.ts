/**
 * Centralized runtime config.
 *
 * All numeric thresholds and tuning knobs scattered across the engine live
 * here. Each value reads from an env var first, then falls back to a
 * documented default. This makes it possible to:
 *   - tune the agent without a code deploy
 *   - run experiments by overriding values on a single dyno
 *   - audit "what's our current threshold for X" from one file
 *
 * Conventions:
 *   - Durations are exposed in ms (suffix _MS) for direct use.
 *   - Anything user-facing or behavior-changing must document its purpose.
 *   - Do NOT add anything secret here; secrets stay in their own modules.
 */

import { isPlainAddress } from "./mail/email-address.js";
import { asciiLower } from "./mail/text-normalize.js";

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function floatEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// ── Push notifications ────────────────────────────────────────────────
// Caps how often a single user's phone can ring across a sliding window, in two
// independent buckets (notify/push-bucket.ts) that share the two windows.
export const PUSH_WINDOW_10MIN_MS = intEnv("PUSH_WINDOW_10MIN_MS", 10 * 60 * 1000);
export const PUSH_WINDOW_60MIN_MS = intEnv("PUSH_WINDOW_60MIN_MS", 60 * 60 * 1000);
// Ambient (briefings, proposals, every agent-originated push, system): the caps
// tuned 2026-04-21 after the notification-flood incident. The env names predate
// the split and are kept so an existing override still applies.
export const PUSH_AMBIENT_CAP_10MIN = intEnv("PUSH_CAP_10MIN", 3);
export const PUSH_AMBIENT_CAP_60MIN = intEnv("PUSH_CAP_60MIN", 6);
// Interrupt (firewall PUSH/MEETING mail, urgent sweep, meeting alerts, user-set
// reminders; the caller asks for it): its own caps, so ambient traffic can
// never use them up. Room for a real burst (a meeting alert plus a few urgent
// mails in one sweep), but still a cap: a classifier flood (2026-10-19, 28 of
// 30 LinkedIn invites tiered MEETING) must not ring the phone 30 times.
export const PUSH_INTERRUPT_CAP_10MIN = intEnv("PUSH_INTERRUPT_CAP_10MIN", 6);
export const PUSH_INTERRUPT_CAP_60MIN = intEnv("PUSH_INTERRUPT_CAP_60MIN", 20);

// ── Proactive actions (rule-based, no LLM) ────────────────────────────
export const UNANSWERED_THRESHOLD_HOURS = intEnv("PROACTIVE_UNANSWERED_HOURS", 48);
export const MEETING_PREP_MINUTES = intEnv("PROACTIVE_MEETING_PREP_MIN", 60);
export const DEADLINE_WARNING_DAYS = intEnv("PROACTIVE_DEADLINE_WARN_DAYS", 3);
export const EOD_HOUR = intEnv("PROACTIVE_EOD_HOUR", 18);
export const WEEKLY_REVIEW_DAY = intEnv("PROACTIVE_WEEKLY_DAY", 1); // 1 = Monday

// ── Pattern learner ───────────────────────────────────────────────────
export const PATTERN_ANALYSIS_HOURS = intEnv("PATTERN_ANALYSIS_HOURS", 168);
export const PATTERN_MIN_OCCURRENCES = intEnv("PATTERN_MIN_OCCURRENCES", 3);

// ── Trust score ───────────────────────────────────────────────────────
export const TRUST_MIN_DATA_POINTS = intEnv("TRUST_MIN_DATA_POINTS", 3);
export const TRUST_RELIABLE_THRESHOLD = floatEnv("TRUST_RELIABLE_THRESHOLD", 0.8);
export const TRUST_MOSTLY_RELIABLE_THRESHOLD = floatEnv("TRUST_MOSTLY_RELIABLE_THRESHOLD", 0.5);
// Half-life in days for recency-weighted on-time rate. Older commitments
// contribute exponentially less so a stale "reliable" badge doesn't outlive
// a recent pattern of misses.
export const TRUST_HALF_LIFE_DAYS = intEnv("TRUST_HALF_LIFE_DAYS", 60);

// ── Sender traits in judge (Phase 3b) ─────────────────────────────────
// Inject extracted SenderTrait facts into the judge prompt. OFF by default:
// flip only after sender-trait extraction has been measured (coverage + low
// conflict + evidence eyeball) so the classifier isn't grounded on unvalidated
// facts. The synthetic eval set has no traits, so this never affects the eval
// gate; the live guardrail is decision-metrics drift.
export const SENDER_TRAITS_IN_JUDGE = process.env.SENDER_TRAITS_IN_JUDGE === "true";

// Let APPLIED learned rules (learned-rule-store.ts) short-circuit the judge for
// emails they generalise to. OFF by default: a rule only fires once a human has
// APPLIED it, but the flag is the single kill-switch for the whole read path so
// a misbehaving rule can be cut without a deploy. The synthetic eval set has no
// APPLIED rules, so this never affects the eval gate.
export const LEARNED_RULES_IN_JUDGE = process.env.LEARNED_RULES_IN_JUDGE === "true";

// Ground the judge's senderTrust on the LEARNED contact-engagement graph — how
// much the user actually engages with this sender (outbound replies +, dismisses
// −), measured from real actions. OFF by default: it's a SOFT prompt fact for the
// LLM to weigh, never a hard tier override (buildPrior's short-circuit is
// untouched). The synthetic eval set has no engagement history, so this never
// affects the eval gate — the live guardrail is decision-metrics drift.
export const CONTACT_ENGAGEMENT_IN_JUDGE = process.env.CONTACT_ENGAGEMENT_IN_JUDGE === "true";

// Self-heal provider-outage residue: re-judge recent keyword-fallback
// decisions (human-untouched, still OPEN) through the real judge once the
// provider is back — without this a degraded tier is permanent (the backfill
// sweep only judges emails with NO AttentionItem). OFF by default: flipping
// re-tiers mail the user may have already seen. Measured 2026-07-16: one RPM
// starvation window left 11.5% of the dogfood ledger (and 25 rows of a real
// user's) on keyword-fallback tiers. Manual repair: scripts/rejudge-fallback.ts.
export const FALLBACK_REJUDGE_SWEEP = process.env.FALLBACK_REJUDGE_SWEEP === "true";

// How far back the sweep looks for keyword-fallback residue, in days.
// The 14-day default was sized for the 2026-07-16 RPM starvation, which lasted
// hours. The key-cap outage that followed lasted ~19 days, so by the time it
// was diagnosed the oldest residue had already aged out — and nothing else
// re-judges a row that already carries an AttentionItem, so what falls out of
// this window stays mis-tiered forever. Tunable so an operator can widen it to
// the actual outage from the dashboard, without shell access to the database.
// Capped: a typo here would re-judge (and re-bill) the whole ledger.
// A zero or negative value would push the cutoff into the future and silently
// disable the repair while the flag still reads ON — fall back to the default
// instead of failing quiet.
export const FALLBACK_REJUDGE_LOOKBACK_MAX_DAYS = 90;
const FALLBACK_REJUDGE_LOOKBACK_DEFAULT_DAYS = 14;
const rejudgeLookbackRaw = intEnv(
  "FALLBACK_REJUDGE_LOOKBACK_DAYS",
  FALLBACK_REJUDGE_LOOKBACK_DEFAULT_DAYS,
);
export const FALLBACK_REJUDGE_LOOKBACK_DAYS =
  rejudgeLookbackRaw > 0
    ? Math.min(rejudgeLookbackRaw, FALLBACK_REJUDGE_LOOKBACK_MAX_DAYS)
    : FALLBACK_REJUDGE_LOOKBACK_DEFAULT_DAYS;

// ── Paywall / monetization ────────────────────────────────────────────
// Master kill-switch for the subscription paywall. OFF by default so merging
// to main (which auto-deploys to prod) changes NOTHING: FREE keeps its current
// feature set and BYOK stays open. Flip to "true" at launch — only once Stripe
// prices + the IAP products exist — to lock FREE (no free tier) and make BYOK a
// subscriber-only feature. ADMIN role bypasses regardless (see stripe.ts), and
// admins can comp any account's plan from /admin.
export const PAYWALL_ENABLED = process.env.PAYWALL_ENABLED === "true";

// ── Rollout cohort ────────────────────────────────────────────────────
// Rollout cohort (decision L23 of docs/providers/unified-platform-plan.md: flip
// order founder account, then cohort, then everyone). A feature flag that takes
// part reads `cohort` as well as on and off: the feature is live, and its routes
// then let in only the users listed in ROLLOUT_COHORT_USER_IDS (comma or
// whitespace separated user ids); everyone else gets exactly the answer of the
// flag off (routes/cohort-gate.ts). An empty cohort lets no one in. Read per
// call, so a flip needs no redeploy. Infrastructure flags (OBJECT_STORAGE_ENABLED)
// take no part: they are on or off for everyone.
export type FlagMode = "off" | "cohort" | "on";

export function flagMode(envName: string): FlagMode {
  const raw = (process.env[envName] ?? "").trim().toLowerCase();
  if (["true", "1", "yes", "on"].includes(raw)) return "on";
  return raw === "cohort" ? "cohort" : "off";
}

export function rolloutCohortUserIds(): ReadonlySet<string> {
  return new Set(
    (process.env.ROLLOUT_COHORT_USER_IDS ?? "").split(/[\s,]+/).filter((id) => id !== ""),
  );
}

/**
 * Whether a feature made of these flags is open to this user: every flag on, or
 * none off and the user in the cohort when any is `cohort`.
 */
export function featureOpenTo(userId: string, envNames: readonly string[]): boolean {
  const restriction = cohortRestriction(envNames);
  if (restriction.kind === "all") return true;
  return restriction.kind === "only" && restriction.userIds.includes(userId);
}

// Free users send the mail they wrote themselves: POST /api/email/send, /compose,
// /:id/reply and /:id/forward, within FREE_OWN_SEND_RECIPIENTS a day
// (billing/own-send.ts, mail/free-send-limit.ts). Everything that writes text with
// AI stays Pro. OFF by default (repo doctrine), cohort-capable, read per call. It
// changes nothing while PAYWALL_ENABLED is off: everyone may send then.
export const FREE_OWN_SEND_FLAG = "FREE_OWN_SEND_ENABLED";
export function freeOwnSendOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [FREE_OWN_SEND_FLAG]) || plansV2OpenTo(userId);
}

// The plans of 31 Dec 2026 (docs/design/pricing-tiers.md): the weekly AI amounts per
// plan, what Free includes and its weekly tastes (billing/plan-policy.ts), Max, and
// strict plan mapping in the billing
// webhooks. One switch, so the parts can never contradict each other. OFF by
// default (repo doctrine), cohort-capable, read per call. It means nothing while
// PAYWALL_ENABLED is off: everything is open then.
export const PLANS_V2_FLAG = "PLANS_V2_ENABLED";
export function plansV2OpenTo(userId: string): boolean {
  return PAYWALL_ENABLED && featureOpenTo(userId, [PLANS_V2_FLAG]);
}
/** Open to anyone at all: for work that is not about one user. */
export function plansV2Live(): boolean {
  return PAYWALL_ENABLED && flagMode(PLANS_V2_FLAG) !== "off";
}

// Extra AI usage is for sale to paid plans (billing/extra-usage.ts), only together
// with the plans above. OFF by default, cohort-capable, read per call.
export const EXTRA_USAGE_FLAG = "EXTRA_USAGE_ENABLED";
export function extraUsageOpenTo(userId: string): boolean {
  return plansV2OpenTo(userId) && featureOpenTo(userId, [EXTRA_USAGE_FLAG]);
}

// The user is told when their own AI key stops working: once in the app, and next
// to the key in Settings (llm/own-key-status.ts). Work goes on on Klorn's key
// within the plan's limit either way. OFF by default, cohort-capable, read per call.
export const OWN_KEY_STATUS_FLAG = "OWN_KEY_STATUS_ENABLED";
export function ownKeyStatusOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [OWN_KEY_STATUS_FLAG]);
}

// Every account gets Pro once for PRO_TRIAL_DAYS days, without a card
// (billing/pro-trial.ts). OFF by default, cohort-capable, read per call. It means
// nothing while PAYWALL_ENABLED is off: everything is open then.
export const PRO_TRIAL_FLAG = "PRO_TRIAL_ENABLED";
export function proTrialOpenTo(userId: string): boolean {
  return PAYWALL_ENABLED && PRO_TRIAL_DAYS > 0 && featureOpenTo(userId, [PRO_TRIAL_FLAG]);
}
/** Open to anyone at all: for work that is not about one user. */
export function proTrialLive(): boolean {
  return PAYWALL_ENABLED && PRO_TRIAL_DAYS > 0 && flagMode(PRO_TRIAL_FLAG) !== "off";
}

/** Which users a feature reaches: everyone, no one, or only these (the cohort). */
export type CohortRestriction =
  | { kind: "all" }
  | { kind: "none" }
  | { kind: "only"; userIds: string[] };

/**
 * The users a feature made of these flags reaches, for a job that works across
 * users and must filter its query (a feature made of no flags reaches no one).
 */
export function cohortRestriction(envNames: readonly string[]): CohortRestriction {
  const modes = envNames.map(flagMode);
  if (modes.length === 0 || modes.includes("off")) return { kind: "none" };
  if (!modes.includes("cohort")) return { kind: "all" };
  return { kind: "only", userIds: [...rolloutCohortUserIds()] };
}

/**
 * Context Engine slice 1, meeting prep (context/meeting-prep.ts): what to review
 * before each meeting of the next 24 hours, from the user's own mail and
 * commitments. OFF by default; takes the rollout cohort; read per call.
 */
export const CONTEXT_MEETING_PREP_FLAGS = ["CONTEXT_MEETING_PREP_ENABLED"] as const;

/**
 * The questions the other side asked by mail before a meeting, on Home
 * (GET /api/briefing/meeting-questions). OFF by default; takes the rollout
 * cohort; read per call. No model call.
 */
export const MEETING_QUESTIONS_FLAGS = ["MEETING_QUESTIONS_ENABLED"] as const;

/**
 * Buying Klorn Pro inside the iOS / Android app (GET /api/billing/status
 * `mobilePurchasesOpen`, apps/mobile PlansScreen). OFF by default: a store
 * build that carries the RevenueCat keys then never contacts RevenueCat and
 * offers nothing to buy. Takes the rollout cohort, so one account can try a
 * sandbox purchase first; read per call. It gates the app's screen only: the
 * RevenueCat webhook (routes/webhook.ts) always works, so a paid renewal is
 * never dropped.
 */
export const MOBILE_PURCHASES_FLAGS = ["MOBILE_PURCHASES_ENABLED"] as const;

/** The flags of each drive surface, as featureOpenTo takes them. */
export const DRIVE_LIST_FLAGS = ["DRIVE_ENABLED"] as const;
export const KLORN_DRIVE_FLAGS = ["DRIVE_ENABLED", "KLORN_DRIVE_ENABLED"] as const;
export const GOOGLE_DRIVE_FLAGS = ["DRIVE_ENABLED", "GOOGLE_DRIVE_ENABLED"] as const;
export const DRIVE_SUMMARY_FLAGS = ["DRIVE_ENABLED", "DRIVE_SUMMARIES_ENABLED"] as const;

// Multi-account: fan the classify sync out over a user's LINKED secondary
// inboxes (Pro), not just the primary Google account. Default OFF — the linked
// sync path is built but stays dark until real-account testing flips it, so a
// bug in it can never touch the primary mail path in production.
// Lenient parse: a strict `=== "true"` silently treats "True", "TRUE", "1", or a
// value with a stray space as OFF — a classic dashboard-env footgun that makes
// the whole feature look dead despite the operator "setting it to true". Accept
// the common truthy spellings, and log BOTH the parsed boolean and the raw value
// on startup so a misconfig is visible in the deploy logs instead of a silent no-op.
export const MULTI_INBOX_SYNC_ENABLED = ["true", "1", "yes", "on"].includes(
  (process.env.MULTI_INBOX_SYNC_ENABLED ?? "").trim().toLowerCase(),
);
console.log(
  `[CONFIG] MULTI_INBOX_SYNC_ENABLED=${MULTI_INBOX_SYNC_ENABLED} (raw=${JSON.stringify(process.env.MULTI_INBOX_SYNC_ENABLED)})`,
);
// Auto-reply for linked GOOGLE inboxes (Phase 1 per-account send routing).
// OFF by default (repo doctrine); only meaningful alongside
// MULTI_INBOX_SYNC_ENABLED — without that, linked rows never see new mail.
export const AUTO_REPLY_LINKED_INBOX_ENABLED = ["true", "1", "yes", "on"].includes(
  (process.env.AUTO_REPLY_LINKED_INBOX_ENABLED ?? "").trim().toLowerCase(),
);
console.log(
  `[CONFIG] AUTO_REPLY_LINKED_INBOX_ENABLED=${AUTO_REPLY_LINKED_INBOX_ENABLED} (raw=${JSON.stringify(process.env.AUTO_REPLY_LINKED_INBOX_ENABLED)})`,
);
// Inbox selector shows non-Google (IMAP) mailboxes too (Phase 1 of the
// multi-provider plan). OFF by default (repo doctrine). Read at request time
// (BETA_GATE precedent) with the same lenient truthy parse as the flags above.
export function providerInboxSelectorEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.PROVIDER_INBOX_SELECTOR_ENABLED ?? "").trim().toLowerCase(),
  );
}
// iCloud Mail connect + sync (IMAP with an app-specific password) — Phase 2 of
// the multi-provider plan. OFF by default (repo doctrine) and it stays off
// until the CASA Letter of Assessment is issued: while OFF, every
// /api/icloud-imap route 404s and the IMAP poll never selects ICLOUD rows, so
// the DAST-scanned surface is unchanged. Read at request time
// (PROVIDER_INBOX_SELECTOR_ENABLED precedent) with the same lenient parse.
export function icloudInboxEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.ICLOUD_INBOX_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Fixed-host app-password IMAP presets — provider phase 2 (Daum, Kakao, Yahoo,
// AOL, Fastmail, Zoho; mail/imap-preset-providers.ts). OFF by default (repo
// doctrine). Takes the rollout cohort: while off every /api/<preset>-imap route
// answers the cloaked 404 (even before authentication), the providers list and the
// IMAP poll leave the presets out; in `cohort` mode only ROLLOUT_COHORT_USER_IDS
// see the routes and tiles and have their preset rows polled. Read per call.
export const IMAP_PRESETS_FLAGS = ["IMAP_PRESETS_ENABLED"] as const;

/** Whether the presets exist at all (on, or cohort for someone); per-user access is featureOpenTo. */
export function imapPresetsLive(): boolean {
  return flagMode("IMAP_PRESETS_ENABLED") !== "off";
}

// Outlook inbox linking via Microsoft Graph OAuth — Phase 3 of the
// multi-provider plan. OFF by default and dark until the CASA Letter of
// Assessment (same freeze as ICLOUD_INBOX_ENABLED): while OFF, every
// /api/auth/outlook route answers Fastify's default 404. Also requires
// MS_CLIENT_ID/MS_CLIENT_SECRET (Azure app registration — founder action);
// with the flag on but no credentials, /link-inbox answers 503.
export function outlookInboxEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.OUTLOOK_INBOX_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Outlook (Microsoft Graph) calendar, read-only — step C4 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine) and it
// ALSO needs OUTLOOK_INBOX_ENABLED, exactly as the Outlook mail path does: the
// calendar link rides the Outlook OAuth routes and app registration, so the inbox
// flag's CASA surface freeze must stay the outer gate. While either is off, every
// /api/auth/outlook/link-calendar and /linked-calendars route answers Fastify's
// default 404 and the calendar provider dispatcher answers the same unsupported
// result it did before C4 (no Graph call, no row). Syncing the linked account's
// events additionally needs LINKED_CALENDAR_SYNC_ENABLED, like Google's.
// Read at request time (PROVIDER_INBOX_SELECTOR_ENABLED precedent) with the same
// lenient truthy parse, so a flip needs no redeploy.
export function outlookCalendarEnabled(): boolean {
  return (
    outlookInboxEnabled() &&
    ["true", "1", "yes", "on"].includes(
      (process.env.OUTLOOK_CALENDAR_ENABLED ?? "").trim().toLowerCase(),
    )
  );
}
// iCloud and Naver calendars over CalDAV, read-only — step C3 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine). While
// off: every /api/caldav-calendar route answers Fastify's default 404
// (darkRouteGate), the calendar provider dispatcher answers ICLOUD and NAVER with
// the same unsupported result it did before C3 (no CalDAV request, no password
// decrypt, no row), every reader hides ICLOUD and NAVER rows already stored
// (CALENDAR_PROVIDER_ENABLED in pim/calendar-scope.ts), and no row is removed by
// the CalDAV window reconcile. Syncing events additionally needs
// LINKED_CALENDAR_SYNC_ENABLED and the user's entitlement, the C2 loop's own
// gates. Independent of ICLOUD_INBOX_ENABLED: the calendar routes are their own
// dark surface. Read at request time with the same lenient truthy parse, so a
// flip needs no redeploy.
export function caldavCalendarEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.CALDAV_CALENDAR_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Device calendars uploaded by the desktop app (EventKit), read-only — step C6 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine). While
// off: every /api/device-calendar route answers Fastify's default 404
// (darkRouteGate), so the Mac app hides its setting; no snapshot is stored; and
// every reader hides DEVICE rows already stored (CALENDAR_PROVIDER_ENABLED in
// pim/calendar-scope.ts). A device uploads only the calendars its user turned on
// (decision P4), so nothing reaches the server without that per-calendar opt-in.
// Independent of LINKED_CALENDAR_SYNC_ENABLED: nothing is fetched by the server.
// Read at request time with the same lenient truthy parse, so a flip needs no
// redeploy.
export function deviceCalendarEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.DEVICE_CALENDAR_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Cancelling a Paddle subscription whose Klorn account no longer exists
// (billing/cancel-orphan-subscription.ts) — OFF by default (repo doctrine).
// The webhook cannot tell an account this deployment deleted from one its
// database never held: a staging or restored database receiving live Paddle
// events, or a second deployment on the same Paddle account, would cancel
// real subscribers at once. Turn it on only where the database is the source
// of truth for the live Paddle account. While OFF such an event is reported
// (orphanCancel: "off") and nothing is cancelled. Read at request time with
// the same lenient truthy parse.
export function paddleCancelOrphansEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.PADDLE_CANCEL_ORPHANS_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Subscriptions: the per-sender, per-account bulk unsubscriber (Mail →
// Subscriptions). OFF by default (repo doctrine). Takes the rollout cohort
// (flagMode below; docs/design/mail-cleanup-actions.md, PR5): `cohort` opens the
// routes only to ROLLOUT_COHORT_USER_IDS. While off, GET /api/email/subscriptions
// and POST /api/email/subscriptions/unsubscribe answer Fastify's default 404
// (darkRouteGate), even unauthenticated, and the web hides its entry point.
// User-initiated only: nothing runs on a schedule, and it never touches the
// separate AUTO_UNSUBSCRIBE_ENABLED classification-time path. Read at request
// time with the same lenient truthy parse, so a flip needs no redeploy.
export const BULK_UNSUBSCRIBE_FLAG = "BULK_UNSUBSCRIBE_ENABLED";
export const BULK_UNSUBSCRIBE_FLAGS = [BULK_UNSUBSCRIBE_FLAG] as const;
/** Not off: the Subscriptions routes exist (who may use them is bulkUnsubscribeOpenTo). */
export function bulkUnsubscribeEnabled(): boolean {
  return flagMode(BULK_UNSUBSCRIBE_FLAG) !== "off";
}
export function bulkUnsubscribeOpenTo(userId: string): boolean {
  return featureOpenTo(userId, BULK_UNSUBSCRIBE_FLAGS);
}
// Compose v2 (mobile stage 2b): Cc / Bcc on POST /api/email/send, the
// recipient autocomplete GET /api/email/recipients, and Forward, POST
// /api/email/:id/forward (always receipted, mail/forward.ts). OFF by default
// (repo doctrine). While off: /send refuses a non-empty cc or bcc with a 400
// and stays the one-recipient send it was, and /recipients and /:id/forward
// answer Fastify's default 404 (darkRouteGate), so the apps hide them.
// "cohort" limits all of them to ROLLOUT_COHORT_USER_IDS. Read at request
// time, so a flip needs no redeploy.
export const COMPOSE_V2_FLAG = "COMPOSE_V2_ENABLED";
export const COMPOSE_V2_FLAGS = [COMPOSE_V2_FLAG] as const;
/** Not off: /recipients and /:id/forward exist (who may use them is composeV2OpenTo). */
export function composeV2Enabled(): boolean {
  return flagMode(COMPOSE_V2_FLAG) !== "off";
}
export function composeV2OpenTo(userId: string): boolean {
  return featureOpenTo(userId, COMPOSE_V2_FLAGS);
}
// Forward in the web reader: the mail detail's `canForward`, which draws the
// button, and GET /api/email/:id/forward, the text it shows. Needs
// COMPOSE_V2_ENABLED too. OFF by default, cohort-capable, read per call. POST
// /:id/forward stays with COMPOSE_V2 alone: the mobile app offers Forward by
// that flag, and it is held for the undo delay for every caller (mail/send-queue.ts).
export const WEB_FORWARD_FLAG = "WEB_FORWARD_ENABLED";
export const WEB_FORWARD_FLAGS = [COMPOSE_V2_FLAG, WEB_FORWARD_FLAG] as const;
export function webForwardOpenTo(userId: string): boolean {
  return featureOpenTo(userId, WEB_FORWARD_FLAGS);
}
// Reply all in the web reader: the mail detail's `replyAll`, the people it would
// reach. Needs COMPOSE_V2_ENABLED too (the send's cc and bcc). OFF by default,
// cohort-capable, read per call.
export const REPLY_ALL_FLAG = "REPLY_ALL_ENABLED";
export const REPLY_ALL_FLAGS = [COMPOSE_V2_FLAG, REPLY_ALL_FLAG] as const;
export function replyAllOpenTo(userId: string): boolean {
  return featureOpenTo(userId, REPLY_ALL_FLAGS);
}
// Files on a reply in the web reader: the mail detail's `canAttachToReply`, which
// draws the button. The send is POST /api/email/compose with `inReplyToEmailId`,
// so it needs COMPOSE_V2_ENABLED too. OFF by default, cohort-capable, read per call.
export const REPLY_FILES_FLAG = "REPLY_FILES_ENABLED";
export const REPLY_FILES_FLAGS = [COMPOSE_V2_FLAG, REPLY_FILES_FLAG] as const;
export function replyFilesOpenTo(userId: string): boolean {
  return featureOpenTo(userId, REPLY_FILES_FLAGS);
}
// Pictures from a mail on screen in the web reader: an attachment's `canView`,
// which draws the button, and GET /api/email/:id/attachments/:attachmentId/view
// (routes/email-attachment-view.ts; dark while off). OFF by default,
// cohort-capable, read per call.
export const ATTACHMENT_VIEW_FLAG = "ATTACHMENT_VIEW_ENABLED";
export const ATTACHMENT_VIEW_FLAGS = [ATTACHMENT_VIEW_FLAG] as const;
export function attachmentViewEnabled(): boolean {
  return flagMode(ATTACHMENT_VIEW_FLAG) !== "off";
}
export function attachmentViewOpenTo(userId: string): boolean {
  return featureOpenTo(userId, ATTACHMENT_VIEW_FLAGS);
}
// PDF files through the same button and route. Needs ATTACHMENT_VIEW_ENABLED too.
// OFF by default, cohort-capable, read per call.
export const PDF_VIEW_FLAG = "PDF_VIEW_ENABLED";
export const PDF_VIEW_FLAGS = [ATTACHMENT_VIEW_FLAG, PDF_VIEW_FLAG] as const;
export function pdfViewOpenTo(userId: string): boolean {
  return featureOpenTo(userId, PDF_VIEW_FLAGS);
}
// GET /api/email phase timing (ops/phase-timer.ts): a Server-Timing header and
// one log line per list request. COHORT ONLY by design — a measurement tool,
// never for everyone: "true"/"on" is treated as off, so a mistyped value
// cannot start sending timings to every user. OFF by default.
export const EMAIL_LIST_TIMING_FLAG = "EMAIL_LIST_TIMING";
export function emailListTimingOpenTo(userId: string): boolean {
  return flagMode(EMAIL_LIST_TIMING_FLAG) === "cohort" && rolloutCohortUserIds().has(userId);
}
// The drive: a metadata index of files across sources — step D2 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine). While
// off: every /api/drive route answers Fastify's default 404 (darkRouteGate), and
// every reader hides every DriveFile row (drive/drive-scope.ts), whatever a
// connector's own flag says. On, a row is visible only while its provider's
// connector flag is on too (DRIVE_PROVIDER_ENABLED): KLORN (D3) and GOOGLE (D5)
// are registered, ONEDRIVE (D6) is not yet. Read at request time
// with the same lenient truthy parse, so a flip needs no redeploy.
export function driveEnabled(): boolean {
  return flagMode("DRIVE_ENABLED") !== "off";
}
// The Klorn drive: files a user uploads, stored in object storage — step D3 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine). It is
// live only while DRIVE_ENABLED and OBJECT_STORAGE_ENABLED are on too
// (drive/drive-scope.ts, `klornDriveLive`): until then the upload, folder,
// download, rename/move and delete routes answer Fastify's default 404
// (darkRouteGate) and every KLORN row is hidden from the drive list. Turning it
// off hides the files and stops writes; it never deletes them (the account
// purge does that, flag or not, while OBJECT_STORAGE_ENABLED is on). Read at
// request time with the same lenient truthy parse, so a flip needs no redeploy.
export function klornDriveEnabled(): boolean {
  return flagMode("KLORN_DRIVE_ENABLED") !== "off";
}
// The Klorn mailbox's inbound webhook — step E1b of
// docs/providers/unified-platform-plan.md (L6). OFF by default (repo doctrine).
// While off, POST /api/mailbox/inbound/resend answers Fastify's default 404
// (darkRouteGate). The route serves every recipient at once, so it is not per
// user: `cohort` (L23) counts as live here, and the claim (E3) is what honours
// the cohort. Read at request time, so a flip needs no redeploy.
export function klornMailboxEnabled(): boolean {
  return flagMode("KLORN_MAILBOX_ENABLED") !== "off";
}

export type KlornInboundConfig =
  | {
      ok: true;
      webhookSecret: string;
      apiKey: string;
      /** ASCII lowercase. */
      domain: string;
      /** Where postmaster@ and abuse@ go (L18); null drops them. */
      forwardTo: string | null;
      /** Set but unusable values the route logs (names only, never values). */
      warnings: string[];
    }
  | { ok: false; missing: string[] };

const MAILBOX_DOMAIN_SHAPE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const WEBHOOK_SECRET_PREFIX = "whsec_";
const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
/** The HMAC key under the prefix; Resend's are longer. `whsec_` alone verified forged signatures. */
const MIN_WEBHOOK_KEY_BYTES = 16;

function isStrongWebhookSecret(secret: string): boolean {
  if (!secret.startsWith(WEBHOOK_SECRET_PREFIX)) return false;
  const key = secret.slice(WEBHOOK_SECRET_PREFIX.length);
  return STRICT_BASE64.test(key) && Buffer.from(key, "base64").length >= MIN_WEBHOOK_KEY_BYTES;
}

/** One plain address, not at the mailbox domain (mail forwarded there would loop back). */
function usableForwardTarget(value: string, domain: string): boolean {
  if (!isPlainAddress(value)) return false;
  return asciiLower(value.slice(value.lastIndexOf("@") + 1)) !== domain;
}

// The inbound webhook's settings, read per request (a flip or a rotated secret
// needs no redeploy):
// - RESEND_INBOUND_WEBHOOK_SECRET: the receiving webhook's signing secret, `whsec_`
//   and a base64 key of at least 16 bytes.
// - RESEND_INBOUND_API_KEY: a full-access key that can read received mail.
//   Separate from RESEND_API_KEY on purpose, so the transactional key can stay
//   sending-only (and best in a separate Resend team: .env.example).
// - KLORN_MAILBOX_DOMAIN: no default (L19: the domain is operational).
// - KLORN_MAILBOX_FORWARD_TO: optional; the support inbox told of postmaster@ and
//   abuse@ mail (a notice, never the mail), one plain address outside the domain.
//   Unset or unusable, system mail is dropped and counted (unusable also warns).
// Any of the first three unset or unusable is `missing`.
export function klornInboundConfig(): KlornInboundConfig {
  const webhookSecret = (process.env.RESEND_INBOUND_WEBHOOK_SECRET ?? "").trim();
  const apiKey = (process.env.RESEND_INBOUND_API_KEY ?? "").trim();
  const domain = asciiLower((process.env.KLORN_MAILBOX_DOMAIN ?? "").trim());
  const missing = [
    isStrongWebhookSecret(webhookSecret) ? null : "RESEND_INBOUND_WEBHOOK_SECRET",
    apiKey ? null : "RESEND_INBOUND_API_KEY",
    MAILBOX_DOMAIN_SHAPE.test(domain) ? null : "KLORN_MAILBOX_DOMAIN",
  ].filter((name): name is string => name !== null);
  if (missing.length > 0) return { ok: false, missing };
  const rawForwardTo = (process.env.KLORN_MAILBOX_FORWARD_TO ?? "").trim();
  const usable = rawForwardTo !== "" && usableForwardTarget(rawForwardTo, domain);
  const warnings =
    rawForwardTo !== "" && !usable
      ? [
          "KLORN_MAILBOX_FORWARD_TO is not one plain address outside KLORN_MAILBOX_DOMAIN; system mail is dropped",
        ]
      : [];
  return {
    ok: true,
    webhookSecret,
    apiKey,
    domain,
    forwardTo: usable ? rawForwardTo : null,
    warnings,
  };
}
// The Google Drive connector — step D5 of docs/providers/unified-platform-plan.md
// (D5b: link and unlink a Google account for its picked files, drive.file only).
// OFF by default (repo doctrine), and flipping it waits on Google's verification
// of drive.file (the plan's "Before the flip"). It is live only while
// DRIVE_ENABLED is on too (drive/drive-scope.ts): until then the
// /api/drive/google routes answer Fastify's default 404 (darkRouteGate), every
// GOOGLE row is hidden from the drive, and a link callback still in flight
// stores nothing and exchanges no code. Read at request time with the same
// lenient truthy parse, so a flip needs no redeploy.
export function googleDriveEnabled(): boolean {
  return flagMode("GOOGLE_DRIVE_ENABLED") !== "off";
}

// The Google Picker's two public values (D5c): the browser API key, restricted
// in the Cloud console to the web origin's referrers and the Picker API, and the
// Cloud project NUMBER (`setAppId`, which ties picked files to this project's
// drive.file grant). Neither is a secret, but both stay server-side: POST
// /api/drive/google/accounts/:id/picker-session hands them out, so a web bundle
// built without the Picker holds neither. Either unset answers 503
// `picker-not-configured`. Read at request time.
export function googlePickerConfig(): { developerKey: string; appId: string } | null {
  const developerKey = (process.env.GOOGLE_PICKER_API_KEY ?? "").trim();
  const appId = (process.env.GOOGLE_CLOUD_PROJECT_NUMBER ?? "").trim();
  return developerKey !== "" && appId !== "" ? { developerKey, appId } : null;
}
// Drive file summaries and summary search — step D4 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine). It
// acts only while DRIVE_ENABLED is on too, and only on files whose provider is
// visible (for a Klorn file: KLORN_DRIVE_ENABLED and OBJECT_STORAGE_ENABLED).
// While off: no upload enqueues a summary, the summary job claims nothing, POST
// /api/drive/files/:id/summarize answers Fastify's default 404, the file
// response carries no `summary` and the search matches names only. Read at
// request and job time with the same lenient truthy parse.
export function driveSummariesEnabled(): boolean {
  return flagMode("DRIVE_SUMMARIES_ENABLED") !== "off";
}
// IMAP flag actions (read, unread, star) for Naver and iCloud — step B1 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine). While
// OFF, mail/providers/dispatch.ts routes NAVER and ICLOUD to the unsupported
// refusal exactly as before (501 at the routes). Generic IMAP stays unsupported
// either way. Read at request time (PROVIDER_INBOX_SELECTOR_ENABLED precedent)
// with the same lenient truthy parse, so a flip needs no redeploy.
export function imapActionsEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.IMAP_ACTIONS_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Send, reply and drafts for Naver and iCloud over SMTP and IMAP — step B3 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine) and
// independent of IMAP_ACTIONS_ENABLED. While OFF, mail/providers/dispatch.ts
// leaves NAVER and ICLOUD `sendEmail`, `createDraft` and `getReplyHeaders` as the
// unsupported stubs, exactly as before. ICLOUD additionally needs
// ICLOUD_INBOX_ENABLED (the CASA surface freeze). Generic IMAP stays unsupported
// either way. Read at request time (PROVIDER_INBOX_SELECTOR_ENABLED precedent)
// with the same lenient truthy parse, so a flip needs no redeploy.
export function imapSendEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.IMAP_SEND_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Generic IMAP with a user-supplied host — step B4 of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine) and it
// stays off until the security review of its SSRF design (resolve-then-pin) signs
// off. While OFF, every /api/generic-imap route answers the cloaked 404, the poll
// never selects IMAP rows, and mail/providers/dispatch.ts leaves a generic mailbox
// on the unsupported stubs whatever IMAP_ACTIONS_ENABLED and
// IMAP_MOVE_ACTIONS_ENABLED say (those two still need to be on as well). Send never
// reaches a generic mailbox. Read at request time (PROVIDER_INBOX_SELECTOR_ENABLED
// precedent) with the same lenient truthy parse, so a flip needs no redeploy.
export function genericImapEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.GENERIC_IMAP_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Linked Google calendar sync — step C2 of docs/providers/unified-platform-plan.md.
// OFF by default (repo doctrine). While unset/false the scheduler's calendar step
// syncs the primary calendar exactly as before: no linked-account lookup, no
// extra Google call, no linked CalendarEvent row. When on, each linked GOOGLE
// calendar account is synced into rows too (same window and caps). Read at
// request time (PROVIDER_INBOX_SELECTOR_ENABLED precedent) with the same
// lenient truthy parse, so a flip needs no redeploy. Turning it off stops the
// syncing; rows already written stay until their account is unlinked.
export function linkedCalendarSyncEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.LINKED_CALENDAR_SYNC_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Removing events cancelled in Google on the next calendar sync — step C2b of
// docs/providers/unified-platform-plan.md. OFF by default (repo doctrine). While
// unset/false every calendar sync (the scheduler cycle, the login init-sync,
// POST /api/calendar/sync, linked accounts included) makes exactly the Google
// calls it always did and removes no row. When on, each sync also asks Google
// which events were cancelled (a second events.list) and deletes their rows and
// resolves their attention items. Read at sync time with the same lenient truthy
// parse, so a flip needs no redeploy. Flipping it is a founder action, after a
// check against a real Google calendar. Turning it off stops the scanning; rows
// already removed stay removed.
export function calendarCancellationSyncEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.CALENDAR_CANCELLATION_SYNC_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Google invitations the user declined. OFF by default (repo doctrine). While
// unset/false a sync writes a row for a declined invitation like any event. When
// on, a sync writes no row for it and removes the row an earlier sync wrote,
// resolving its open attention items (the same removal as C2b's), so the briefing,
// the reminders and the conflict checks stop showing meetings the user said no to.
// Rows only: a live Google read (listEvents callers) still returns them. Google
// only: Outlook and CalDAV do not report the user's answer yet. Read at sync time
// with the same lenient truthy parse. Turning it off lets the next sync write the
// rows again.
export function calendarHideDeclinedEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.CALENDAR_HIDE_DECLINED_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Per-contact calendar co-attendance (pim/coattendance/, attention engine v3
// §3(2)). OFF by default (repo doctrine). While unset/false the sync lists no past
// events and writes nothing to ContactCoAttendance or CoAttendanceMeeting. When on,
// the scheduler queues a background job that, for each Google calendar source
// (primary and linked) at most once per 6 hours, lists the last 30 days and counts
// each ended meeting once per contact: counts and UTC days only, never an attendee
// list (founder decision 2026-11-01).
// Accepts the rollout cohort (flagMode above): "cohort" collects, and the judge
// reads, only for ROLLOUT_COHORT_USER_IDS. Checked per user wherever per-user work
// runs (the queue, the pass, the judge's reader gate). Read per call.
export const CALENDAR_COATTENDANCE_FLAG = "CALENDAR_COATTENDANCE_ENABLED";
export function calendarCoattendanceOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [CALENDAR_COATTENDANCE_FLAG]);
}
// Archive, trash and their inverses for Naver and iCloud over IMAP MOVE — step B2
// of docs/providers/unified-platform-plan.md. OFF by default (repo doctrine) and
// independent of IMAP_ACTIONS_ENABLED and IMAP_SEND_ENABLED. While OFF,
// mail/providers/dispatch.ts leaves NAVER and ICLOUD `trash`, `untrash`,
// `archive` and `unarchive` as the unsupported stubs, exactly as before (501 at
// the routes). ICLOUD additionally needs ICLOUD_INBOX_ENABLED (the CASA surface
// freeze). Generic IMAP stays unsupported either way. Read at request time
// (PROVIDER_INBOX_SELECTOR_ENABLED precedent) with the same lenient truthy parse,
// so a flip needs no redeploy.
export function imapMoveActionsEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.IMAP_MOVE_ACTIONS_ENABLED ?? "").trim().toLowerCase(),
  );
}
// One calendar read path — step C7 of docs/providers/unified-platform-plan.md.
// OFF by default (repo doctrine). While unset/false `list_events` calls Google
// live and `check_calendar_conflicts` asks Google free/busy only, exactly as
// before: no CalendarEvent row is read for either. When on, both read the synced
// CalendarEvent rows through pim/calendar-read.ts (the scope, the dedupe and
// provider/readOnly per event); the conflict check still asks Google free/busy
// as well. The price is freshness: rows are synced about every 15 minutes, and
// an event deleted upstream can stay in them until the sync removes it.
// REACH: the flag changes `listEvents` and `checkConflicts` for EVERY caller, not
// only the chat and the MCP tools: the autonomous agent's list_events and
// check_calendar_conflicts, create_event's enforced conflict check (a booking is
// refused on a row conflict, including a stale one), and the reading pane's
// meeting-context conflict line. Read at request time (PROVIDER_INBOX_SELECTOR_ENABLED
// precedent) with the same lenient truthy parse, so a flip needs no redeploy.
export function unifiedCalendarReadEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.UNIFIED_CALENDAR_READ_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Keyboard triage (productization plan P4) — OFF by default (repo doctrine).
// ONE flag for both halves: the web client learns it from GET /api/auth/me
// (`user.keyboardTriage`) and turns on the hotkey registry, the `?` sheet and
// the optimistic lane move with undo; the API turns on the reversible lane
// override (the override records an undo snapshot and returns an undo token,
// POST /api/inbox/firewall/:id/undo and POST /api/inbox/firewall/email/:emailId
// exist). While OFF the override writes exactly what it wrote before, the two
// new routes 404 like any unknown route, and /me reports false. Takes the
// rollout cohort (flagMode above): `cohort` gives all of it only to
// ROLLOUT_COHORT_USER_IDS, everyone else keeps the flag-off answers. Read at
// request time, so a flip needs no redeploy.
export const KEYBOARD_TRIAGE_FLAGS = ["KEYBOARD_TRIAGE"] as const;
/** Whether anyone has it (on, or the cohort): the hourly sweep and the re-judge clean-up. */
export function keyboardTriageEnabled(): boolean {
  return KEYBOARD_TRIAGE_FLAGS.every((name) => flagMode(name) !== "off");
}
export function keyboardTriageOpenTo(userId: string): boolean {
  return featureOpenTo(userId, KEYBOARD_TRIAGE_FLAGS);
}
// Mail v2 (productization plan P5) — OFF by default (repo doctrine). ONE flag
// for both halves: the web client learns it from GET /api/auth/me
// (`user.mailV2`) and renders /email as the lane-first list (lanes as the
// primary filter, one-badge rows, account facet); the API honours the `tier`
// query param on GET /api/email and serves GET /api/email/lane-counts. While
// OFF the list ignores `tier` (what it did before the param existed), the
// counts route 404s like any unknown route, and /me reports false. Read at
// request time with the same lenient truthy parse as the flags above, so a
// flip needs no redeploy.
export function mailV2Enabled(): boolean {
  return ["true", "1", "yes", "on"].includes((process.env.MAIL_V2 ?? "").trim().toLowerCase());
}
// Zombie web-push eviction — OFF by default (repo doctrine). A subscription the
// push service keeps accepting for, with no service-worker receipt over a long
// run (notify/push-zombie.ts), is ALWAYS flagged `needsResubscribeAt` and the
// web app offers to turn alerts back on. While OFF, pushes to it continue
// (exactly as before); ON stops them, and "Send test" still reaches it so a
// receipt can clear the flag. Read at request time, so a flip needs no redeploy.
// Before flipping: with it ON, a user whose only subscription is flagged gets a
// SKIPPED row instead of an unreceipted ACCEPTED one, so phone escalation
// (PHONE_ESCALATION_ENABLED) no longer dials for their PUSH mail.
export function pushZombieEvictionEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.PUSH_ZOMBIE_EVICTION ?? "").trim().toLowerCase(),
  );
}
// Unified home (productization plan P6/P7) — OFF by default (repo doctrine).
// ONE flag for both halves: the web client learns it from GET /api/auth/me and
// the login/register responses (`user.unifiedHome`) and makes Today (`/today`)
// the home, with the nav Today · Mail · Calendar · Assistant; the API serves
// Today's mail block, which reads mail by lane (see `laneReadsEnabled`). While
// OFF nothing changes: `/inbox` is home and the clients are told false. Read at
// request time with the same lenient truthy parse as the flags above, so a
// flip needs no redeploy.
export function unifiedHomeEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes((process.env.UNIFIED_HOME ?? "").trim().toLowerCase());
}
// Multi-provider first run (productization plan P8) — OFF by default (repo
// doctrine). ONE flag for both halves: the web client learns it from GET
// /api/auth/me and the login/register responses (`user.onboardingV2`) and
// renders /onboarding as the provider grid with the live sync screen; the API
// serves GET /api/providers/available, which tells that grid which providers
// this deployment can connect. While OFF nothing changes: /onboarding is the
// existing four-step flow, the availability route 404s like any unknown route,
// and the clients are told false. Read at request time with the same lenient
// truthy parse as the flags above, so a flip needs no redeploy.
export function onboardingV2Enabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.ONBOARDING_V2 ?? "").trim().toLowerCase(),
  );
}
// The lane reads — `tier` on GET /api/email and GET /api/email/lane-counts —
// have two consumers: Mail v2 (MAIL_V2) and Today (UNIFIED_HOME). Either flag
// turns them on, so Today never depends on Mail v2 having been flipped first;
// with both off the list ignores `tier` and the counts route 404s, as before.
export function laneReadsEnabled(): boolean {
  return mailV2Enabled() || unifiedHomeEnabled();
}
// Calendar redesign Phase 0 (docs/design/redesign-2026-12/calendar.md §11).
// OFF by default (repo doctrine); both take the rollout cohort (flagMode above).
//   - CALENDAR_V2: GET /api/calendar/calendars and /api/calendar/next, and the
//     calendarRef / timeZone / attendees / sendInvites fields of POST and PATCH
//     /api/calendar. While off those routes answer the default 404, even
//     unauthenticated, and the write routes ignore the new fields as before.
//   - SCHEDULING_PANEL: POST /api/calendar/freebusy and /suggest-slots (Find a
//     time) and GET /api/email/:id/scheduling (the mail reader's Schedule panel).
// Read per call: a flip needs no redeploy.
export const CALENDAR_V2_FLAG = "CALENDAR_V2";
export const SCHEDULING_PANEL_FLAG = "SCHEDULING_PANEL";
export const CALENDAR_V2_FLAGS = [CALENDAR_V2_FLAG] as const;
export const SCHEDULING_PANEL_FLAGS = [SCHEDULING_PANEL_FLAG] as const;
export function calendarV2Live(): boolean {
  return flagMode(CALENDAR_V2_FLAG) !== "off";
}
export function calendarV2OpenTo(userId: string): boolean {
  return featureOpenTo(userId, CALENDAR_V2_FLAGS);
}
// Answering invitations (mobile stage 2c): GET and POST /api/calendar/:id/rsvp
// (routes/calendar-rsvp.ts). OFF by default (repo doctrine); cohort-capable.
// While off both answer the default 404, even unauthenticated, so the apps hide
// Accept / Maybe / Decline. Primary Google calendar only (linked accounts are
// read-only). An answer changes only the user's own attendee entry and emails no
// one (sendUpdates "none"), so it is not a floor action: the user can change it
// again from Klorn or Google at any time. Read per call.
export const CALENDAR_RSVP_FLAG = "CALENDAR_RSVP_ENABLED";
export const CALENDAR_RSVP_FLAGS = [CALENDAR_RSVP_FLAG] as const;
export function calendarRsvpLive(): boolean {
  return flagMode(CALENDAR_RSVP_FLAG) !== "off";
}
export function schedulingPanelLive(): boolean {
  return flagMode(SCHEDULING_PANEL_FLAG) !== "off";
}
export function schedulingPanelOpenTo(userId: string): boolean {
  return featureOpenTo(userId, SCHEDULING_PANEL_FLAGS);
}
// MCP write tools — API key permission level and the MCP write set (steps A1
// and A2a of docs/providers/unified-platform-plan.md). OFF by default (repo
// doctrine). It gates minting a read-write API key, using one, the MCP-only
// write tools (mark_read today) and every audit write they cause: while OFF,
// POST /api/keys ignores the permission field (every new key is read), a stored
// read-write key acts as read at the MCP endpoint, no write tool is listed or
// callable, and nothing is inserted into McpWriteAudit on any path. Read at
// request time (PROVIDER_INBOX_SELECTOR_ENABLED precedent) with the same
// lenient truthy parse, so a flip needs no redeploy. The gate and the refused-
// call audit re-read it themselves (defence in depth).
export function mcpWriteToolsEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.MCP_WRITE_TOOLS_ENABLED ?? "").trim().toLowerCase(),
  );
}
// MCP OAuth 2.1 authorisation server — step A7, docs/mcp/oauth-authorization-
// server.md. OFF by default. While off, every discovery and /api/mcp-oauth
// route answers an unregistered route's 404 and POST /api/mcp accepts API keys
// only, exactly as before. It also needs a valid MCP_OAUTH_ISSUER
// (mcp-oauth/config.ts): flag on with a bad issuer still means dark. Read at
// request time with the same lenient truthy parse.
export function mcpOAuthEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.MCP_OAUTH_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Object storage (step D1 of docs/providers/unified-platform-plan.md) — the
// S3-compatible bucket behind the Klorn drive (D3), file summaries (D4) and
// mailbox attachments (E4). OFF by default (repo doctrine). While OFF nothing in
// storage/ loads the S3 client, builds one, reads the value of an
// OBJECT_STORAGE_* variable or opens a connection, and the account purge does
// not touch storage. While ON, the OBJECT_STORAGE_* variables are validated at
// startup and on first use, and deleting an account (or its data) first records
// a pending purge of that user's objects, then tries the bucket; a failure no
// longer blocks the deletion, an hourly sweep finishes it (step D3). Do not turn
// it back OFF once objects exist: a purge would then skip them. Startup warns ([STORAGE]) when
// the flag is OFF and a bucket is still configured. Kill switches belong to the
// features built on top (D3, E4). Read at request time
// (PROVIDER_INBOX_SELECTOR_ENABLED precedent) with the same lenient truthy
// parse. D1 ships no route and no UI, so the flag alone changes nothing a user
// can see.
export function objectStorageEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.OBJECT_STORAGE_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Social LOGIN providers beyond Google (Sign in with Apple, Naver OAuth) —
// OFF by default (repo doctrine). While OFF, every /api/auth/apple/* and
// /api/auth/naver/* route 404s with the same cloak as the dark IMAP providers
// and GET /api/auth/providers omits them, so neither the DAST-scanned surface
// nor the login page changes until the provider apps are registered and the
// flags flip. Read at request time with the lenient truthy parse.
/// Team mode (saved teams + whole-team availability + invite-carrying
/// drafts) is a PAID team-tier capability (founder, 2026-08-20). No team
/// plan exists yet, so it ships DARK behind this flag; when team pricing
/// lands, replace call sites with a plan check (planHasFeature "team") —
/// the env flag then becomes the kill switch, not the seat gate.
export function teamModeEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.TEAM_MODE_ENABLED ?? "").trim().toLowerCase(),
  );
}

// Klorn Teams v1 (src/org/, routes/orgs.ts): organizations, seats, invites,
// org free/busy and admin ceilings (docs/design/pricing-tiers.md "Team
// (company) plan"). OFF by default (repo doctrine). Takes the rollout cohort
// (flagMode above): `cohort` opens it only to ROLLOUT_COHORT_USER_IDS. While
// off every /api/orgs route answers the default 404, even unauthenticated; no
// seat is entitled (org/effective-tier.ts) and no org ceiling applies
// (org/ceilings.ts), so turning it off is the kill switch for the whole plan.
// Separate from TEAM_MODE_ENABLED, which gates the per-user saved teams.
export const TEAMS_FLAG = "TEAMS_ENABLED";
export function teamsLive(): boolean {
  return flagMode(TEAMS_FLAG) !== "off";
}
export function teamsOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [TEAMS_FLAG]);
}
// Profile photos (src/profile-photo/): a person's own photo, shown beside their
// proven mail to the people they chose. OFF by default (repo doctrine). Takes
// the rollout cohort; read per call. The pictures are in the database, so no
// service is needed. Photos are for companies on the team plan, so they also
// need TEAMS_ENABLED (profile-photo/company.ts). While closed every route answers the default 404 and `/me` reports `user.profilePhotos: false`.
export const PROFILE_PHOTOS_FLAG = "PROFILE_PHOTOS_ENABLED";
export function profilePhotosLive(): boolean {
  return flagMode(PROFILE_PHOTOS_FLAG) !== "off";
}
export function profilePhotosOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [PROFILE_PHOTOS_FLAG]);
}
// Time zone travel prompt (calendar/chat accuracy plan, R13 under D7): when an
// account pinned a zone (MANUAL) and the device reports another, the web
// offers "Use device time zone". The zone is the device's own (location-based
// on the OS) — no geolocation, no IP lookup. Web-only: the server learns
// nothing new, so the flag's only reader is GET /api/auth/me. OFF by default
// (repo doctrine); takes the rollout cohort (flagMode above); read per call.
export const TIME_ZONE_TRAVEL_PROMPT_FLAG = "TIME_ZONE_TRAVEL_PROMPT";
export function timeZoneTravelPromptOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [TIME_ZONE_TRAVEL_PROMPT_FLAG]);
}
/** The team_availability tool: saved teams (team mode) or organization members. */
export function teamAvailabilityOpenTo(userId: string): boolean {
  return teamModeEnabled() || teamsOpenTo(userId);
}

// Smart actions (routes/smart-actions.ts): "Draft reply → Send" and "Add to
// calendar" one-tap flows from the briefing picks and the mail reader. OFF by
// default (repo doctrine). Takes the rollout cohort (flagMode above): `cohort`
// opens the routes and `user.smartActions` only to ROLLOUT_COHORT_USER_IDS.
// While off every /api/smart-actions route answers the default 404, even
// unauthenticated. Read per call, so a flip needs no redeploy.
export const SMART_ACTIONS_FLAG = "SMART_ACTIONS_ENABLED";
export function smartActionsLive(): boolean {
  return flagMode(SMART_ACTIONS_FLAG) !== "off";
}
export function smartActionsOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [SMART_ACTIONS_FLAG]);
}

// Klorn Vault (routes/vault-export.ts): the user's own lanes, senders,
// commitments and one note per mail as an Obsidian-compatible markdown zip,
// streamed and stored nowhere. OFF by default (repo doctrine). Takes the rollout
// cohort (flagMode above): `cohort` opens the route and `user.vaultExport` only
// to ROLLOUT_COHORT_USER_IDS. While off the route answers the default 404, even
// unauthenticated. Read per call, so a flip needs no redeploy.
export const VAULT_EXPORT_FLAG = "VAULT_EXPORT_ENABLED";
export function vaultExportLive(): boolean {
  return flagMode(VAULT_EXPORT_FLAG) !== "off";
}
export function vaultExportOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [VAULT_EXPORT_FLAG]);
}

// Rules DSL (routes/rules-dsl.ts, docs/design/rules-dsl.md): the user's lane
// pins as editable text with validate, dry-run and apply. OFF by default (repo
// doctrine). Takes the rollout cohort (flagMode above): `cohort` opens the
// routes and `user.rulesDsl` only to ROLLOUT_COHORT_USER_IDS. While off the
// routes answer the default 404, even unauthenticated. Read per call, so a flip
// needs no redeploy.
export const RULES_DSL_FLAG = "RULES_DSL_ENABLED";
export function rulesDslLive(): boolean {
  return flagMode(RULES_DSL_FLAG) !== "off";
}
export function rulesDslOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [RULES_DSL_FLAG]);
}

// Mail cleanup actions (docs/design/mail-cleanup-actions.md, PR2): the action
// service, its ledger and plans behind /api/email/actions. OFF by default (repo
// doctrine). Takes the rollout cohort (flagMode above): `cohort` opens the routes
// and `user.mailCleanup` only to ROLLOUT_COHORT_USER_IDS. While off the routes
// answer the default 404, even unauthenticated. Report spam / not spam also need
// MAIL_SPAM_ACTIONS_ENABLED (`user.mailSpamActions`). Read per call: a flip needs
// no redeploy. The existing single and bulk mail routes never read these.
export const MAIL_CLEANUP_FLAG = "MAIL_CLEANUP_ENABLED";
export const MAIL_SPAM_ACTIONS_FLAG = "MAIL_SPAM_ACTIONS_ENABLED";
export const MAIL_CLEANUP_FLAGS = [MAIL_CLEANUP_FLAG] as const;
export const MAIL_SPAM_ACTION_FLAGS = [MAIL_CLEANUP_FLAG, MAIL_SPAM_ACTIONS_FLAG] as const;
export function mailCleanupLive(): boolean {
  return flagMode(MAIL_CLEANUP_FLAG) !== "off";
}
export function mailCleanupOpenTo(userId: string): boolean {
  return featureOpenTo(userId, MAIL_CLEANUP_FLAGS);
}
export function mailSpamActionsOpenTo(userId: string): boolean {
  return featureOpenTo(userId, MAIL_SPAM_ACTION_FLAGS);
}

// Sender block (docs/design/mail-cleanup-actions.md, PR4): routes under
// /api/email/senders/blocks, and Klorn moving a blocked sender's mail as it
// arrives. Needs MAIL_CLEANUP_ENABLED and MAIL_SPAM_ACTIONS_ENABLED too: a block
// moves mail through the action service, records it in the clean-up ledger, is
// undone through /api/email/actions, and moves to Spam by default (decision 1).
// OFF by default (repo doctrine), cohort-capable; `/me` → `user.senderBlock`.
// While off the routes answer the default 404, even unauthenticated, and no
// arriving mail is looked up against blocks. Read per call.
export const SENDER_BLOCK_FLAG = "SENDER_BLOCK_ENABLED";
export const SENDER_BLOCK_FLAGS = [
  MAIL_CLEANUP_FLAG,
  MAIL_SPAM_ACTIONS_FLAG,
  SENDER_BLOCK_FLAG,
] as const;
export function senderBlockLive(): boolean {
  return SENDER_BLOCK_FLAGS.every((name) => flagMode(name) !== "off");
}
export function senderBlockOpenTo(userId: string): boolean {
  return featureOpenTo(userId, SENDER_BLOCK_FLAGS);
}

// Ring for every mail with a live sign-in code, not only those the judge calls
// urgent (judge/firewall-push.ts pushForCodeEmail). OFF by default (repo
// doctrine), cohort-capable, read per call. Off: a code mail rings exactly when
// it did before; copying a code from a notification does not depend on it.
export const CODE_MAIL_RING_FLAG = "CODE_MAIL_RING_ENABLED";
export function codeMailRingOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [CODE_MAIL_RING_FLAG]);
}

// The line in a sign-in code's mail and on /code that offers to turn on the
// 10-minute delete (mail/mail-notes.ts). OFF by default (repo doctrine),
// cohort-capable, read per call. It also needs MAIL_AUTO_TIDY_ENABLED open to the
// same user, whose own switch the button turns on.
export const CODE_TIDY_OFFER_FLAG = "CODE_TIDY_OFFER_ENABLED";
export function codeTidyOfferOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [CODE_TIDY_OFFER_FLAG, "MAIL_AUTO_TIDY_ENABLED"]);
}

// Coupons, credits and gifts a mail gave the user, kept on Home with one reminder
// (mail/kept-coupons.ts). OFF by default (repo doctrine), cohort-capable, read per
// call. Off: no mail is read for one, no reminder goes out, /api/coupons is a 404
// and `/me` reports `user.couponKeep: false`.
export const COUPON_KEEP_FLAG = "COUPON_KEEP_ENABLED";
export function couponKeepReach(): CohortRestriction {
  return cohortRestriction([COUPON_KEEP_FLAG]);
}
export function couponKeepOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [COUPON_KEEP_FLAG]);
}
export function couponKeepLive(): boolean {
  return flagMode(COUPON_KEEP_FLAG) !== "off";
}

// "₩84,000 more than last month" above a recurring bill that is clearly higher than
// the user's own earlier ones (mail/bill-note.ts). OFF by default (repo doctrine),
// cohort-capable, read per call. Off: no bill is read and no earlier mail is looked up.
export const BILL_COMPARE_FLAG = "BILL_COMPARE_ENABLED";
export function billCompareOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [BILL_COMPARE_FLAG]);
}

export function billCompareLive(): boolean {
  return flagMode(BILL_COMPARE_FLAG) !== "off";
}

// One short question to the cheap model about a mail that may hold a coupon or a
// recurring bill (mail/value-ask.ts), beside the rules of the two switches above. OFF by
// default (repo doctrine), cohort-capable, read per call. Off: no call, and answers
// given before are not used. Each call counts into the user's own daily allowance; the
// measured price is about $0.17 per 1,000 mails asked about.
export const VALUE_MODEL_READ_FLAG = "VALUE_MODEL_READ_ENABLED";
export function valueAskOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [VALUE_MODEL_READ_FLAG]);
}
/** Whether a new mail may be asked about: the question serves these two only. */
export function valueAskMayRun(userId: string): boolean {
  return valueAskOpenTo(userId) && (couponKeepOpenTo(userId) || billCompareOpenTo(userId));
}

/** Whether an open mail may carry one of Klorn's own lines (mail/mail-notes.ts). */
export function mailNotesOpenTo(userId: string): boolean {
  return codeTidyOfferOpenTo(userId) || billCompareOpenTo(userId) || couponKeepOpenTo(userId);
}
export function mailNotesLive(): boolean {
  return flagMode(CODE_TIDY_OFFER_FLAG) !== "off" || billCompareLive() || couponKeepLive();
}

// "Mark as done" on a Gmail thread in Today's customer replies
// (mail/today-customer-replies.ts). OFF by default (repo doctrine),
// cohort-capable, read per call. Off: only an IMAP mail can be closed by hand,
// as before, and a Gmail row is never offered the control.
export const CUSTOMER_REPLY_GMAIL_DONE_FLAG = "CUSTOMER_REPLY_GMAIL_DONE_ENABLED";
export function customerReplyGmailDoneOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [CUSTOMER_REPLY_GMAIL_DONE_FLAG]);
}

// Why a request left Today's customer replies (mail/customer-reply-closed-log.ts):
// one row of reason and mail id, no mail text. OFF by default (repo doctrine),
// cohort-capable, read per call. Off: nothing is recorded.
export const CUSTOMER_REPLY_CLOSED_LOG_FLAG = "CUSTOMER_REPLY_CLOSED_LOG_ENABLED";
export function customerReplyClosedLogOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [CUSTOMER_REPLY_CLOSED_LOG_FLAG]);
}

// Mail from a website's contact form in Today's customer replies, answered at the
// visitor's own address (mail/website-form-reply.ts). OFF by default (repo
// doctrine), cohort-capable, read per call. It needs QUOTE_REQUEST_MODEL_READ_ENABLED
// open to the same user: only the model says whether a form asks for a price.
export const QUOTE_REQUEST_FORMS_FLAG = "QUOTE_REQUEST_FORMS_ENABLED";
export function quoteRequestFormsOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [QUOTE_REQUEST_FORMS_FLAG, "QUOTE_REQUEST_MODEL_READ_ENABLED"]);
}

// Outlook mail in Today's customer replies (mail/today-customer-replies.ts).
// OFF by default (repo doctrine), cohort-capable, read per call; it also needs
// OUTLOOK_INBOX_ENABLED, the outer gate of every Outlook mail path. Off: an
// Outlook mailbox takes no part in the list, as before.
export const CUSTOMER_REPLY_OUTLOOK_FLAG = "CUSTOMER_REPLY_OUTLOOK_ENABLED";
export function customerReplyOutlookOpenTo(userId: string): boolean {
  return outlookInboxEnabled() && featureOpenTo(userId, [CUSTOMER_REPLY_OUTLOOK_FLAG]);
}

// Chinese customer requests in Today's customer replies
// (mail/customer-request-zh.ts). OFF by default (repo doctrine),
// cohort-capable, read per call. Whether a mail asks for a quote is the model
// read's to say (QUOTE_REQUEST_MODEL_READ_ENABLED); this one adds the deadline
// it states, and a known customer's mail that wants an answer by a stated time.
export const CUSTOMER_REPLY_CHINESE_FLAG = "CUSTOMER_REPLY_CHINESE_ENABLED";
export function customerReplyChineseOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [CUSTOMER_REPLY_CHINESE_FLAG]);
}

// Mail auto-tidy (docs/superpowers/plans/2026-12-24-mail-auto-tidy.md). OFF by
// default (repo doctrine), cohort-capable. It only opens the feature: mail is
// moved to Trash for users who also turned on their own switch
// (AutomationConfig.autoTidyPromotions / autoTidyCodes). While off, no step
// runs, no auto-tidy column is read or stamped and /api/email/tidy is a 404.
// Read per call: a flip needs no redeploy.
export const MAIL_AUTO_TIDY_FLAG = "MAIL_AUTO_TIDY_ENABLED";
export function mailAutoTidyReach(): CohortRestriction {
  return cohortRestriction([MAIL_AUTO_TIDY_FLAG]);
}
export function mailAutoTidyOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [MAIL_AUTO_TIDY_FLAG]);
}
export function mailAutoTidyLive(): boolean {
  return mailAutoTidyReach().kind !== "none";
}

// Unsubscribe for every provider (docs/design/mail-cleanup-actions.md, PR5). OFF
// by default (repo doctrine); takes the rollout cohort like the flags above.
//   - LIST_UNSUBSCRIBE_ALL_PROVIDERS alone: the IMAP poll also fetches the
//     List-Unsubscribe headers, and an Outlook mail's headers are read lazily
//     (when the reader opens it or an unsubscribe is asked for), so the existing
//     Unsubscribe works for those accounts too. Off: both are exactly as before.
//   - With MAIL_CLEANUP_ENABLED as well (`user.unsubscribeActions`): the
//     combined "unsubscribe + archive existing" route under /api/email/senders,
//     its ledger entries; and with BULK_UNSUBSCRIBE_ENABLED too, the
//     Subscriptions page's multi-select. While any is off those routes answer the
//     default 404, even unauthenticated. Read per call: a flip needs no redeploy.
export const LIST_UNSUBSCRIBE_FLAG = "LIST_UNSUBSCRIBE_ALL_PROVIDERS";
export const LIST_UNSUBSCRIBE_FLAGS = [LIST_UNSUBSCRIBE_FLAG] as const;
export const UNSUBSCRIBE_ACTION_FLAGS = [MAIL_CLEANUP_FLAG, LIST_UNSUBSCRIBE_FLAG] as const;
export const BULK_SENDER_UNSUBSCRIBE_FLAGS = [
  BULK_UNSUBSCRIBE_FLAG,
  MAIL_CLEANUP_FLAG,
  LIST_UNSUBSCRIBE_FLAG,
] as const;
export function listUnsubscribeAllOpenTo(userId: string): boolean {
  return featureOpenTo(userId, LIST_UNSUBSCRIBE_FLAGS);
}
/** None of the combined action's flags is off: its routes exist. */
export function unsubscribeActionsLive(): boolean {
  return UNSUBSCRIBE_ACTION_FLAGS.every((name) => flagMode(name) !== "off");
}
export function unsubscribeActionsOpenTo(userId: string): boolean {
  return featureOpenTo(userId, UNSUBSCRIBE_ACTION_FLAGS);
}
export function bulkSenderUnsubscribeLive(): boolean {
  return BULK_SENDER_UNSUBSCRIBE_FLAGS.every((name) => flagMode(name) !== "off");
}
export function bulkSenderUnsubscribeOpenTo(userId: string): boolean {
  return featureOpenTo(userId, BULK_SENDER_UNSUBSCRIBE_FLAGS);
}

/** "Clear all advertising" (mail/clear-ads.ts): part of the new plans, on the clean-up service. */
export function clearAdsOpenTo(userId: string): boolean {
  return plansV2OpenTo(userId) && mailCleanupOpenTo(userId);
}

// Chat mail actions (docs/design/mail-cleanup-actions.md, PR6): the assistant may
// PROPOSE a clean-up (a plan the user confirms on a card, or with a Telegram
// button); nothing runs from the model loop. Needs MAIL_CLEANUP_ENABLED too (a
// plan is the clean-up service's). Each kind also needs its own flags: spam /
// not spam MAIL_SPAM_ACTIONS_ENABLED, block the sender-block flags, unsubscribe
// the unsubscribe-action flags. OFF by default (repo doctrine), cohort-capable;
// `/me` → `user.chatMailActions`. While off the chat offers no such tool, its
// prompt is unchanged, and the confirm routes answer the default 404, even
// unauthenticated. Read per call.
export const CHAT_MAIL_ACTIONS_FLAG = "CHAT_MAIL_ACTIONS_ENABLED";
export const CHAT_MAIL_ACTION_FLAGS = [MAIL_CLEANUP_FLAG, CHAT_MAIL_ACTIONS_FLAG] as const;
export function chatMailActionsLive(): boolean {
  return CHAT_MAIL_ACTION_FLAGS.every((name) => flagMode(name) !== "off");
}
export function chatMailActionsOpenTo(userId: string): boolean {
  return featureOpenTo(userId, CHAT_MAIL_ACTION_FLAGS);
}

// Slack integration v1 (docs/providers/slack.md): an internal Slack app per
// user, read-and-judge only. OFF by default (repo doctrine). `cohort` opens
// the routes, the events webhook and `user.slack` only to
// ROLLOUT_COHORT_USER_IDS. While off every /api/slack route answers the
// default 404, even unauthenticated. Read per call: a flip needs no redeploy.
export const SLACK_FLAG = "SLACK_ENABLED";
export const SLACK_FLAGS = [SLACK_FLAG] as const;
export function slackLive(): boolean {
  return flagMode(SLACK_FLAG) !== "off";
}
export function slackOpenTo(userId: string): boolean {
  return featureOpenTo(userId, SLACK_FLAGS);
}

// NT0 reply-wait reminder (notification redesign, decided 2026-11-17): the
// unanswered (48h) and follow-up (72h) reminders of agentcore/proactive-actions.ts
// become ONE "wait" reminder, read most-important-first, sent in the user-local
// morning window and never during their quiet hours. The overdue-task and
// deadline (D-3) reminders move to the same window (notify/morning-window.ts):
// one timing decision for every once-a-day reminder, so none rings just after
// local midnight. OFF by default (repo doctrine): all of them then keep their
// old timing (the first tick of the user's local day). `cohort` opens it only
// to ROLLOUT_COHORT_USER_IDS. Read per tick: a flip needs no redeploy.
export const WAIT_DIGEST_FLAG = "NOTIFY_WAIT_DIGEST";
export function waitDigestOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [WAIT_DIGEST_FLAG]);
}

// NT0 push content (decided 2026-11-17): a mail's verified quote (NC1,
// notify/notification-reason.ts) in a push body, and a meeting's join link in
// the APNs / FCM payload and the proactive meeting heads-up's push body. Both
// are mail or meeting content travelling through Apple's and Google's push
// services; a mail push otherwise carries the sender, the subject and the
// judge's short reason. OFF by default (repo doctrine): the push body's second
// line is that short reason. Every channel follows it, so all surfaces read the
// same (decision N1). `cohort` opens it only to ROLLOUT_COHORT_USER_IDS.
export const PUSH_QUOTE_FLAG = "NOTIFY_PUSH_QUOTE";
export function pushQuoteOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [PUSH_QUOTE_FLAG]);
}

// NT0 push presentation (decided 2026-11-17): APNs `thread-id`, `subtitle`
// (the subject, so the body is the one-line request only),
// `interruption-level` (time-sensitive for push / meet, passive for wait,
// digest and brief), `relevance-score`, and `apns-priority` 5 for a passive
// kind; and the NT0 copy of the meet, brief, agent and acct device pushes on
// every channel (notify/kind-push-copy.ts), so every presentation change flips
// together. OFF by default: the APNs alert stays { title, body } at priority 10
// and those pushes keep their old text.
// The structured custom keys (contract NotificationPresentation) ship either
// way; a client that does not read them is unaffected.
export const PUSH_PRESENTATION_FLAG = "NOTIFY_PUSH_PRESENTATION";
export function pushPresentationOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [PUSH_PRESENTATION_FLAG]);
}

// KakaoTalk chat-export import v1 (docs/providers/kakaotalk-import.md): the
// user uploads one exported chat; Klorn suggests commitments from its recent
// window. OFF by default (repo doctrine). `cohort` opens the routes, the
// processing pass and `user.kakaoImport` only to ROLLOUT_COHORT_USER_IDS.
// While off every /api/kakao-import route answers the default 404, even
// unauthenticated. Read per call: a flip needs no redeploy.
export const KAKAO_IMPORT_FLAG = "KAKAO_IMPORT_ENABLED";
export const KAKAO_IMPORT_FLAGS = [KAKAO_IMPORT_FLAG] as const;
export function kakaoImportLive(): boolean {
  return flagMode(KAKAO_IMPORT_FLAG) !== "off";
}
export function kakaoImportOpenTo(userId: string): boolean {
  return featureOpenTo(userId, KAKAO_IMPORT_FLAGS);
}

// Shell v3 (docs/design/redesign-2026-12/shell-ia.md §11): the web / Windows
// shell with Today · Mail · Calendar, the Assistant as a right-side panel, and
// Today's "Needs you" list with its one number (GET /api/today/needs-you). OFF
// by default (repo doctrine). It only means something on top of UNIFIED_HOME,
// so it is open to nobody while UNIFIED_HOME is off. `cohort` opens it only to
// ROLLOUT_COHORT_USER_IDS (the founder first, shell-ia.md rollout step 4).
// While closed /api/today/needs-you answers the default 404 and `/me` reports
// `user.shellV3: false`. Read per call: a flip needs no redeploy.
export const SHELL_V3_FLAG = "SHELL_V3";
export const SHELL_V3_FLAGS = [SHELL_V3_FLAG] as const;
export function shellV3Live(): boolean {
  return unifiedHomeEnabled() && flagMode(SHELL_V3_FLAG) !== "off";
}
export function shellV3OpenTo(userId: string): boolean {
  return unifiedHomeEnabled() && featureOpenTo(userId, SHELL_V3_FLAGS);
}

// People home (founder design v10, 2026-12-23): the web / Windows home built
// around the people waiting for an answer, on the deep blue frame, with answer
// choices for the open mail. OFF by default (repo doctrine), and only on top of
// SHELL_V3, whose needs-you list it draws. `cohort` opens it only to
// ROLLOUT_COHORT_USER_IDS. While closed the answer-choices and caution routes
// answer the default 404 and `/me` reports `user.peopleHome: false`. Read per
// call: a flip needs no redeploy.
export const PEOPLE_HOME_FLAG = "PEOPLE_HOME";
export const PEOPLE_HOME_FLAGS = [PEOPLE_HOME_FLAG] as const;
export function peopleHomeLive(): boolean {
  return shellV3Live() && flagMode(PEOPLE_HOME_FLAG) !== "off";
}
export function peopleHomeOpenTo(userId: string): boolean {
  return shellV3OpenTo(userId) && featureOpenTo(userId, PEOPLE_HOME_FLAGS);
}

// Liquid glass (founder, 2026-12-30): the People home's bars, buttons, menus and
// notices as glass over the blue frame. Looks only; nothing else changes. OFF by
// default (repo doctrine), and only on top of PEOPLE_HOME; `cohort` opens it only
// to ROLLOUT_COHORT_USER_IDS. Read per call: a flip needs no redeploy.
export const LIQUID_GLASS_FLAGS = ["LIQUID_GLASS"] as const;
export function liquidGlassOpenTo(userId: string): boolean {
  return peopleHomeOpenTo(userId) && featureOpenTo(userId, LIQUID_GLASS_FLAGS);
}

// The user's own matters in QUEUE, on the People home (judge/queue-mine.ts): at
// most five QUEUE mails that wait for the user's answer or decision, below the
// urgent ones. No lane changes and no model is called. OFF by default (repo
// doctrine), and only on top of PEOPLE_HOME; `cohort` opens it only to
// ROLLOUT_COHORT_USER_IDS. Read per call: a flip needs no redeploy.
export const HOME_QUEUE_MINE_FLAGS = ["HOME_QUEUE_MINE_ENABLED"] as const;
export function homeQueueMineOpenTo(userId: string): boolean {
  return peopleHomeOpenTo(userId) && featureOpenTo(userId, HOME_QUEUE_MINE_FLAGS);
}

// Notes above an opened mail about what it says that does not hold when checked
// (mail/second-look.ts): no such file, no such meeting in the calendar, no such
// request, an agreement only a stranger knows of, gift cards. Rules only, no
// model. OFF by default (repo doctrine); `cohort` opens it only to
// ROLLOUT_COHORT_USER_IDS. Read per call: a flip needs no redeploy.
export const MAIL_SECOND_LOOK_FLAGS = ["MAIL_SECOND_LOOK_ENABLED"] as const;
export function mailSecondLookOpenTo(userId: string): boolean {
  return featureOpenTo(userId, MAIL_SECOND_LOOK_FLAGS);
}

// "Enter" on a sign-in code notification (Windows and Mac apps): one click types
// the code into the field the cursor was in. OFF by default (repo doctrine);
// `cohort` opens it only to ROLLOUT_COHORT_USER_IDS. While closed the routes
// that tell an app to offer it answer the default 404 and the notification keeps
// Copy code alone. Read per call: a flip needs no redeploy.
export const CODE_ENTER_FLAG = "CODE_ENTER";
export const CODE_ENTER_FLAGS = [CODE_ENTER_FLAG] as const;
export function codeEnterLive(): boolean {
  return flagMode(CODE_ENTER_FLAG) !== "off";
}
// The Mac app needs this second one too. It names itself (`app=mac`), so that
// each app opens on its own. OFF by default; `cohort` as above.
export const CODE_ENTER_MAC_FLAG = "CODE_ENTER_MAC";
export const CODE_ENTER_MAC_FLAGS = [CODE_ENTER_MAC_FLAG] as const;
/** `app` is the request's own word: none is Windows, whose released app sends none. */
export function codeEnterOpenTo(userId: string, app: unknown): boolean {
  if (!featureOpenTo(userId, CODE_ENTER_FLAGS)) return false;
  return app === undefined || (app === "mac" && featureOpenTo(userId, CODE_ENTER_MAC_FLAGS));
}

export function appleLoginEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.APPLE_LOGIN_ENABLED ?? "").trim().toLowerCase(),
  );
}
export function naverLoginEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.NAVER_LOGIN_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Manual send receipts — OFF by default (repo doctrine). CLAUDE.md's
// deterministic floor: send / delete / forward always produce an ActionReceipt
// with a payload hash. The agent path does (PendingAction / ActionOutbox,
// verified in tool-executor); the user-initiated POST /api/email/send and
// POST /api/email/:id/reply did not. While ON, both write a SendReceipt row
// (mail/send-receipt.ts) BEFORE calling the provider — a failed write refuses
// the send with 503 — verify the bytes handed to the provider against it, settle
// it with the outcome, and add `receipt` to the success response. While OFF
// neither route touches the table and both answer exactly as before. Needs the
// 20261016010000_send_receipt migration (applied by start.sh before the app
// boots). Read at request time with the same lenient truthy parse.
export function manualSendReceiptsEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.MANUAL_SEND_RECEIPTS_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Android data-only mail pushes — OFF by default (repo doctrine). While ON, a
// MAIL push (one email: emailId set) to an Android device that registered with
// `dataMessages: true` goes out as an FCM data-only message (title and body in
// `data`, `sentAt`, no `notification` block), which the app's native service
// posts with In 1 hour · Done · Review buttons in every app state
// (apps/mobile push/KlornMessagingService.java). Every other push, every other
// device, and every push while OFF stay notification messages exactly as before.
// Needs the 20261017010000_device_push_data_messages migration. Read per send.
export function androidDataPushEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.ANDROID_DATA_PUSH_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Attention aging sweep (hourly): auto-resolve firewall items the user
// already acted on elsewhere + age out SILENT/QUEUE email items. OFF by
// default — what leaves the board is a product decision; flipping is
// deliberate. Read at request time (same lenient parse as the flags above).
export function attentionAgingEnabled(): boolean {
  return ["true", "1", "yes", "on"].includes(
    (process.env.ATTENTION_AGING_ENABLED ?? "").trim().toLowerCase(),
  );
}
// Fail-open is intentional pre-launch, but a lost/typo'd env var in production
// silently makes every paid feature free. Emit a loud startup signal so the
// operator notices a misconfigured deploy rather than discovering it via revenue.
if (process.env.NODE_ENV === "production" && !PAYWALL_ENABLED) {
  console.warn(
    "[PAYWALL] PAYWALL_ENABLED is not 'true' — all gated features are FREE. Set it at launch.",
  );
}
// A trial with a card, granted by the Stripe checkout (trial_period_days). None:
// no price carries a trial, whoever comes to a checkout pays from that day on.
export const TRIAL_DAYS = intEnv("TRIAL_DAYS", 0);
// How long the one trial of Pro without a card runs (PRO_TRIAL_ENABLED above). The
// only place for the number: every text takes it from here or from the end date.
// The public pages are static, so .github/scripts/set-trial-length.mjs writes them.
export const PRO_TRIAL_DAYS = intEnv("PRO_TRIAL_DAYS", 14);
export function checkoutTrialDays(userId: string): number {
  return proTrialOpenTo(userId) ? 0 : TRIAL_DAYS;
}

// ── Feedback adaptor ──────────────────────────────────────────────────
export const FEEDBACK_DISMISS_THRESHOLD = intEnv("FEEDBACK_DISMISS_THRESHOLD", 4);
export const FEEDBACK_WINDOW_DAYS = intEnv("FEEDBACK_WINDOW_DAYS", 30);

// ── Autonomous agent ──────────────────────────────────────────────────
// Scheduler tick. Used to be 1 min, which meant 24 dogfood users × 5–10 LLM
// calls/cycle = 7k–14k calls/hour, blowing through the then-provider's free
// daily cap of 50 within minutes. 10 min is a 10× reduction at the scheduler
// level.
export const AGENT_CHECK_INTERVAL_MS = intEnv("AGENT_CHECK_INTERVAL_MS", 10 * 60_000);
// Hard cap on tool calls per cycle. Used to be 10 which let one cycle fire
// 10 follow-up completions; 3 is enough for "read inbox → classify → propose"
// without runaway fan-out.
export const AGENT_MAX_TOOLS_PER_LOOP = intEnv("AGENT_MAX_TOOLS_PER_LOOP", 3);
export const AGENT_MAX_CONTEXT_ITEMS = intEnv("AGENT_MAX_CONTEXT_ITEMS", 10);
// Skip autonomous-agent cycles for users whose last device activity is older
// than this. Catches the 24-user dogfood case where most accounts never log
// in but still trigger background LLM calls every minute. 24h is conservative
// — anyone who opened the app in the last day still gets full background.
export const AGENT_IDLE_THRESHOLD_MS = intEnv("AGENT_IDLE_THRESHOLD_MS", 24 * 60 * 60 * 1000);

// ── Cost / quota ──────────────────────────────────────────────────────
// Hard cap on LLM spend per user per UTC day, in cents (USD).
// 0 disables the gate. Default is 100¢ = $1.00/day per user — enough for
// briefing + classification + a few agent loops on paid models. Free models
// bypass the gate because their cost-per-token is 0.
export const DAILY_COST_CAP_CENTS = intEnv("DAILY_COST_CAP_CENTS", 100);

// Free-tier daily LLM spend cap (cents), applied ONLY when PAYWALL_ENABLED and
// the user is not entitled (free plan). This is the free tier's "daily N emails"
// limit expressed as cost — ~10¢/day is roughly 50–100 gemini-flash
// classifications, enough to feel Klorn sort + auto-handle your inbox before
// the wall. Entitled users (paid/admin) keep DAILY_COST_CAP_CENTS.
export const FREE_DAILY_COST_CAP_CENTS = intEnv("FREE_DAILY_COST_CAP_CENTS", 10);

// The same for an account in its trial of Pro (PRO_TRIAL_ENABLED): above Free, below
// what a paying account may spend in a day.
export const TRIAL_DAILY_COST_CAP_CENTS = intEnv("TRIAL_DAILY_COST_CAP_CENTS", 30);

// Klorn Teams seat target (pricing-tiers.md: $0.80 / seat / day, POOLED across
// the team). A seat holder's daily cap is the pool (seats x this) minus the
// other seated members' spend today, bounded by the 10x anomaly brake, and
// never below their own plan's cap (billing/team-cost-pool.ts). Read only
// while TEAMS_ENABLED is open to the user.
export const TEAM_SEAT_DAILY_COST_CAP_CENTS = intEnv("TEAM_SEAT_DAILY_COST_CAP_CENTS", 80);

// The AI limit counted per week (billing/ai-week.ts: Monday 00:00 UTC to Monday
// 00:00 UTC) instead of per day, the account's own limit an admin can set
// (billing/account-ai-limit.ts), and one plain bar of the share used
// (billing/ai-share.ts). The daily figures above stay as the safety brake.
// OFF by default, cohort-capable, read per call.
export const AI_WEEKLY_LIMIT_FLAG = "AI_WEEKLY_LIMIT_ENABLED";
export function aiWeeklyLimitOpenTo(userId: string): boolean {
  return featureOpenTo(userId, [AI_WEEKLY_LIMIT_FLAG]) || plansV2OpenTo(userId);
}

// The plans' weekly amounts in cents: seven days of the daily one unless set.
// 0 = no weekly limit, only the daily figure.
export const WEEKLY_COST_CAP_CENTS = intEnv("WEEKLY_COST_CAP_CENTS", DAILY_COST_CAP_CENTS * 7);
export const FREE_WEEKLY_COST_CAP_CENTS = intEnv(
  "FREE_WEEKLY_COST_CAP_CENTS",
  FREE_DAILY_COST_CAP_CENTS * 7,
);
export const TEAM_SEAT_WEEKLY_COST_CAP_CENTS = intEnv(
  "TEAM_SEAT_WEEKLY_COST_CAP_CENTS",
  TEAM_SEAT_DAILY_COST_CAP_CENTS * 7,
);

// The same amounts with PLANS_V2_ENABLED (founder's decision, 31 Dec 2026), in cents
// a week. One day may use WEEKLY_LIMIT_DAY_FACTOR sevenths of it: the brake against
// a runaway loop, which leaves a first day room for everything Free includes.
export const PLAN_WEEKLY_CENTS = {
  FREE: intEnv("PLAN_WEEKLY_CENTS_FREE", 30),
  PRO: intEnv("PLAN_WEEKLY_CENTS_PRO", 200),
  MAX: intEnv("PLAN_WEEKLY_CENTS_MAX", 600),
  TEAM_SEAT: intEnv("PLAN_WEEKLY_CENTS_TEAM_SEAT", 200),
} as const;
export function planDayBrakeCents(weekCents: number): number {
  return Math.min(weekCents, Math.ceil((weekCents * WEEKLY_LIMIT_DAY_FACTOR) / 7));
}

// How many times its daily figure an account may use in one day while the limit
// is weekly. With 1 a single busy day stops the assistant at a low share of the
// week; 3 lets it borrow from the quiet ones, inside the week's limit.
export const WEEKLY_LIMIT_DAY_FACTOR = Math.max(1, intEnv("WEEKLY_LIMIT_DAY_FACTOR", 3));

// Slice of the per-user daily cap that ONLY the firewall judge may spend.
// Chat, agent, briefing and summarize stop at (cap - reserve); the judge may
// use the whole cap. 0 disables the reserve.
//
// 2026-10-15: chat/agent on claude-sonnet-5 spent 101¢ of a 100¢ cap in 21
// minutes, the gate blocked every paid call until UTC midnight, and the judge
// degraded to the keyword fallback — which cannot emit PUSH at all. Mail kept
// being sorted, so nothing looked broken. Each call pre-bills a nominal
// 2000+500 tokens (llm-usage.ts) and the floor is never refunded, so at
// gemini-2.5-flash rates a classification costs ~0.185¢ — 25¢ buys ~135 a day.
// Size it against the mailbox: 25 suits a light inbox, a heavy one needs more.
// Default 0 = OFF. Turning it on narrows what chat/agent may spend, so it is
// a deliberate flip per deploy rather than a behaviour change that arrives
// with an upgrade. Recommended first value: 25.
export const JUDGE_BUDGET_RESERVE_CENTS = intEnv("JUDGE_BUDGET_RESERVE_CENTS", 0);

// The same, as a share of the account's own limit instead of a fixed amount
// (billing/sorting-share.ts). Above 0 it takes the place of the cents above; at
// most half is ever kept. 0 = OFF. Suggested first value: 20.
export const SORTING_SHARE_PERCENT = intEnv("SORTING_SHARE_PERCENT", 0);

// Global hard cap across ALL users + system-initiated calls per UTC day, in
// cents (USD). The per-user gate can't see calls made without a userId
// (background reconcilers, system briefings), so a runaway system loop is
// invisible to it. This ceiling catches the aggregate. 0 disables it.
// Default 5000¢ = $50/day (founder decision 2026-08-10, raised from $10).
// Measured steady state at 100 users is ~$7/day (10k classifications at
// ~$0.00055 each + drafts + briefings — see docs/launch/launch-plan.md), so
// $10 left barely one heavy day of headroom and a spike stopped classifying
// FOR EVERYONE mid-day. A protective ceiling that trips in normal operation
// has stopped protecting and started breaking; $50 keeps ~7x headroom while
// staying fatal-bill-proof.
export const GLOBAL_DAILY_COST_CAP_CENTS = intEnv("GLOBAL_DAILY_COST_CAP_CENTS", 5000);

// Ground-truth usage log (LlmUsageLog, llm-usage.ts). OFF = writes happen
// (prod default). DB-less contexts (CI eval/canary jobs) set "true" so the
// fire-and-forget write doesn't warn + Sentry-capture on every LLM call.
export const LLM_USAGE_LOG_DISABLED = flagMode("LLM_USAGE_LOG_DISABLED") === "on";

// LLM unit economics (billing/llm-unit-economics.ts): what each feature costs
// per Free / Pro user-day and whether the Pro price covers it. OFF by default
// (repo doctrine). While off: LlmUsageLog.billingPlan is not written (no extra
// plan lookup on the LLM path), GET /api/admin/llm-unit-economics answers the
// default 404 and the daily threshold check does nothing. Read per call, so a
// flip needs no redeploy. Admin-only data, so no cohort mode.
export const LLM_UNIT_ECONOMICS_FLAG = "LLM_UNIT_ECONOMICS_ENABLED";
export function llmUnitEconomicsEnabled(): boolean {
  return flagMode(LLM_UNIT_ECONOMICS_FLAG) === "on";
}

// The alert line: a feature whose Klorn-paid cost per user-day (on the days a
// user used it) is above this, for any plan, raises a once-a-day ops alert and
// is marked on the admin page. Cents, default 5¢ = half the Free daily cap.
// Read per call. 0 or less turns the alert off.
export const DEFAULT_LLM_UNIT_COST_ALERT_CENTS = 5;
export function llmUnitCostAlertCents(): number {
  const raw = (process.env.LLM_UNIT_COST_ALERT_CENTS ?? "").trim();
  const cents = Number(raw);
  return raw !== "" && Number.isFinite(cents) ? cents : DEFAULT_LLM_UNIT_COST_ALERT_CENTS;
}

// ── Playground key-free demo ──────────────────────────────────────────
// Server-paid, no-key demo path on POST /api/playground/classify. OFF by
// default (doctrine: new features ship dark) — while false the playground
// behaves exactly as before: bring-your-own-key or 401 key_required.
export const PLAYGROUND_NO_KEY_DEMO_ENABLED = process.env.PLAYGROUND_NO_KEY_DEMO_ENABLED === "true";

// Global daily budget for the key-free demo, in cents (USD), accumulated
// in-memory at 0.01¢ granularity. Default 50¢ = $0.50/day ≈ 260 gemini-flash
// classifications at the measured ~0.19¢ real cost — plenty of top-of-funnel
// demos, fatal-bill-proof. Exhausted ⇒ 429 demo_budget_exhausted and the
// landing falls back to the BYOK key UI.
export const DEMO_DAILY_BUDGET_CENTS = intEnv("DEMO_DAILY_BUDGET_CENTS", 50);

// ── Email classifier ──────────────────────────────────────────────────
export const EMAIL_CLASSIFY_BATCH_SIZE = intEnv("EMAIL_CLASSIFY_BATCH_SIZE", 15);

// First-connect onboarding snapshot: how many most-recent inbox emails to pull
// AND classify on a user's very first sync, so the onboarding "review your
// classifications" step has a real sample to show and label. Env-overridable so
// a founder can widen the sample (e.g. 50/100) for more ground-truth labels
// without a redeploy. Default 30 keeps the prior first-sync behaviour. Each
// email is an LLM classify call, so this rides the same per-user daily cost cap.
export const INIT_SYNC_EMAIL_COUNT = intEnv("INIT_SYNC_EMAIL_COUNT", 30);

// ── Scheduler ─────────────────────────────────────────────────────────
export const SCHEDULER_CHECK_INTERVAL_MS = intEnv("SCHEDULER_CHECK_INTERVAL_MS", 60_000);
// Email sync cadence. Dropped from 3min to 1min so a fresh email is
// classified + (if PUSH-tier) notified within ~1 minute. The scheduler tick
// is 60s, so 60_000 means email sync runs on essentially every tick — the
// practical floor for the poll path. For sub-second delivery, configure Gmail
// Pub/Sub (GMAIL_PUBSUB_TOPIC); the poll is the fallback. Env-overridable for
// self-hosters who want to trade latency for Gmail API quota.
export const SCHEDULER_EMAIL_SYNC_INTERVAL_MS = intEnv(
  "SCHEDULER_EMAIL_SYNC_INTERVAL_MS",
  60 * 1000,
);
export const SCHEDULER_CALENDAR_SYNC_INTERVAL_MS = intEnv(
  "SCHEDULER_CALENDAR_SYNC_INTERVAL_MS",
  15 * 60 * 1000,
);
export const SCHEDULER_RECONCILE_INTERVAL_MS = intEnv(
  "SCHEDULER_RECONCILE_INTERVAL_MS",
  30 * 60 * 1000,
);
// Proactive checks (agentcore/proactive-actions.ts) cadence per user. Default
// 60s = every scheduler tick, exactly as before. They are ~10 small queries per
// user per tick, about half of all database calls the API makes; a host paying
// for outbound traffic can widen it. Up to 5 minutes keeps every meeting
// heads-up (its window is 5 minutes wide); the other checks are once-a-day or
// deduped nudges, so they only move later by at most the interval.
export const PROACTIVE_CHECK_INTERVAL_MS = intEnv("PROACTIVE_CHECK_INTERVAL_MS", 60_000);
// LLM per-user rate limit (token bucket). Protects against runaway loops and
// avoids tripping upstream provider RPM caps. Numbers were chosen for a 20 RPM
// upstream free tier — we cap each user well below so background agents can
// still progress under load.
export const LLM_USER_RPM = intEnv("LLM_USER_RPM", 15);

// Of the shared RPM window, this many slots are reserved for foreground chat —
// background workers (classifier, summarizer, briefing) can never consume them.
// Keeps chat responsive while a mail-sync burst drains through the queue below.
export const LLM_RPM_FOREGROUND_RESERVE = intEnv("LLM_RPM_FOREGROUND_RESERVE", 3);

// How long a BACKGROUND call may wait for a free RPM slot before giving up.
// Before this knob existed, a background call over the RPM cap failed
// instantly — a 58-email sync burst starved the judge and dropped 34 emails to
// the keyword fallback (permanently: fallback rows are never re-judged),
// measured on prod 2026-07-15. Waiting turns that burst into an ordered drain.
// The clock starts at the call's turn: a user's background calls park one at a
// time, oldest first (quota-limiter awaitUserCallSlot).
// 0 restores the old fail-fast behavior (kill switch).
export const LLM_BACKGROUND_RPM_MAX_WAIT_MS = intEnv("LLM_BACKGROUND_RPM_MAX_WAIT_MS", 300_000);

// Daily quota is split into two independent buckets so background workers
// (autonomous-agent, classifier, briefing, pattern-learner) can never starve
// foreground chat. If background exhausts its cap, chat keeps working.
//
// Defaults total 500/user/day (same as before the split); the new property is
// that foreground gets a reserved 300 even when background has burned its 200.
export const LLM_USER_FOREGROUND_DAILY_CAP = intEnv("LLM_USER_FOREGROUND_DAILY_CAP", 300);
export const LLM_USER_BACKGROUND_DAILY_CAP = intEnv("LLM_USER_BACKGROUND_DAILY_CAP", 200);
// Calls the user's OWN provider key serves cost Klorn nothing and are exempt
// from the two counts above (pricing-tiers.md). This is their only daily stop,
// per bucket: a brake against a runaway loop on the user's money, never a plan
// limit. 5,000 is about 1,250 new mails a day at the judge's ~4 calls each.
export const LLM_OWN_KEY_DAILY_BRAKE = intEnv("LLM_OWN_KEY_DAILY_BRAKE", 5000);
// Burst control for background-priority LLM calls (global, not per-user):
// bound concurrency and pace launches so background work can't slam the
// provider's own per-minute quota and cool-down-lock interactive calls too.
export const LLM_BACKGROUND_MAX_CONCURRENT = intEnv("LLM_BACKGROUND_MAX_CONCURRENT", 2);
export const LLM_BACKGROUND_MIN_INTERVAL_MS = intEnv("LLM_BACKGROUND_MIN_INTERVAL_MS", 4_000);
// Legacy env var, kept so existing deployments don't break — when set, it
// overrides the combined-total view used by the deprecated single-bucket API.
const legacyDailyCap = intEnv("LLM_USER_DAILY_CAP", 0);
export const LLM_USER_DAILY_CAP =
  legacyDailyCap > 0
    ? legacyDailyCap
    : LLM_USER_FOREGROUND_DAILY_CAP + LLM_USER_BACKGROUND_DAILY_CAP;

export const SCHEDULER_WATCH_RENEWAL_INTERVAL_MS = intEnv(
  "SCHEDULER_WATCH_RENEWAL_INTERVAL_MS",
  60 * 60 * 1000,
);

// ── v3 facts on every new mail (V3_FACTS_ALL_MAIL) ────────────────────
// The flag itself is read per call (judge/v3/facts-all-mail-flag.ts: off /
// cohort / on, default OFF). These bound what the extraction may take; it
// never draws on the judge reserve and only takes a background pacer slot
// nobody is waiting for (judge/v3/facts-all-mail.ts).
// Extraction calls in flight per process. Also held under the pacer's
// concurrency minus one, so the v2 judge always keeps a slot.
export const V3_FACTS_MAX_IN_FLIGHT = intEnv("V3_FACTS_MAX_IN_FLIGHT", 1);
// Mails waiting for extraction per process. Past this a new mail is skipped
// (logged); the sweep queues it again later.
export const V3_FACTS_QUEUE_MAX = intEnv("V3_FACTS_QUEUE_MAX", 2000);
// Per user per UTC day: mails extracted, and the extraction spend in cents.
export const V3_FACTS_USER_DAILY_MAX = intEnv("V3_FACTS_USER_DAILY_MAX", 300);
export const V3_FACTS_USER_DAILY_CENTS = intEnv("V3_FACTS_USER_DAILY_CENTS", 30);
// All users together per UTC day, in cents (0 = no extraction-only ceiling;
// the global cost ceiling still applies).
export const V3_FACTS_GLOBAL_DAILY_CENTS = intEnv("V3_FACTS_GLOBAL_DAILY_CENTS", 500);
// Share (percent) of the user's background call count (LLM_USER_BACKGROUND_DAILY_CAP)
// and RPM past which extraction stops, so the judge keeps the rest.
export const V3_FACTS_CALL_SHARE_PCT = intEnv("V3_FACTS_CALL_SHARE_PCT", 50);
// Only mail received this recently is extracted (an initial sync of old mail is not "new").
export const V3_FACTS_MAX_AGE_HOURS = intEnv("V3_FACTS_MAX_AGE_HOURS", 72);
// How long a queued mail may wait for a free slot before it is dropped (the sweep retries it).
export const V3_FACTS_MAX_WAIT_MS = intEnv("V3_FACTS_MAX_WAIT_MS", 30 * 60 * 1000);
// Per-user catch-up sweep: judged mail with no facts row (restart, queue drop, wait timeout).
export const V3_FACTS_SWEEP_INTERVAL_MS = intEnv("V3_FACTS_SWEEP_INTERVAL_MS", 10 * 60 * 1000);
