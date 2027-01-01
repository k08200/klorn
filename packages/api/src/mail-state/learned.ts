/**
 * What the user's own moves teach (learning.ts), read from and written to their matters. For
 * every user, whichever of their accounts the mail is in. A move keeps what it was about in
 * `movedReason`, so the next mail is judged by it even after the matter went on.
 */

import type { MailState } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { lookupPinnedTier } from "../judge/judge-context.js";
import { writtenTo } from "../judge/v3/relationship.js";
import {
  companyOf,
  kindOf,
  type Lesson,
  learnedFor,
  learnedReason,
  packLesson,
  parseLearnedReason,
  signsOf,
  teaches,
  toAsk,
  unpackLesson,
} from "./learning.js";
import { type MailQuestion, questionFor } from "./learning-words.js";
import type { SenderCheck, Settled } from "./settle.js";
import { GROUPS } from "./standard.js";
import { whyLine } from "./why.js";

/** Lessons read for one mail: the newest of its kind. */
const LESSONS = 500;

interface TaughtMail {
  fromAddress: string | null;
  subject: string;
  body: string | null;
  snippet: string | null;
}

/** Whether the user ever wrote to this address; an unsubscribe mail is no letter. */
async function knows(userId: string, address: string): Promise<boolean> {
  const sent = await prisma.sentMessage.findMany({
    where: {
      userId,
      to: { contains: escapeLikePattern(address), mode: "insensitive" },
      OR: [{ origin: null }, { origin: { not: "unsubscribe" } }],
    },
    take: 20,
    select: { to: true },
  });
  return sent.some((row) => writtenTo(row, address));
}

const signsOfMail = async (userId: string, address: string, mail: TaughtMail) =>
  signsOf(mail.subject, mail.body?.trim() || mail.snippet || "", await knows(userId, address));

/** What a move of this mail teaches, for `movedReason`; null when it teaches nothing. */
export async function lessonOf(
  userId: string,
  reason: string,
  mail: TaughtMail,
): Promise<string | null> {
  const kind = kindOf(reason);
  if (!mail.fromAddress || !teaches(kind)) return null;
  return packLesson(kind, Date.now(), await signsOfMail(userId, mail.fromAddress, mail));
}

async function lessonsOf(userId: string, kind?: string): Promise<Lesson[]> {
  const rows = await prisma.mailMatter.findMany({
    where: {
      userId,
      movedTo: { not: null },
      address: { not: null },
      ...(kind ? { movedReason: { startsWith: escapeLikePattern(`${kind}|`) } } : {}),
    },
    orderBy: { updatedAt: "desc" },
    take: LESSONS,
    select: { address: true, movedTo: true, movedReason: true },
  });
  return rows.flatMap(({ address, movedTo, movedReason }) => {
    const known = unpackLesson(movedReason);
    return known && address ? [{ ...known, address, state: movedTo as MailState }] : [];
  });
}

/** Where the user's own moves put this mail, or what was settled when they say nothing. */
export async function withLearned(
  userId: string,
  matterId: string,
  mail: TaughtMail & { senderCheck: SenderCheck },
  settled: Settled,
): Promise<Settled> {
  const address = mail.fromAddress;
  const kind = kindOf(settled.reason);
  if (!address || !teaches(kind) || settled.ring) return settled;
  const lessons = await lessonsOf(userId, kind);
  if (lessons.length === 0) return settled;
  const [signs, matter] = await Promise.all([
    signsOfMail(userId, address, mail),
    prisma.mailMatter.findFirst({ where: { id: matterId, userId }, select: { state: true } }),
  ]);
  const learned = learnedFor(
    {
      address,
      kind,
      state: settled.state,
      signs,
      senderCheck: mail.senderCheck,
      ring: settled.ring,
      // arrive() leaves a matter that was the user's with them until it is settled.
      open: matter?.state === "mine",
    },
    lessons,
    Date.now(),
  );
  if (!learned) return settled;
  return { state: learned.state, reason: learnedReason(learned, kind), ring: false };
}

export interface LearnedThing {
  address: string;
  kind: string;
  /** What kind of mail it is about, in the reader's language. */
  about: string | null;
  state: MailState;
  at: Date;
}

/** Everything the user taught, one line per sender and kind, the newest first. */
export async function learnedThings(
  userId: string,
  language: string | null,
): Promise<LearnedThing[]> {
  const newest = new Map<string, LearnedThing>();
  for (const { address, kind, state, at } of (await lessonsOf(userId)).sort(
    (a, b) => b.at - a.at,
  )) {
    const key = `${address} ${kind}`;
    if (!newest.has(key)) {
      newest.set(key, { address, kind, about: whyLine(kind, language), state, at: new Date(at) });
    }
  }
  return [...newest.values()];
}

/** Forgets what was taught about one kind of mail of these senders. Returns how many moves. */
export async function forgetLearned(
  userId: string,
  kind: string,
  of: (address: string) => boolean,
): Promise<number> {
  const rows = await prisma.mailMatter.findMany({
    where: { userId, movedReason: { startsWith: escapeLikePattern(`${kind}|`) } },
    select: { id: true, address: true },
  });
  const ids = rows.flatMap(({ id, address }) => (address && of(address) ? [id] : []));
  const { count } = await prisma.mailMatter.updateMany({
    where: { userId, id: { in: ids } },
    data: { movedTo: null, movedReason: null },
  });
  return count;
}

const STANDARD = new Map(
  Object.values(GROUPS)
    .flat()
    .map(([id, , state]) => [`s${id}`, state]),
);

/**
 * "Not like this": the mail goes back to where the common standard has it, and what put it here
 * is forgotten. False when this mail is not where it is because something was learned.
 */
export async function takeBackLearned(userId: string, emailId: string): Promise<boolean> {
  const matter = await prisma.mailMatter.findFirst({
    where: { userId, lastEmailId: emailId, reason: { startsWith: "learned:" } },
  });
  const learned = matter && parseLearnedReason(matter.reason);
  if (!matter?.address || !learned) return false;
  const { address } = matter;
  const { kind, level } = learned;
  const { count } = await prisma.mailMatter.updateMany({
    where: { id: matter.id, userId, updatedAt: matter.updatedAt },
    data: {
      // The mail is not read again, so nothing is called finished.
      state: (STANDARD.get(kind) ?? "mine") === "mine" ? "mine" : "see",
      reason: kind,
      undo: Prisma.DbNull,
      undoToken: null,
    },
  });
  if (count === 0) return false;
  await forgetLearned(userId, kind, (other) =>
    level === "address"
      ? other === address
      : level === "company"
        ? companyOf(other) === companyOf(address)
        : true,
  );
  return true;
}

const ASK_WITHIN_MS = 2 * 86_400_000;

/**
 * The questions to put in a notice now: mail that could not be decided, one per sender and a few
 * a day. The answer is a move (`POST /api/email/:id/state`), and that is how it teaches.
 */
export async function questionsToAsk(
  userId: string,
  askedToday: number,
  language: string | null,
): Promise<Array<MailQuestion & { emailId: string }>> {
  const rows = await prisma.mailMatter.findMany({
    where: {
      userId,
      state: "mine",
      reason: { in: ["unsure", "unread"] },
      pending: false,
      movedTo: null,
      laterUntil: null,
      address: { not: null },
      lastMailAt: { gte: new Date(Date.now() - ASK_WITHIN_MS) },
    },
    orderBy: { lastMailAt: "desc" },
    take: 50,
    select: { address: true, lastEmailId: true },
  });
  return toAsk(
    rows.map(({ address, lastEmailId }) => ({ address: address as string, emailId: lastEmailId })),
    askedToday,
  ).map(({ address, emailId }) => ({ emailId, ...questionFor(companyOf(address), language) }));
}

/**
 * A rule the user wrote for this sender outranks what was read and what was learned: "only
 * to read" (INFO, SILENT) takes the mail out of what is theirs and keeps the phone still,
 * "mine" (MEETING) puts it there. PUSH and QUEUE say when the phone rings, which the lane
 * settles. A warning stays a warning, and no rule ever finishes a matter.
 */
export async function withRule(
  userId: string,
  address: string | null,
  settled: Settled,
): Promise<Settled | null> {
  if (!address || settled.reason === "caution") return null;
  const lane = await lookupPinnedTier(userId, address);
  const to = lane === "INFO" || lane === "SILENT" ? "see" : lane === "MEETING" ? "mine" : null;
  if (!to) return null;
  const same = to === settled.state || settled.state === "done";
  if (same) return to === "see" ? { ...settled, ring: false } : settled;
  return { state: to, reason: "rule", ring: false };
}
