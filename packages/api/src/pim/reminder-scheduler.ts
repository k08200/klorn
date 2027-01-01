/**
 * Reminder Scheduler — Checks for due reminders and delivers notifications
 *
 * Runs on a 30-second interval:
 * 1. Finds PENDING reminders where remindAt <= now
 * 2. Creates Notification records in DB
 * 3. Pushes real-time notifications via WebSocket
 * 4. Updates reminder status to SENT
 *
 * The checklist's notifications (checklist/ring.ts) run in the same loop, and once
 * more on the second for an item due before the next pass.
 */

import { prisma } from "../db.js";
import { endIfStopping } from "../handover/stop-signal.js";
import { isStillWaitingOn } from "../mail/sent-messages.js";
import { sendPushNotification } from "../notify/push.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { recordSchedulerTick, registerScheduler } from "../scheduler-heartbeat.js";
import { pushNotification } from "../websocket.js";
import { newWork } from "../work-context.js";
import { ringDueItems } from "./checklist/ring.js";
import { mailReminderEmailId, mailReminderSentId, sentMailPath } from "./mail-reminder.js";

let intervalId: ReturnType<typeof setInterval> | null = null;

const CHECK_INTERVAL_MS = 30_000; // 30 seconds
const MAX_DIRECT_TIMER_MS = 5 * 60_000;

type ReminderRecord = {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  remindAt: Date;
};

async function deliverReminder(reminder: ReminderRecord): Promise<boolean> {
  const msg = reminder.description || `Reminder: ${reminder.title}`;
  // A mail's "Later" (pim/mail-reminder.ts) opens that mail: the bell row's
  // link, the push's url and the native deep link all point at it.
  const emailId = mailReminderEmailId(reminder.description);
  const sentId = mailReminderSentId(reminder.description);
  const mailPath = emailId ? `/email/${emailId}` : sentId ? sentMailPath(sentId) : null;

  // The answer came: there is nothing left to be reminded of. Unknown is not an answer.
  if (sentId) {
    const waiting = await isStillWaitingOn(reminder.userId, sentId).catch((err) => {
      captureDbFailure("[REMINDER] waiting-on read failed", err, {
        tags: { scope: "reminder.waiting-on" },
        extra: { reminderId: reminder.id },
      });
      return true;
    });
    if (!waiting) {
      await prisma.reminder.updateMany({
        where: { id: reminder.id, status: "PENDING" },
        data: { status: "DISMISSED" },
      });
      return false;
    }
  }

  const updated = await prisma.reminder.updateMany({
    where: {
      id: reminder.id,
      status: "PENDING",
      remindAt: { lte: new Date() },
    },
    data: { status: "SENT" },
  });
  if (updated.count === 0) return false;

  // We already claimed the reminder (PENDING -> SENT) above. If creating the
  // notification fails now, the reminder would be marked delivered with nothing
  // actually delivered — permanent loss. Revert to PENDING so the next tick
  // retries (a duplicate delivery is strictly better than a lost reminder).
  let notification: Awaited<ReturnType<typeof prisma.notification.create>>;
  try {
    notification = await prisma.notification.create({
      data: {
        userId: reminder.userId,
        type: "reminder",
        title: reminder.title,
        message: msg,
        ...(mailPath ? { link: mailPath } : {}),
        ...(emailId ? { sourceEmailId: emailId } : {}),
      },
    });
  } catch (err) {
    await prisma.reminder
      .updateMany({ where: { id: reminder.id }, data: { status: "PENDING" } })
      .catch(() => {});
    // Facts only: the create's arguments quote the title, which for a mail
    // reminder is the mail's subject, and a Prisma error renders them.
    logDbFailure("[REMINDER] notification create failed, reverted to PENDING", err, {
      level: "error",
      ids: { reminderId: reminder.id },
    });
    captureDbFailure("[REMINDER] notification create failed", err, {
      tags: { scope: "reminder.deliver" },
      extra: { reminderId: reminder.id },
    });
    return false;
  }

  // Push real-time notification via WebSocket
  pushNotification(reminder.userId, {
    id: notification.id,
    type: "reminder",
    title: reminder.title,
    message: msg,
    createdAt: notification.createdAt.toISOString(),
  });

  // Send the push: "system" — no category opt-out, quiet hours apply
  // (push.ts). userSet: the user asked for this one, so the inbound-mail noise
  // heuristic does not veto a subject it quotes. For the same reason it rings
  // against the interrupt bucket (push-bucket.ts): briefings and agent
  // proposals in the ambient bucket must not crowd out a reminder the user set
  // for a time.
  sendPushNotification(
    reminder.userId,
    {
      title: reminder.title,
      body: msg,
      url: mailPath ?? "/chat",
      notificationId: notification.id,
      ...(emailId ? { emailId } : {}),
      userSet: true,
    },
    "system",
    { bucket: "interrupt" },
  ).catch((err) => {
    logDbFailure("[REMINDER] Push delivery failed", err, {
      level: "error",
      ids: { reminderId: reminder.id },
    });
    captureDbFailure("[REMINDER] Push delivery failed", err, {
      tags: { scope: "reminder.push", userId: reminder.userId },
      extra: { reminderId: reminder.id },
    });
  });

  // Id, not title: a mail reminder's title quotes the mail's subject.
  console.log(`[REMINDER] Delivered ${reminder.id} to user ${reminder.userId}`);
  return true;
}

export async function deliverDueReminderById(reminderId: string): Promise<boolean> {
  const reminder = await prisma.reminder.findFirst({
    where: {
      id: reminderId,
      status: "PENDING",
      remindAt: { lte: new Date() },
    },
  });
  if (!reminder) return false;

  return deliverReminder(reminder);
}

export function scheduleReminderDeliveryCheck(reminderId: string, remindAt: Date): boolean {
  const delayMs = remindAt.getTime() - Date.now();
  if (delayMs < 0 || delayMs > MAX_DIRECT_TIMER_MS) return false;

  const timer = setTimeout(() => {
    deliverDueReminderById(reminderId).catch((err) => {
      logDbFailure("[REMINDER] Direct delivery check failed", err, {
        level: "error",
        ids: { reminderId },
      });
      captureDbFailure("[REMINDER] Direct delivery check failed", err, {
        tags: { scope: "reminder.direct-delivery", reminderId },
      });
    });
  }, delayMs + 500);
  timer.unref?.();
  return true;
}

export async function deliverDueReminders(userId?: string): Promise<{
  found: number;
  delivered: number;
}> {
  const now = new Date();

  const dueReminders = await prisma.reminder.findMany({
    where: {
      ...(userId ? { userId } : {}),
      status: "PENDING",
      remindAt: { lte: now },
    },
  });

  if (dueReminders.length === 0) return { found: 0, delivered: 0 };

  console.log(`[REMINDER] Found ${dueReminders.length} due reminder(s)`);

  let delivered = 0;
  for (const reminder of dueReminders) {
    endIfStopping();
    if (await deliverReminder(reminder)) delivered++;
  }

  return { found: dueReminders.length, delivered };
}

async function checkDueReminders() {
  recordSchedulerTick("reminder");
  try {
    await deliverDueReminders();
  } catch (err) {
    logDbFailure("[REMINDER] Scheduler error", err, { level: "error" });
    captureDbFailure("[REMINDER] Scheduler error", err, { tags: { scope: "reminder.scheduler" } });
  }
}

let ringTimer: ReturnType<typeof setTimeout> | null = null;
let ringing = false;

/** The checklist's due items now, then a timer for the next one before the next pass. */
async function ringChecklist(): Promise<void> {
  // A pass still running (a slow push service) covers this one: the next is 30 s away.
  if (ringing) return;
  ringing = true;
  try {
    const now = new Date();
    const { next } = await ringDueItems(now, new Date(now.getTime() + CHECK_INTERVAL_MS));
    if (ringTimer) clearTimeout(ringTimer);
    ringTimer = null;
    if (next && intervalId) {
      ringTimer = setTimeout(newWork(ringChecklist), Math.max(0, next.getTime() - Date.now()) + 50);
      ringTimer.unref?.();
    }
  } catch (err) {
    logDbFailure("[CHECKLIST] sweep failed", err, { level: "error" });
    captureDbFailure("[CHECKLIST] sweep failed", err, { tags: { scope: "checklist.sweep" } });
  } finally {
    ringing = false;
  }
}

async function checkEverything(): Promise<void> {
  await Promise.all([checkDueReminders(), ringChecklist()]);
}

/** Start the reminder scheduler */
export function startReminderScheduler() {
  if (intervalId) return; // already running

  console.log("[REMINDER] Scheduler started (checking every 30s)");
  registerScheduler("reminder", CHECK_INTERVAL_MS);

  // Then check periodically
  intervalId = setInterval(newWork(checkEverything), CHECK_INTERVAL_MS);

  // Run immediately on start
  newWork(checkEverything)();
}

/** Stop the reminder scheduler */
export function stopReminderScheduler() {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    if (ringTimer) clearTimeout(ringTimer);
    ringTimer = null;
    console.log("[REMINDER] Scheduler stopped");
  }
}
