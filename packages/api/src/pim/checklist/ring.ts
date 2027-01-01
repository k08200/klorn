/**
 * The checklist's notification: at the time the person set, once.
 *
 * Task.remindAt is the one thing that rings. The sweep runs in the reminder
 * scheduler's loop (every 30 seconds, and on the second for what is due before the
 * next pass). One small query over a partial index finds who has something due, with
 * their zone and quiet hours, and when the next one comes: with nothing due that is
 * all a pass asks, however many users there are, and a user held by quiet hours costs
 * nothing more. What is due is then done for one user in one transaction:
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
 * again within the same hour, every RETRY_MS.
 *
 * The person's "Task due" switch, quiet hours and the rate limit are the shared
 * gates of sendPushNotification. With the switch off the bell row stays silent.
 */

import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { checklistOpenTo, checklistReach } from "../../config.js";
import { prisma } from "../../db.js";
import { stopOrder } from "../../handover/stop-signal.js";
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
const USERS_PER_SWEEP = 5000;
/** How long a user the rate limit refused is left alone. */
const RETRY_MS = 5 * 60_000;
const USERS_AT_ONCE = 8;
/** Held for now, not refused: rate limit, or quiet hours that began a moment ago. */
const HELD = new Set(["rate_limited", "quiet_hours"]);
const NOTIFICATION_TYPE = "task";

interface ClaimedItem extends RingingItem {
  remindLocal: string | null;
}

interface SettingsRow {
  timezone: string | null;
  notificationLanguage: string | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
}

interface Settings {
  zone: string;
  language: string | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
}

async function readSettings(userId: string): Promise<Settings> {
  return settingsOf(
    await prisma.automationConfig.findUnique({
      where: { userId },
      select: {
        timezone: true,
        notificationLanguage: true,
        quietHoursStart: true,
        quietHoursEnd: true,
      },
    }),
  );
}

function settingsOf(row: SettingsRow | null): Settings {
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

/** When a user the limit refused is tried again. Per process: a restart only tries sooner. */
const retryAt = new Map<string, number>();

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
export async function ringUser(userId: string, now: Date, known?: Settings): Promise<boolean> {
  const settings = known ?? (await readSettings(userId));
  if (isWithinQuietHours(now, settings, settings.zone)) return false;
  // A promise settled elsewhere must not ring here.
  await followPromises(userId, now);
  // Nor may a time that moved with the person, should that have failed when they moved.
  await reanchorZone(userId);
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
    if (retryAt.size >= USERS_PER_SWEEP) retryAt.clear();
    retryAt.set(userId, now.getTime() + RETRY_MS);
    return false;
  }
  retryAt.delete(userId);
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

interface Waiting extends SettingsRow {
  userId: string;
  due: boolean;
  next: Date | null;
}

/** Who has an item whose time has come or comes before `until`. The whole cost of an idle pass. */
function waitingBefore(until: Date, now: Date, only: readonly string[] | null) {
  return prisma.$queryRaw<Waiting[]>`
    SELECT t."userId", bool_or(t."remindAt" <= ${now}) AS "due",
      MIN(t."remindAt") FILTER (WHERE t."remindAt" > ${now}) AS "next",
      c."timezone", c."notificationLanguage", c."quietHoursStart", c."quietHoursEnd"
    FROM "Task" t LEFT JOIN "AutomationConfig" c ON c."userId" = t."userId"
    WHERE t."remindAt" IS NOT NULL AND t."remindAt" <= ${until} AND t."status" <> 'DONE'
      ${only ? Prisma.sql`AND t."userId" IN (${Prisma.join([...only])})` : Prisma.empty}
    GROUP BY t."userId", c."id"
    LIMIT ${USERS_PER_SWEEP}`;
}

export interface Sweep {
  /** Users notified. */
  rang: number;
  /** The next time something rings, when that is before `until`. */
  next: Date | null;
}

/** Ring for every user with an item whose time has come. */
export async function ringDueItems(now = new Date(), until = now): Promise<Sweep> {
  const reach = checklistReach();
  const only = reach.kind === "only" ? reach.userIds : null;
  if (reach.kind === "none" || only?.length === 0) return { rang: 0, next: null };
  const waiting = (await waitingBefore(until, now, only)).filter((w) => checklistOpenTo(w.userId));
  const due = waiting.filter((w) => w.due && (retryAt.get(w.userId) ?? 0) <= now.getTime());
  // Side by side: one slow push service must not make the next person's nine o'clock late.
  const rang = await new Semaphore(USERS_AT_ONCE).all(
    due.map((w) => () => ringSafely(w.userId, now, settingsOf(w))),
  );
  const nexts = waiting.flatMap((w) => w.next?.getTime() ?? []);
  return {
    rang: rang.filter(Boolean).length,
    next: nexts.length > 0 ? new Date(Math.min(...nexts)) : null,
  };
}

/** One user's failure must not cost the others theirs. */
async function ringSafely(userId: string, now: Date, settings: Settings): Promise<boolean> {
  // The next process rings for those not begun.
  if (stopOrder()?.asked.aborted) return false;
  try {
    return await ringUser(userId, now, settings);
  } catch (err) {
    logDbFailure("[CHECKLIST] ring failed", err, { ids: { userId } });
    captureDbFailure("[CHECKLIST] ring failed", err, {
      tags: { scope: "checklist.ring" },
      extra: { userId },
    });
    return false;
  }
}
