/**
 * The checklist's notification: at the time the person set, once.
 *
 * Task.remindAt is the one thing that rings. The sweep runs in the reminder
 * scheduler's loop (every 30 seconds, and on the second for what is due before the
 * next pass) and does all of this for one user in one transaction:
 *   - it locks the items whose time has come (FOR UPDATE), so of two servers, or
 *     two passes, the second waits and then finds none left;
 *   - finished, deleted and moved items are not among them when the lock is held;
 *   - it clears remindAt and writes the bell row under a dedupeKey that names the
 *     item and the time, so a restart finds the time spent;
 *   - several items due at one time make one bell row and one push.
 *
 * Late: up to LATE_MAX_MS after its time it still rings, once (the server was
 * down). Past that it only shows as overdue in the list. Quiet hours hold it, as
 * they hold urgent mail: nothing is claimed while they last, and what they held
 * rings once when they end. A push the rate limit refused is given back and tried
 * again within the same hour.
 *
 * The person's "Task due" switch, quiet hours and the rate limit are the shared
 * gates of sendPushNotification. With the switch off the bell row stays silent.
 */

import { createHash } from "node:crypto";
import { type CohortRestriction, checklistOpenTo, checklistReach } from "../../config.js";
import { prisma } from "../../db.js";
import { sendPushNotification } from "../../notify/push.js";
import { isWithinQuietHours, lastEndedQuietWindow } from "../../notify/quiet-hours.js";
import { captureDbFailure, logDbFailure } from "../../report-db-failure.js";
import { Semaphore } from "../../semaphore.js";
import { normalizeTimeZone } from "../../time-zone.js";
import { pushNotification } from "../../websocket.js";
import { type RingingItem, ringText } from "./copy.js";
import { CHECKLIST_PATH, itemPath } from "./path.js";
import { followPromises } from "./promises.js";
import { reanchorZone } from "./zone.js";

export const LATE_MAX_MS = 60 * 60_000;
const USERS_PER_SWEEP = 500;
const USERS_AT_ONCE = 8;
/** Held for now, not refused: rate limit, or quiet hours that began a moment ago. */
const HELD = new Set(["rate_limited", "quiet_hours"]);
const NOTIFICATION_TYPE = "task";

interface ClaimedItem extends RingingItem {
  remindLocal: string | null;
}

interface Settings {
  zone: string;
  language: string | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
}

async function settingsOf(userId: string): Promise<Settings> {
  const row = await prisma.automationConfig.findUnique({
    where: { userId },
    select: {
      timezone: true,
      notificationLanguage: true,
      quietHoursStart: true,
      quietHoursEnd: true,
    },
  });
  return {
    zone: normalizeTimeZone(row?.timezone),
    language: row?.notificationLanguage ?? null,
    quietHoursStart: row?.quietHoursStart ?? null,
    quietHoursEnd: row?.quietHoursEnd ?? null,
  };
}

/** Whether a time that has come may still ring now. */
export function stillRings(remindAt: Date, now: Date, s: Omit<Settings, "language">): boolean {
  if (now.getTime() - remindAt.getTime() <= LATE_MAX_MS) return true;
  const quiet = lastEndedQuietWindow(now, s, s.zone);
  return (
    quiet !== null &&
    remindAt >= quiet.start &&
    remindAt < quiet.end &&
    now.getTime() - quiet.end.getTime() <= LATE_MAX_MS
  );
}

function ringKey(items: readonly RingingItem[]): string {
  const [first] = items;
  const at = first.remindAt.toISOString();
  if (items.length === 1) return `task:${first.id}:${at}`;
  const ids = createHash("sha256")
    .update(items.map((i) => i.id).join(","))
    .digest("hex");
  return `tasks:${at}:${ids.slice(0, 16)}`;
}

interface Claim {
  items: ClaimedItem[];
  bell: { id: string; createdAt: Date };
  text: { title: string; body: string };
  link: string;
}

/** Take what is due for this user, all or nothing. Null: nothing to ring. */
async function claim(userId: string, now: Date, settings: Settings): Promise<Claim | null> {
  return prisma.$transaction(async (tx) => {
    const due = await tx.$queryRaw<ClaimedItem[]>`
      SELECT "id", "title", "remindAt", "remindLocal", "dueDate" FROM "Task"
      WHERE "userId" = ${userId} AND "remindAt" <= ${now} AND "status" <> 'DONE'
      ORDER BY "id" FOR UPDATE`;
    if (due.length === 0) return null;
    await tx.task.updateMany({
      where: { id: { in: due.map((i) => i.id) } },
      data: { remindAt: null, remindLocal: null },
    });
    const items = due
      .filter((i) => stillRings(i.remindAt, now, settings))
      .sort((a, b) => a.remindAt.getTime() - b.remindAt.getTime());
    if (items.length === 0) return null;
    const text = ringText(items, now, settings.zone, settings.language);
    const link = items.length === 1 ? itemPath(items[0].id) : CHECKLIST_PATH;
    const [bell] = await tx.notification.createManyAndReturn({
      data: [
        {
          userId,
          type: NOTIFICATION_TYPE,
          title: text.title,
          message: text.body,
          link,
          dedupeKey: ringKey(items),
        },
      ],
      skipDuplicates: true,
      select: { id: true, createdAt: true },
    });
    // This item already rang for this time.
    return bell ? { items, bell, text, link } : null;
  });
}

/** The push was held: the time is not spent, a later pass tries again. */
async function giveBack(userId: string, { items, bell }: Claim): Promise<void> {
  await prisma.$transaction([
    prisma.notification.deleteMany({ where: { id: bell.id, userId } }),
    ...items.map((i) =>
      prisma.task.updateMany({
        // Not over a new time or a finish set meanwhile.
        where: { id: i.id, userId, remindAt: null, dueDate: i.dueDate, status: { not: "DONE" } },
        data: { remindAt: i.remindAt, remindLocal: i.remindLocal },
      }),
    ),
  ]);
}

/** One user's due items. True when a notification went out. */
export async function ringUser(userId: string, now: Date): Promise<boolean> {
  const settings = await settingsOf(userId);
  if (isWithinQuietHours(now, settings, settings.zone)) return false;
  // A promise settled elsewhere must not ring here.
  await followPromises(userId, now);
  const claimed = await claim(userId, now, settings);
  if (!claimed) return false;
  const { items, bell, text, link } = claimed;
  const single = items.length === 1 ? items[0] : null;
  const result = await sendPushNotification(
    userId,
    {
      ...text,
      url: link,
      bellNotificationId: bell.id,
      language: settings.language ?? undefined,
      // The person wrote the title: no word in it makes it an advertisement.
      userSet: true,
      ...(single ? { taskId: single.id } : {}),
    },
    "task_due",
    { bucket: "interrupt" },
  );
  if (result.status !== "sent" && result.reason && HELD.has(result.reason)) {
    await giveBack(userId, claimed);
    return false;
  }
  pushNotification(userId, {
    id: bell.id,
    type: NOTIFICATION_TYPE,
    title: text.title,
    message: text.body,
    link,
    createdAt: bell.createdAt.toISOString(),
  });
  // Ids, never titles.
  console.log(`[CHECKLIST] rang ${items.length} item(s) for user ${userId}`);
  return true;
}

function within(reach: CohortRestriction) {
  return reach.kind === "only" ? { userId: { in: reach.userIds } } : {};
}

/** Every user with an item whose time has come. Returns how many were notified. */
export async function ringDueItems(now: Date = new Date()): Promise<number> {
  const reach = checklistReach();
  if (reach.kind === "none") return 0;
  await reanchorZone();
  const due = await prisma.task.findMany({
    where: { ...within(reach), remindAt: { lte: now }, status: { not: "DONE" } },
    distinct: ["userId"],
    select: { userId: true },
    take: USERS_PER_SWEEP,
  });
  // Side by side: one slow push service must not make the next person's nine o'clock late.
  const users = due.map((d) => d.userId).filter((userId) => checklistOpenTo(userId));
  const rang = await new Semaphore(USERS_AT_ONCE).all(
    users.map((userId) => () => ringSafely(userId, now)),
  );
  return rang.filter(Boolean).length;
}

/** One user's failure must not cost the others theirs. */
async function ringSafely(userId: string, now: Date): Promise<boolean> {
  try {
    return await ringUser(userId, now);
  } catch (err) {
    logDbFailure("[CHECKLIST] ring failed", err, { ids: { userId } });
    captureDbFailure("[CHECKLIST] ring failed", err, {
      tags: { scope: "checklist.ring" },
      extra: { userId },
    });
    return false;
  }
}

/** The next time something rings, when that is before `until`. */
export async function nextRingBefore(until: Date): Promise<Date | null> {
  const reach = checklistReach();
  if (reach.kind === "none") return null;
  const next = await prisma.task.findFirst({
    where: {
      ...within(reach),
      remindAt: { gt: new Date(), lte: until },
      status: { not: "DONE" },
    },
    orderBy: { remindAt: "asc" },
    select: { remindAt: true },
  });
  return next?.remindAt ?? null;
}
