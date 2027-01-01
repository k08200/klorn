/**
 * Weekly signal report (design 2026-08-21, derived from the "weekly digest"
 * expectation in third-party coverage): every Monday, one note + one push per
 * active user with LAST WEEK'S MEASURED NUMBERS — lane inflow, how much was
 * filtered out of the way, corrections made, actions auto-handled. No LLM,
 * no estimates ("time saved" etc. is deliberately absent: we don't measure
 * it, so we don't claim it).
 *
 * Idempotent per ISO week: the Note (userId, dayKey="2026-W34") unique key
 * plus the Notification dedupeKey `weekly:<week>` (create-catch-P2002) mean a
 * scheduler restart or overlapping tick can never double-deliver.
 *
 * Written in the user's notification language (weekly-report-copy.ts).
 *
 * Value receipt for Free (paid-launch B2): a Free user who replied to or
 * archived at least PRO_VALUE_MIN_ACTED of the mails Klorn put in PUSH that
 * week gets one more line — that measured count, then what Pro adds. No price,
 * trial or pointer to a purchase: the report also reaches the native app. Only
 * in the report itself (never the push), so at most once a week, and never
 * for a user who turned the digest category off (the report's own opt-out).
 */

import { isEntitled } from "../billing/stripe.js";
import { prisma } from "../db.js";
import { endIfStopping } from "../handover/stop-signal.js";
import { normalizeTier, TIERS, type Tier } from "../judge/tiers.js";
import {
  type NotificationLanguage,
  resolveNotificationLanguage,
} from "../notify/notification-strings.js";
import { sendPushNotification } from "../notify/push.js";
import { effectivePlans } from "../org/effective-tier.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { WEEKLY_REPORT_COPY } from "./weekly-report-copy.js";

export const WEEK_MS = 7 * 24 * 60 * 60_000;

/** Tiers counted as "filtered out of your way" in the headline percentage. */
const FILTERED_TIERS: readonly Tier[] = ["SILENT", "INFO"];

/** "CALL" is the retired v1 name normalizeTier folds into PUSH, as byTier does. */
const PUSH_SHOWN_TIERS = ["PUSH", "CALL"];

/** PUSH mails replied to or archived in the week before a Free report names what Pro adds. */
export const PRO_VALUE_MIN_ACTED = 3;

/**
 * "Replied to or archived", in Klorn or in the mail provider — exactly what
 * the line says. Opening, snoozing and starring postpone or mark a mail rather
 * than finish it; a dismissal or an unsubscribe says it did not deserve PUSH.
 */
const ACTED_ON = [
  { repliedAt: { not: null } },
  { providerRepliedAt: { not: null } },
  { archivedAt: { not: null } },
  { providerArchivedAt: { not: null } },
];

/** ISO-8601 week key, e.g. "2026-W34". Pure, UTC-based. */
export function isoWeekKey(date: Date): string {
  // Shift to the Thursday of this week (ISO weeks are keyed by Thursday).
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export interface WeeklySignalStats {
  total: number;
  byTier: Record<Tier, number>;
  filtered: number;
  filteredPct: number;
  corrections: number;
  autoActions: number;
  /** PUSH mails judged this week that were replied to or archived (ACTED_ON). */
  pushActedOn: number;
}

/** Last-7-days measured stats for one user. Every number is a real count. */
export async function collectWeeklyStats(userId: string, now: Date): Promise<WeeklySignalStats> {
  const since = new Date(now.getTime() - WEEK_MS);
  const [byShownTier, corrections, autoActions, pushActedOn] = await Promise.all([
    prisma.decisionLabel.groupBy({
      by: ["shownTier"],
      where: { userId, judgedAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.decisionLabel.count({
      where: { userId, outcome: { startsWith: "OVERRIDE:" }, outcomeAt: { gte: since } },
    }),
    prisma.agentLog.count({
      where: { userId, action: "auto_action", createdAt: { gte: since } },
    }),
    prisma.decisionLabel.count({
      where: {
        userId,
        shownTier: { in: PUSH_SHOWN_TIERS },
        judgedAt: { gte: since },
        OR: ACTED_ON,
      },
    }),
  ]);

  const byTier = Object.fromEntries(TIERS.map((t) => [t, 0])) as Record<Tier, number>;
  let total = 0;
  for (const row of byShownTier) {
    const count = row._count._all;
    byTier[normalizeTier(row.shownTier)] += count;
    total += count;
  }
  const filtered = FILTERED_TIERS.reduce((sum, t) => sum + byTier[t], 0);
  const filteredPct = total > 0 ? Math.round((filtered / total) * 100) : 0;
  return { total, byTier, filtered, filteredPct, corrections, autoActions, pushActedOn };
}

/** Note/notification body. Plain measured lines — density over decoration. */
export function formatWeeklyReport(
  stats: WeeklySignalStats,
  language: NotificationLanguage = "en",
  opts: { proValue?: boolean } = {},
): string {
  const copy = WEEKLY_REPORT_COPY[language];
  const lanes = TIERS.filter((t) => stats.byTier[t] > 0)
    .map((t) => `${t} ${stats.byTier[t]}`)
    .join(" · ");
  const lines = [
    copy.triaged(stats.total, lanes),
    copy.filtered(stats.filtered, stats.filteredPct),
  ];
  if (stats.corrections > 0) lines.push(copy.corrections(stats.corrections));
  if (stats.autoActions > 0) lines.push(copy.autoActions(stats.autoActions));
  const body = lines.map((l) => `- ${l}`).join("\n");
  return opts.proValue ? `${body}\n\n${copy.proValue(stats.pushActedOn)}` : body;
}

/** Who gets the Free value line: see the module comment. */
export function showsProValue(
  stats: WeeklySignalStats,
  user: { entitled: boolean; digestOn: boolean },
): boolean {
  return !user.entitled && user.digestOn && stats.pushActedOn >= PRO_VALUE_MIN_ACTED;
}

interface ReportRecipient {
  entitled: boolean;
  digestOn: boolean;
  language: NotificationLanguage;
}

/**
 * Plan, digest opt-in and language for every active user, in three queries
 * however many users there are. A user missing here (deleted mid-sweep) gets
 * the plain report: entitled, so no Pro line. A failed seat lookup keeps the
 * language and opt-in but counts everyone as entitled: falling back to the
 * own plan would show the Pro line to someone a team seat already covers.
 */
async function loadRecipients(userIds: string[]): Promise<Map<string, ReportRecipient>> {
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: {
      id: true,
      plan: true,
      role: true,
      automationConfig: { select: { notifyDailyBriefing: true, notificationLanguage: true } },
    },
  });
  const plans = await effectivePlans(users).catch((err) => {
    logDbFailure("[WEEKLY] seat lookup failed — no Pro line this run", err);
    captureDbFailure("[WEEKLY] seat lookup failed", err, {
      tags: { scope: "automation.weekly-report" },
    });
    return null;
  });
  const out = new Map<string, ReportRecipient>();
  for (const user of users) {
    out.set(user.id, {
      // effective-tier: resolved (plans holds effectivePlans)
      entitled: plans ? isEntitled(plans.get(user.id) ?? user.plan, user.role) : true,
      // No config row yet: the category defaults on (notification-prefs.ts).
      digestOn: user.automationConfig?.notifyDailyBriefing !== false,
      language: resolveNotificationLanguage(user.automationConfig?.notificationLanguage),
    });
  }
  return out;
}

const PLAIN_RECIPIENT: ReportRecipient = { entitled: true, digestOn: true, language: "en" };

/**
 * One user's report: note, notification, push. False when there is nothing to
 * send (an empty week) or it already went this week (the Note's unique key).
 */
async function deliverWeeklyReport(
  userId: string,
  recipient: ReportRecipient,
  week: string,
  now: Date,
): Promise<boolean> {
  const stats = await collectWeeklyStats(userId, now);
  if (stats.total === 0) return false;
  const copy = WEEKLY_REPORT_COPY[recipient.language];
  const content = formatWeeklyReport(stats, recipient.language, {
    proValue: showsProValue(stats, recipient),
  });

  try {
    await prisma.note.create({
      data: { userId, dayKey: week, title: copy.noteTitle(week), content, category: "report" },
      select: { id: true },
    });
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") return false; // already sent this week
    throw err;
  }

  let notificationId: string | null = null;
  try {
    const notification = await prisma.notification.create({
      data: {
        userId,
        type: "email",
        dedupeKey: `weekly:${week}`,
        title: copy.title,
        message: content,
        link: "/inbox",
      },
      select: { id: true },
    });
    notificationId = notification.id;
  } catch (err) {
    if ((err as { code?: string })?.code !== "P2002") throw err;
  }

  // Deliberate category reuse: the weekly report is digest-class content,
  // so the daily_briefing toggle governs both — one switch for digests.
  // The push carries the counts only, never the Pro line.
  await sendPushNotification(
    userId,
    {
      title: copy.title,
      body: copy.pushBody(stats.total, stats.filtered, stats.filteredPct),
      url: "/inbox",
      ...(notificationId ? { notificationId } : {}),
    },
    "daily_briefing",
  );
  return true;
}

/**
 * Deliver this week's report to every user who had ≥1 triaged email in the
 * window. Returns the number of users delivered to. Per-user failures are
 * logged and skipped — one user must never starve the sweep.
 */
export async function sendWeeklySignalReports(now: Date = new Date()): Promise<number> {
  const since = new Date(now.getTime() - WEEK_MS);
  const week = isoWeekKey(now);
  const active = await prisma.decisionLabel.groupBy({
    by: ["userId"],
    where: { judgedAt: { gte: since } },
    _count: { _all: true },
  });
  // Fail-soft: without plans and languages every user still gets the plain
  // English report, as before this lookup existed.
  const recipients = await loadRecipients(active.map((row) => row.userId)).catch((err) => {
    logDbFailure("[WEEKLY] recipient lookup failed — plain reports", err);
    captureDbFailure("[WEEKLY] recipient lookup failed", err, {
      tags: { scope: "automation.weekly-report" },
    });
    return new Map<string, ReportRecipient>();
  });

  let sent = 0;
  for (const { userId } of active) {
    endIfStopping();
    try {
      const recipient = recipients.get(userId) ?? PLAIN_RECIPIENT;
      if (await deliverWeeklyReport(userId, recipient, week, now)) sent++;
    } catch (err) {
      logDbFailure("[WEEKLY] report failed", err, { ids: { userId } });
    }
  }
  return sent;
}
