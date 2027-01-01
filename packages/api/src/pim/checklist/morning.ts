/**
 * The checklist's one line in the morning: what is on the list for today.
 *
 *   - once per local day (bell row under "checklist-morning:<date>"), in the
 *     morning window every once-a-day reminder shares, never in quiet hours;
 *   - only what the day's briefing does not name already. While that briefing is
 *     still to come this morning, the line waits for it;
 *   - nothing for today, or all of it in the briefing: no line;
 *   - what it costs: outside the morning nothing. In it, one query a minute for all
 *     users together, and only while some are not settled for the day; the lists are
 *     read once a day, for those who have something dated around today;
 *   - it takes the place of the "due soon" bundle (pim/due-digest.ts), so there are
 *     never two: what that bundle would list for today is in it.
 */

import { checklistOpenTo } from "../../config.js";
import { prisma } from "../../db.js";
import { stopOrder } from "../../handover/stop-signal.js";
import { isInMorningWindow, MORNING_WINDOW_END_HOUR } from "../../notify/morning-window.js";
import { sendPushNotification } from "../../notify/push.js";
import { captureDbFailure } from "../../report-db-failure.js";
import { Semaphore } from "../../semaphore.js";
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
/** A line the rate limit or a failure held is tried again after this. */
const RETRY_MS = 10 * 60_000;
/** Dates on a list are the user's own days: within this of now, in any zone. */
const NEARBY_MS = 48 * 3_600_000;
const USERS_AT_ONCE = 8;
const TITLES_READ = 200;
/** Per user: the day that is settled, or held until a time in it. */
const settled = new Map<string, { day: string; until: number }>();
let running = false;

export function resetMorningMemoryForTests(): void {
  settled.clear();
}

export type MorningOutcome = "waiting" | "already" | "nothing" | "sent" | "held";

export interface MorningConfig {
  userId: string;
  /** The user's plan includes the daily briefing. */
  briefingOnPlan: boolean;
  notificationLanguage: string | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  timezone: string;
  dailyBriefing: boolean;
  briefingTime: string | null;
}

/** The titles for today, soonest first, each once. */
async function titlesForToday(userId: string, zone: string, now: Date): Promise<string[]> {
  await syncPromiseItems(userId, now);
  await reanchorZone(userId);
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
  config: Pick<MorningConfig, "dailyBriefing" | "briefingOnPlan" | "briefingTime">,
  zone: string,
  now: Date,
): boolean {
  if (!config.dailyBriefing || !config.briefingOnPlan) return false;
  const at = /^(\d{2}):(\d{2})$/.exec(config.briefingTime ?? "");
  if (!at) return false;
  const latest = Number(at[1]) * 60 + Number(at[2]) + BRIEFING_MAY_TAKE_MINUTES;
  return latest < MORNING_WINDOW_END_HOUR * 60 && localMinuteOfDay(now, zone) < latest;
}

interface Person extends MorningConfig {
  zone: string;
  day: string;
}

/**
 * Of these, who may have something for today and has had no line yet, and whether
 * their briefing is written. One query for all of them.
 */
async function withSomethingToday(people: readonly Person[], now: Date) {
  const from = new Date(now.getTime() - NEARBY_MS);
  const to = new Date(now.getTime() + NEARBY_MS);
  const rows = await prisma.$queryRaw<{ userId: string; briefed: boolean }[]>`
    SELECT p."userId", EXISTS (
      SELECT 1 FROM "Note" b WHERE b."userId" = p."userId" AND b."dayKey" = p."day"
    ) AS "briefed"
    FROM unnest(${people.map((p) => p.userId)}::text[], ${people.map((p) => p.day)}::text[])
      AS p("userId", "day")
    WHERE (EXISTS (
        SELECT 1 FROM "Task" t WHERE t."userId" = p."userId" AND t."status" <> 'DONE'
          AND t."dueDate" BETWEEN ${from} AND ${to}
      ) OR EXISTS (
        SELECT 1 FROM "Commitment" c WHERE c."userId" = p."userId" AND c."status" = 'OPEN'
          AND c."dueAt" BETWEEN ${from} AND ${to}
      ))
      AND NOT EXISTS (
        SELECT 1 FROM "Notification" n
        WHERE n."userId" = p."userId" AND n."dedupeKey" = ${MORNING_KEY_PREFIX} || p."day"
      )`;
  return new Map(rows.map((r) => [r.userId, r.briefed]));
}

/**
 * Every user's line that is due now. Called once per scheduler tick with the
 * settings it has read anyway. Never rejects. Returns what became of whom.
 */
export async function sendChecklistMornings(
  configs: readonly MorningConfig[],
  now: Date = new Date(),
): Promise<Map<string, MorningOutcome>> {
  const outcomes = new Map<string, MorningOutcome>();
  const people = configs.flatMap((config): Person[] => {
    if (!checklistOpenTo(config.userId)) return [];
    const zone = normalizeTimeZone(config.timezone);
    if (!isInMorningWindow(config, zone, now)) return [];
    const day = localDateKey(now, zone);
    const last = settled.get(config.userId);
    if (last?.day === day && now.getTime() < last.until) return [];
    return [{ ...config, zone, day }];
  });
  // A tick while the last one's lines are still going out.
  if (people.length === 0 || running) return outcomes;
  running = true;
  try {
    const today = await withSomethingToday(people, now);
    const one = async (person: Person) => {
      const { userId, day } = person;
      // The next process sends the lines not begun; those begun are finished.
      if (stopOrder()?.asked.aborted) return;
      const briefed = today.get(userId);
      let outcome: MorningOutcome = "nothing";
      if (briefed === false && briefingStillToCome(person, person.zone, now)) outcome = "waiting";
      else if (briefed !== undefined) outcome = await lineFor(person, now);
      outcomes.set(userId, outcome);
      if (outcome === "waiting") return;
      const until = outcome === "held" ? now.getTime() + RETRY_MS : Number.POSITIVE_INFINITY;
      settled.set(userId, { day, until });
    };
    await new Semaphore(USERS_AT_ONCE).all(people.map((person) => () => one(person)));
  } catch (err) {
    captureDbFailure("[CHECKLIST] morning lines failed", err, {
      tags: { scope: "checklist.morning" },
    });
  } finally {
    running = false;
  }
  // Yesterday's are of no use: a user's day is never more than one behind another's.
  const oldest = localDateKey(new Date(now.getTime() - NEARBY_MS), "UTC");
  for (const [userId, { day }] of settled) if (day < oldest) settled.delete(userId);
  return outcomes;
}

/** One person's line, sent or found not to be needed. */
async function lineFor(person: Person, now: Date): Promise<MorningOutcome> {
  const { userId, zone, day } = person;
  try {
    const briefing = await prisma.note.findUnique({
      where: { userId_dayKey: { userId, dayKey: day } },
      select: { content: true },
    });
    const titles = notInBriefing(
      await titlesForToday(userId, zone, now),
      briefing?.content ?? null,
    );
    if (titles.length === 0) return "nothing";
    return await send(userId, person.notificationLanguage, `${MORNING_KEY_PREFIX}${day}`, titles);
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
  language: string | null,
  dedupeKey: string,
  titles: readonly string[],
): Promise<MorningOutcome> {
  const text = morningText(titles, language);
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
  return "sent";
}
