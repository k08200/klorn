/**
 * Pro lifecycle mails (paid-launch B5): the trial-ending reminder sweep and
 * the welcome-to-Pro mail. Builders: mail/pro-lifecycle-emails.ts. Why Klorn
 * sends these at all (Paddle sends no reminder for a 7-day trial): see there.
 *
 * Once only: each mail claims a WebhookEvent id before it sends — the same
 * primary-key claim the webhook's welcome notice uses — so two instances or a
 * re-run sweep never send twice. A send that did not go out (`failed`, or
 * `skipped` because Resend is unconfigured) releases the claim for the next
 * sweep to retry, under the same Resend idempotency key; a `rejected` address
 * keeps it (Resend would refuse it again).
 */

import { plansV2OpenTo, proTrialLive, proTrialOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { type MailSendResult, sendProLifecycleEmail } from "../mail/email.js";
import {
  buildFreeTrialBegunEmail,
  buildFreeTrialEndingEmail,
  buildProWelcomeEmail,
  buildTrialEndingEmail,
  type ProLifecycleEmail,
} from "../mail/pro-lifecycle-emails.js";
import { resolveNotificationLanguage } from "../notify/notification-strings.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { normalizeTimeZone } from "../time-zone.js";

const HOUR_MS = 60 * 60 * 1000;
/** "Two days before the trial ends": the reminder goes out inside this lead. */
export const TRIAL_REMINDER_LEAD_MS = 48 * HOUR_MS;
/** Per sweep. Trials in the window are few; the next hourly sweep takes the rest. */
const SWEEP_BATCH = 100;

type ClaimResult = "claimed" | "taken";

async function claim(id: string): Promise<ClaimResult> {
  try {
    await prisma.webhookEvent.create({ data: { id } });
    return "claimed";
  } catch (err) {
    if ((err as { code?: string })?.code === "P2002") return "taken";
    throw err;
  }
}

/**
 * Give the claim back so the next sweep retries. Never throws: a failed
 * delete must not mask the send's own error. It is reported, because the
 * claim then stays and that trial gets no reminder.
 */
async function release(id: string, userId: string): Promise<void> {
  try {
    await prisma.webhookEvent.deleteMany({ where: { id } });
  } catch (err) {
    logDbFailure("[BILLING] trial-ending claim release failed", err, { ids: { userId } });
    captureDbFailure("[BILLING] trial-ending claim release failed", err, {
      tags: { scope: "billing.trial-ending" },
      extra: { userId },
    });
  }
}

function billingUrl(): string {
  return new URL("/billing", process.env.WEB_URL || "http://localhost:8001").toString();
}

const RECIPIENT_SELECT = {
  id: true,
  email: true,
  name: true,
  automationConfig: { select: { notificationLanguage: true, timezone: true } },
} as const;

interface RecipientRow {
  id: string;
  email: string;
  name: string | null;
  automationConfig: { notificationLanguage: string | null; timezone: string | null } | null;
}

function recipientOf(row: RecipientRow) {
  return {
    language: resolveNotificationLanguage(row.automationConfig?.notificationLanguage),
    email: row.email,
    name: row.name,
    timeZone: normalizeTimeZone(row.automationConfig?.timezone),
    billingUrl: billingUrl(),
  };
}

/** Send under a held claim; release it when the mail did not go out and a retry may. */
async function sendClaimed(
  claimId: string,
  userId: string,
  send: () => Promise<MailSendResult>,
): Promise<MailSendResult> {
  let result: MailSendResult;
  try {
    result = await send();
  } catch (err) {
    await release(claimId, userId);
    throw err;
  }
  if (result === "failed" || result === "skipped") await release(claimId, userId);
  return result;
}

export interface TrialReminderSweep {
  sent: number;
  notSent: number;
  errors: number;
}

/**
 * Remind every trial that ends within TRIAL_REMINDER_LEAD_MS and will renew.
 * A trial with a cancel scheduled is left alone: nothing will be charged, so
 * there is nothing to warn about. One user's failure never stops the rest.
 */
export async function sendTrialEndingReminders(
  now: Date = new Date(),
): Promise<TrialReminderSweep> {
  const rows = await prisma.user.findMany({
    where: {
      subscriptionStatus: "trialing",
      paddleSubscriptionId: { not: null },
      subscriptionCancelAt: null,
      subscriptionRenewsAt: { gt: now, lte: new Date(now.getTime() + TRIAL_REMINDER_LEAD_MS) },
    },
    select: { ...RECIPIENT_SELECT, paddleSubscriptionId: true, subscriptionRenewsAt: true },
    orderBy: { subscriptionRenewsAt: "asc" },
    take: SWEEP_BATCH,
  });

  const due = rows.flatMap((row) =>
    row.paddleSubscriptionId && row.subscriptionRenewsAt
      ? [
          {
            row,
            key: row.paddleSubscriptionId,
            mail: buildTrialEndingEmail(recipientOf(row), row.subscriptionRenewsAt),
          },
        ]
      : [],
  );
  return remindAll([...due, ...(await freeTrialsEnding(now))]);
}

interface DueReminder {
  row: RecipientRow;
  /** What the once-only claim is keyed by: the subscription, or the account. */
  key: string;
  mail: ProLifecycleEmail;
}

/** The trials without a card (pro-trial.ts) that end within the lead, on accounts still Free. */
async function freeTrialsEnding(now: Date): Promise<DueReminder[]> {
  if (!proTrialLive()) return [];
  const rows = await prisma.user.findMany({
    where: {
      plan: "FREE",
      proTrialEndsAt: { gt: now, lte: new Date(now.getTime() + TRIAL_REMINDER_LEAD_MS) },
    },
    select: { ...RECIPIENT_SELECT, proTrialEndsAt: true },
    orderBy: { proTrialEndsAt: "asc" },
    take: SWEEP_BATCH * 10,
  });
  return rows.flatMap((row) =>
    row.proTrialEndsAt && proTrialOpenTo(row.id)
      ? [
          {
            row,
            key: `pro:${row.id}`,
            mail: buildFreeTrialEndingEmail(
              recipientOf(row),
              row.proTrialEndsAt,
              plansV2OpenTo(row.id),
            ),
          },
        ]
      : [],
  );
}

async function remindAll(due: readonly DueReminder[]): Promise<TrialReminderSweep> {
  const tally: TrialReminderSweep = { sent: 0, notSent: 0, errors: 0 };
  for (const { row, key, mail } of due) {
    const claimId = `trial-ending:${key}`;
    try {
      if ((await claim(claimId)) === "taken") continue;
      const result = await sendClaimed(claimId, row.id, () =>
        sendProLifecycleEmail(row.email, mail, { idempotencyKey: `trial-ending/${key}` }),
      );
      if (result === "sent") tally.sent += 1;
      else tally.notSent += 1;
    } catch (err) {
      tally.errors += 1;
      logDbFailure("[BILLING] trial-ending reminder failed", err, { ids: { userId: row.id } });
      captureDbFailure("[BILLING] trial-ending reminder failed", err, {
        tags: { scope: "billing.trial-ending" },
        extra: { userId: row.id },
      });
    }
  }
  return tally;
}

/**
 * The mail that the trial without a card has begun (pro-trial-start.ts), once per
 * account. Never throws: the days run whether or not the mail goes out, and the
 * notice on Home says the same.
 */
export async function sendTrialBegunEmail(userId: string, endsAt: Date): Promise<void> {
  try {
    const claimId = `trial-begun:${userId}`;
    const row = await prisma.user.findUnique({ where: { id: userId }, select: RECIPIENT_SELECT });
    if (!row || (await claim(claimId)) === "taken") return;
    await sendClaimed(claimId, userId, () =>
      sendProLifecycleEmail(
        row.email,
        buildFreeTrialBegunEmail(recipientOf(row), endsAt, plansV2OpenTo(row.id)),
        {
          idempotencyKey: `trial-begun/${userId}`,
        },
      ),
    );
  } catch (err) {
    logDbFailure("[BILLING] trial-begun mail failed", err, { ids: { userId } });
    captureDbFailure("[BILLING] trial-begun mail failed", err, {
      tags: { scope: "billing.trial-begun" },
      extra: { userId },
    });
  }
}

/**
 * The welcome-to-Pro mail for a subscription's first activation. The caller
 * (routes/webhook.ts welcomeToProOnce) already holds the once-per-subscription
 * claim, so this sends at most once per subscription id; a failure is logged
 * and not retried — the in-app welcome notice has already gone out.
 *
 * `trialEndsAt` comes from the activating event, not the stored row: an
 * out-of-order event leaves the row's dates as they were.
 */
export async function sendProWelcomeEmail(
  userId: string,
  subscriptionId: string,
  trialEndsAt: Date | null,
  plan = "PRO",
): Promise<MailSendResult | "noUser"> {
  const row = await prisma.user.findUnique({ where: { id: userId }, select: RECIPIENT_SELECT });
  if (!row) return "noUser";
  const mail = buildProWelcomeEmail(recipientOf(row), trialEndsAt, plan, plansV2OpenTo(userId));
  return sendProLifecycleEmail(row.email, mail, {
    idempotencyKey: `welcome-pro/${subscriptionId}`,
  });
}
