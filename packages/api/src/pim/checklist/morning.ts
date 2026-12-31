/**
 * The checklist's one line in the morning: what is on the list for today.
 *
 *   - once per local day (bell row under "checklist-morning:<date>"), in the
 *     morning window every once-a-day reminder shares, never in quiet hours;
 *   - only what the day's briefing does not name already. While that briefing is
 *     still to come this morning, the line waits for it;
 *   - nothing for today, or all of it in the briefing: no line;
 *   - it takes the place of the "due soon" bundle (pim/due-digest.ts), so there are
 *     never two: what that bundle would list for today is in it.
 */

import { checklistOpenTo } from "../../config.js";
import { prisma } from "../../db.js";
import { inMorningWindow, MORNING_WINDOW_END_HOUR } from "../../notify/morning-window.js";
import { sendPushNotification } from "../../notify/push.js";
import { captureDbFailure } from "../../report-db-failure.js";
import { localDateKey, localMinuteOfDay, normalizeTimeZone } from "../../time-zone.js";
import { pushNotification } from "../../websocket.js";
import { dueDigestOpenTo } from "../due-digest-flag.js";
import { loadDueSoon, refreshDueState } from "../due-soon.js";
import { morningText } from "./copy.js";
import { dueOf } from "./due.js";
import { CHECKLIST_PATH } from "./path.js";
import { syncPromiseItems } from "./promises.js";
import { reanchorZone } from "./zone.js";

export const MORNING_KEY_PREFIX = "checklist-morning:";
/** The scheduler makes a briefing up to an hour after its time; a little more for the writing. */
const BRIEFING_MAY_TAKE_MINUTES = 65;
const RECHECK_MS = 10 * 60_000;
const TITLES_READ = 200;
const TRACKED_MAX = 10_000;
const checkedAt = new Map<string, number>();

export function resetMorningMemoryForTests(): void {
  checkedAt.clear();
}

export type MorningOutcome =
  | "off"
  | "not_due"
  | "waiting"
  | "already"
  | "nothing"
  | "sent"
  | "held";

interface MorningConfig {
  userId: string;
  timezone: string;
  dailyBriefing: boolean;
  briefingTime: string | null;
}

/** The titles for today, soonest first, each once. */
async function titlesForToday(userId: string, zone: string, now: Date): Promise<string[]> {
  await syncPromiseItems(userId, now);
  await reanchorZone({ userId });
  const today = localDateKey(now, zone);
  const rows = await prisma.task.findMany({
    where: { userId, status: { not: "DONE" }, dueDate: { not: null } },
    select: { title: true, dueLocal: true, dueDate: true, commitmentId: true },
    orderBy: { dueDate: "asc" },
    take: 1000,
  });
  const titles = rows.filter((r) => dueOf(r, zone)?.date === today).map((r) => r.title);
  if (dueDigestOpenTo(userId)) {
    await refreshDueState(userId, now);
    const { items } = await loadDueSoon(userId, now, { includeSuggested: false });
    const listed = new Set(rows.map((r) => r.commitmentId));
    titles.push(
      ...items.filter((i) => i.dueBucket === "today" && !listed.has(i.id)).map((i) => i.title),
    );
  }
  return titles.slice(0, TITLES_READ);
}

const plain = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/** What the briefing's text does not name. */
export function notInBriefing(titles: readonly string[], briefing: string | null): string[] {
  if (!briefing) return [...titles];
  const said = plain(briefing);
  return titles.filter((title) => !said.includes(plain(title)));
}

/** Today's briefing is still to come before the morning is over. */
export function briefingStillToCome(
  config: Pick<MorningConfig, "dailyBriefing" | "briefingTime">,
  zone: string,
  now: Date,
): boolean {
  if (!config.dailyBriefing) return false;
  const at = /^(\d{2}):(\d{2})$/.exec(config.briefingTime ?? "");
  if (!at) return false;
  const latest = Number(at[1]) * 60 + Number(at[2]) + BRIEFING_MAY_TAKE_MINUTES;
  return latest < MORNING_WINDOW_END_HOUR * 60 && localMinuteOfDay(now, zone) < latest;
}

export async function sendChecklistMorning(
  config: MorningConfig,
  /** The user's plan includes the daily briefing. */
  briefingOnPlan: boolean,
  now: Date = new Date(),
): Promise<MorningOutcome> {
  const { userId } = config;
  if (!checklistOpenTo(userId)) return "off";
  const last = checkedAt.get(userId);
  if (last !== undefined && now.getTime() - last < RECHECK_MS) return "not_due";
  try {
    const zone = normalizeTimeZone(config.timezone);
    if (!(await inMorningWindow(userId, zone, now))) return "not_due";
    const day = localDateKey(now, zone);
    const dedupeKey = `${MORNING_KEY_PREFIX}${day}`;
    const [sent, briefing] = await Promise.all([
      prisma.notification.findUnique({
        where: { userId_dedupeKey: { userId, dedupeKey } },
        select: { id: true },
      }),
      prisma.note.findUnique({
        where: { userId_dayKey: { userId, dayKey: day } },
        select: { content: true },
      }),
    ]);
    if (sent) return "already";
    if (!briefing && briefingOnPlan && briefingStillToCome(config, zone, now)) return "waiting";

    const titles = notInBriefing(
      await titlesForToday(userId, zone, now),
      briefing?.content ?? null,
    );
    if (checkedAt.size >= TRACKED_MAX) checkedAt.clear();
    checkedAt.set(userId, now.getTime());
    if (titles.length === 0) return "nothing";
    return await send(userId, dedupeKey, titles);
  } catch (err) {
    captureDbFailure("[CHECKLIST] morning line failed", err, {
      tags: { scope: "checklist.morning" },
      extra: { userId },
    });
    return "held";
  }
}

async function send(
  userId: string,
  dedupeKey: string,
  titles: readonly string[],
): Promise<MorningOutcome> {
  const settings = await prisma.automationConfig.findUnique({
    where: { userId },
    select: { notificationLanguage: true },
  });
  const text = morningText(titles, settings?.notificationLanguage);
  // The claim: of two servers only one writes this row, and only it pushes.
  const [bell] = await prisma.notification.createManyAndReturn({
    data: [
      {
        userId,
        type: "task",
        title: text.title,
        message: text.body,
        link: CHECKLIST_PATH,
        dedupeKey,
      },
    ],
    skipDuplicates: true,
    select: { id: true, createdAt: true },
  });
  if (!bell) return "already";
  const result = await sendPushNotification(
    userId,
    { ...text, url: CHECKLIST_PATH, bellNotificationId: bell.id, userSet: true },
    "task_due",
    { bucket: "ambient" },
  );
  if (result.status !== "sent" && result.reason === "rate_limited") {
    await prisma.notification.deleteMany({ where: { id: bell.id, userId } });
    checkedAt.delete(userId);
    return "held";
  }
  pushNotification(userId, {
    id: bell.id,
    type: "task",
    title: text.title,
    message: text.body,
    link: CHECKLIST_PATH,
    createdAt: bell.createdAt.toISOString(),
    kind: "digest",
  });
  return result.status === "sent" ? "sent" : "held";
}
