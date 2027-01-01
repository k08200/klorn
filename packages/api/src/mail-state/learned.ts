/**
 * What the user's own moves teach (learning.ts), read from and written to their matters. For
 * every user, whichever of their accounts the mail is in. Each move is a row of its own
 * (MailStateLesson), so that the next mail is judged by it even after the matter went on.
 */

import type { LearnedThing, MailState } from "@klorn/contract";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { lookupPinnedTier } from "../judge/judge-context.js";
import { writtenTo } from "../judge/v3/relationship.js";
import { resemblesCorrespondent, saysPaymentChanged } from "../mail/mail-caution.js";
import { isVerificationSubject, parseVerificationCode } from "../mail/verification-code.js";
import {
  ASKS_A_DAY,
  companyOf,
  kindOf,
  type Lesson,
  type Level,
  learnedFor,
  learnedReason,
  packSigns,
  parseLearnedReason,
  type Stop,
  signsOf,
  standing,
  teaches,
  toAsk,
  unpackSigns,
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

/** What a move of this mail teaches; null when it teaches nothing. */
export async function lessonOf(
  userId: string,
  emailId: string,
  reason: string,
): Promise<Omit<Prisma.MailStateLessonUncheckedCreateInput, "state"> | null> {
  const mail = await prisma.emailMessage.findFirst({
    where: { id: emailId, userId },
    select: { fromAddress: true, subject: true, body: true, snippet: true },
  });
  if (!mail?.fromAddress) return null;
  const about = { userId, emailId, address: mail.fromAddress };
  // Moved again: still about what the mail was, and the later word counts.
  const before = await prisma.mailStateLesson.findFirst({
    where: { userId, emailId, stops: null },
    orderBy: { createdAt: "desc" },
  });
  if (before) return { ...about, kind: before.kind, signs: before.signs };
  const kind = kindOf(reason);
  if (!teaches(kind)) return null;
  return { ...about, kind, signs: packSigns(await signsOfMail(userId, mail.fromAddress, mail)) };
}

interface Taught {
  lessons: Lesson[];
  stops: Stop[];
}

/** The user's lessons, the newest first and one for each mail, with what they said no to. */
async function taughtBy(userId: string, kind?: string): Promise<Taught> {
  const where = { userId, ...(kind ? { kind } : {}) };
  const [rows, stops] = await Promise.all([
    prisma.mailStateLesson.findMany({
      where: { ...where, stops: null },
      orderBy: { createdAt: "desc" },
      take: LESSONS,
    }),
    prisma.mailStateLesson.findMany({ where: { ...where, stops: { not: null } } }),
  ]);
  const seen = new Set<string | null>();
  const lessons = rows.flatMap((row) => {
    if (seen.has(row.emailId)) return [];
    seen.add(row.emailId);
    const { address, kind, createdAt } = row;
    const state = row.state as MailState;
    return [{ at: createdAt.getTime(), address, kind, signs: unpackSigns(row.signs), state }];
  });
  return {
    lessons,
    stops: stops.map(({ address, kind, state, stops: level }) => ({
      address,
      kind,
      state: state as MailState,
      level: level as Level,
    })),
  };
}

/** Mail no lesson may put out of sight: codes, changed accounts, look-alike addresses. */
async function isGuarded(userId: string, address: string, mail: TaughtMail): Promise<boolean> {
  const text = mail.body?.trim() || mail.snippet || "";
  return (
    isVerificationSubject(mail.subject) ||
    parseVerificationCode(mail.subject, mail.snippet, mail.body) !== null ||
    saysPaymentChanged(`${mail.subject}\n${text}`) ||
    (await resemblesCorrespondent(userId, address))
  );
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
  const { lessons, stops } = await taughtBy(userId, kind);
  if (lessons.length === 0) return settled;
  const [signs, guarded, matter] = await Promise.all([
    signsOfMail(userId, address, mail),
    isGuarded(userId, address, mail),
    prisma.mailMatter.findFirst({ where: { id: matterId, userId }, select: { state: true } }),
  ]);
  const judged = {
    address,
    kind,
    state: settled.state,
    signs,
    senderCheck: mail.senderCheck,
    ring: settled.ring,
    // arrive() leaves a matter that was the user's with them until it is settled.
    open: matter?.state === "mine",
    guarded,
  };
  const learned = learnedFor(judged, lessons, Date.now(), stops);
  if (!learned) return settled;
  return { state: learned.state, reason: learnedReason(learned, kind), ring: false };
}

/** Everything the user taught, one line per sender and kind, the newest first. */
export async function learnedThings(
  userId: string,
  language: string | null,
): Promise<LearnedThing[]> {
  const { lessons, stops } = await taughtBy(userId);
  const newest = new Map<string, LearnedThing>();
  for (const { address, kind, state, at } of standing(lessons, stops)) {
    const key = `${address} ${kind}`;
    if (state === "waiting" || newest.has(key)) continue;
    const about = whyLine(kind, language);
    newest.set(key, { address, kind, about, state, at: new Date(at).toISOString() });
  }
  return [...newest.values()];
}

/** Forgets what was taught about one kind of mail of a sender. Returns whether there was any. */
export async function forgetLearned(
  userId: string,
  { address, kind }: { address: string; kind: string },
): Promise<boolean> {
  const { lessons, stops } = await taughtBy(userId, kind);
  const states = new Set(
    standing(lessons, stops).flatMap((one) => (one.address === address ? [one.state] : [])),
  );
  await prisma.mailStateLesson.createMany({
    data: [...states].map((state) => ({ userId, address, kind, state, stops: "address" })),
  });
  return states.size > 0;
}

/** The undo of forgetLearned: the lessons were kept, only the no goes. */
export async function learnAgain(
  userId: string,
  { address, kind }: { address: string; kind: string },
): Promise<boolean> {
  const { count } = await prisma.mailStateLesson.deleteMany({
    where: { userId, address, kind, stops: "address" },
  });
  return count > 0;
}

const STANDARD = new Map(
  Object.values(GROUPS)
    .flat()
    .map(([id, , state]) => [`s${id}`, state]),
);

/**
 * "Not like this": the mail goes back to where the common standard has it, and what put it here
 * never does so again. False when this mail is not where it is because something was learned.
 */
export async function takeBackLearned(userId: string, emailId: string): Promise<boolean> {
  const matter = await prisma.mailMatter.findFirst({
    where: { userId, lastEmailId: emailId, reason: { startsWith: "learned:" } },
  });
  const learned = matter && parseLearnedReason(matter.reason);
  if (!matter?.address || !learned) return false;
  const { address, state } = matter;
  const { kind, level } = learned;
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.mailMatter.updateMany({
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
    await tx.mailStateLesson.create({ data: { userId, address, kind, state, stops: level } });
    return true;
  });
}

/**
 * Whether to ask about a mail that reads as finished and is not: one per sender and a few a
 * day, counted with the other doubts and with what was answered today.
 */
export async function mayAsk(userId: string, address: string | null): Promise<boolean> {
  if (!address) return false;
  const since = new Date(Date.now() - 86_400_000);
  const [open, answered] = await Promise.all([
    prisma.mailMatter.findMany({
      where: { userId, reason: { in: ["unsure", "doubt"] }, lastMailAt: { gte: since } },
      take: 50,
      select: { address: true },
    }),
    prisma.mailStateLesson.count({
      where: { userId, kind: "unsure", stops: null, createdAt: { gte: since } },
    }),
  ]);
  const senders = new Set(open.map((one) => one.address));
  return !senders.has(address) && senders.size + answered < ASKS_A_DAY;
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
      reason: { in: ["unsure", "doubt"] },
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
