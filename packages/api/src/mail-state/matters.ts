/**
 * Matters and what moves them (FOUR_STATES_ENABLED). A matter is one conversation of one mail
 * account; another conversation of the same account joins it only by an order or case number
 * from the same checked sender. The state changes through
 *
 *  - a new mail: `arrive`, then what the rules or the model make of it, `applyReading`;
 *  - a reply that really went out: `noteOwnReply`, called by sent-messages.ts;
 *  - the user: `moveMatter`, Done and Later;
 *  - time: only back to the user, never to `done` (state-sql.ts).
 *
 * Every write names the user, and the ones that create take a lock per user, so that two
 * mails of one conversation arriving together make one matter.
 */

import { randomUUID } from "node:crypto";
import type { MailState } from "@klorn/contract";
import type { MailMatter } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { ownedDomain, SHARED_MAIL_HOSTS } from "../mail/mail-caution.js";
import { getUserTimeZone } from "../user-timezone.js";
import { lessonOf } from "./learned.js";
import { kindOf, packLesson, unpackLesson } from "./learning.js";
import { type OwnWords, readOwnWords } from "./own-words.js";
import type { SenderCheck, Settled } from "./settle.js";
import { afterWorkingDays, answerDue } from "./working-days.js";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export interface MailKey {
  id: string;
  threadId: string | null;
  linkedInboxAccountId: string | null;
}

export function threadKeyOf(mail: MailKey): string {
  return `${mail.linkedInboxAccountId ?? ""}:${mail.threadId ?? mail.id}`;
}

/** One writer of matters per user at a time. */
export const lockMatters = (tx: Tx, userId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`matter:${userId}`}, 0))`;

/** Whether two senders are one: the same address, or the same company's domain. */
function sameSender(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [ours, theirs] = [a, b].map((address) =>
    ownedDomain(address.slice(address.lastIndexOf("@") + 1)),
  );
  return ours === theirs && !SHARED_MAIL_HOSTS.has(ours);
}

export interface Arrival extends MailKey {
  address: string | null;
  refs: string[];
  receivedAt: Date;
  senderCheck: SenderCheck;
}

/** What is known about a mail: its state, and the words and the day behind it. */
export interface Reading extends Settled {
  source: "model" | "rule";
  quote?: string | null;
  dueAt?: Date | null;
}

const cut = (text: string | null | undefined, max: number) => text?.trim().slice(0, max) || null;

function readingColumns(reading: Reading) {
  return {
    state: reading.state,
    source: reading.source,
    reason: reading.reason,
    ring: reading.ring,
    quote: cut(reading.quote, 300),
    dueAt: reading.state === "mine" ? (reading.dueAt ?? null) : null,
  };
}

async function joinedByNumber(tx: Tx, userId: string, mail: Arrival): Promise<MailMatter | null> {
  if (mail.senderCheck !== "pass" || mail.refs.length === 0) return null;
  const named = await tx.mailMatter.findMany({
    where: {
      userId,
      linkedInboxAccountId: mail.linkedInboxAccountId,
      refs: { hasSome: mail.refs },
      reason: { not: "caution" },
    },
    orderBy: { lastMailAt: "desc" },
    take: 10,
  });
  return named.find((matter) => sameSender(matter.address, mail.address)) ?? null;
}

export interface Arrived {
  matter: MailMatter;
  /** Where the matter stood before this mail, and why; null for a new one. */
  before: { state: MailState | "new"; reason: string } | null;
}

/**
 * The matter of a new mail, made when there is none. It stays where it is while it is the
 * owner's; anything else is "not read yet" until applyReading says what the new mail means.
 */
export async function arrive(userId: string, mail: Arrival): Promise<Arrived> {
  const threadKey = threadKeyOf(mail);
  return prisma.$transaction(async (tx) => {
    await lockMatters(tx, userId);
    const thread = await tx.mailMatterThread.findUnique({
      where: { userId_threadKey: { userId, threadKey } },
      include: { matter: true },
    });
    let matter = thread?.matter ?? null;
    if (!matter) {
      matter = await joinedByNumber(tx, userId, mail);
      if (matter) {
        await tx.mailMatterThread.create({ data: { userId, threadKey, matterId: matter.id } });
      }
    }
    if (!matter) {
      const created = await tx.mailMatter.create({
        data: {
          userId,
          linkedInboxAccountId: mail.linkedInboxAccountId,
          state: "new",
          source: "rule",
          reason: "new",
          refs: mail.refs,
          address: mail.address,
          lastEmailId: mail.id,
          lastMailAt: mail.receivedAt,
          pending: true,
          threads: { create: { userId, threadKey } },
        },
      });
      return { matter: created, before: null };
    }
    const before = { state: matter.state as MailState | "new", reason: matter.reason };
    const refs = [...new Set([...matter.refs, ...mail.refs])].slice(0, 20);
    // An older mail that comes late changes nothing but what the matter is known by.
    if (mail.receivedAt < matter.lastMailAt) {
      const known = await tx.mailMatter.update({
        where: { id: matter.id, userId },
        data: { refs },
      });
      return { matter: known, before };
    }
    const updated = await tx.mailMatter.update({
      where: { id: matter.id, userId },
      data: {
        refs,
        address: mail.address,
        linkedInboxAccountId: mail.linkedInboxAccountId,
        lastEmailId: mail.id,
        lastMailAt: mail.receivedAt,
        pending: true,
        tries: 0,
        laterUntil: null,
        undo: Prisma.DbNull,
        undoToken: null,
        ring: false,
        ...(matter.state === "mine" ? {} : { state: "new", source: "rule", reason: "new" }),
      },
    });
    return { matter: updated, before };
  });
}

/** Somebody promised an answer: when it is late, the matter is the owner's to ask again. */
const ANSWER_DUE = new Set(["s7", "s12", "s17", "s76"]);

/**
 * Writes what a mail means, unless a newer mail came or the user moved the matter meanwhile.
 * Returns whether it was written.
 */
export async function applyReading(
  userId: string,
  matterId: string,
  mail: { id: string; receivedAt: Date },
  reading: Reading,
): Promise<boolean> {
  const comesBackAt =
    reading.state === "waiting" && ANSWER_DUE.has(reading.reason)
      ? afterWorkingDays(mail.receivedAt, await getUserTimeZone(userId))
      : null;
  const { count } = await prisma.mailMatter.updateMany({
    where: { id: matterId, userId, lastEmailId: mail.id, pending: true },
    data: {
      ...readingColumns(reading),
      comesBackAt,
      sentAt: null,
      pending: false,
      tries: 0,
    },
  });
  return count > 0;
}

/** The day and the words the facts of its last mail give a matter that is the owner's. */
export async function noteAsk(
  userId: string,
  emailId: string,
  ask: { dueAt: Date | null; quote: string | null },
): Promise<void> {
  const quote = cut(ask.quote, 300);
  if (!ask.dueAt && !quote) return;
  await prisma.mailMatter.updateMany({
    where: { userId, lastEmailId: emailId, state: "mine", source: { in: ["model", "rule"] } },
    data: { ...(ask.dueAt ? { dueAt: ask.dueAt } : {}), ...(quote ? { quote } : {}) },
  });
}

/** Ended matters a reply opens again: it asks for another chance. */
const REPLY_REOPENS = new Set(["s15", "s56", "s58", "s81"]);

/** Situations a bare "yes, fine" settles; an appointment then stands in the calendar. */
const A_YES_ENDS = new Set(["s2", "s8", "s9", "s10", "s11", "s16", "s68", "s79", "s84"]);
/** An answer to choices: the other side still says which one it is. */
const A_YES_ANSWERS = new Set(["s1", "s3", "s4", "s5", "s6", "s13", "s83"]);

/** What a mail of the user's own makes of a matter; null leaves it as it is. */
function afterOwnWords(matter: MailMatter, words: OwnWords | null) {
  if (words?.kind === "promise") {
    return { state: "mine", reason: "promised", quote: cut(words.quote, 300), dueAt: words.dueAt };
  }
  const waiting = { state: "waiting", reason: "sent", quote: null, dueAt: matter.dueAt };
  if (words?.kind !== "confirms") return waiting;
  if (A_YES_ENDS.has(matter.reason) || matter.state === "see") {
    return { state: "done", reason: "answered", quote: null, dueAt: null };
  }
  if (matter.state === "waiting") return null;
  // A bill or a form is not done by saying yes to it.
  return matter.state === "mine" &&
    /^s\d+$/.test(matter.reason) &&
    !A_YES_ANSWERS.has(matter.reason)
    ? null
    : waiting;
}

/**
 * A mail of the user's own went out in this conversation: the other side moves next, unless
 * its words (never stored, own-words.ts) promise something or only say yes.
 */
export async function noteOwnReply(
  userId: string,
  mail: { threadId: string | null; inbox: string; sentAt: Date; text?: string },
): Promise<void> {
  if (!mail.threadId) return;
  const threadKey = threadKeyOf({
    id: "",
    threadId: mail.threadId,
    linkedInboxAccountId: mail.inbox === "primary" ? null : mail.inbox,
  });
  const thread = await prisma.mailMatterThread.findUnique({
    where: { userId_threadKey: { userId, threadKey } },
    include: { matter: true },
  });
  const matter = thread?.matter;
  if (!matter || mail.sentAt < matter.lastMailAt || matter.reason === "caution") return;
  // The scan of the Sent folder records the same mail again.
  if (matter.sentAt && mail.sentAt <= matter.sentAt) return;
  const timeZone = await getUserTimeZone(userId);
  const words = mail.text ? readOwnWords(mail.text, mail.sentAt, timeZone) : null;
  // Thanks for a solved case do not open it again, and what the user closed stays closed.
  const promised = words?.kind === "promise" && matter.source !== "user";
  if (matter.state === "done" && !REPLY_REOPENS.has(kindOf(matter.reason)) && !promised) return;
  // The user moved it after this mail went out.
  if (matter.source === "user" && matter.updatedAt > mail.sentAt) return;
  const after = afterOwnWords(matter, words);
  if (!after) return;
  await prisma.mailMatter.updateMany({
    where: { id: matter.id, userId, lastEmailId: matter.lastEmailId },
    data: {
      ...after,
      source: "reply",
      sentAt: mail.sentAt,
      comesBackAt: after.state === "waiting" ? answerDue(mail.sentAt, timeZone, matter) : null,
      laterUntil: null,
      pending: false,
      ring: false,
      undo: Prisma.DbNull,
      undoToken: null,
    },
  });
}

/** What a hand move replaces, and its undo puts back. */
const KEPT_FOR_UNDO = [
  "state",
  "source",
  "reason",
  "quote",
  "dueAt",
  "sentAt",
  "comesBackAt",
  "laterUntil",
  "pending",
  "movedTo",
  "movedReason",
] as const;

async function matterOfMail(
  userId: string,
  emailId: string,
  { make = false }: { make?: boolean } = {},
): Promise<MailMatter | null> {
  const mail = await prisma.emailMessage.findFirst({
    where: { id: emailId, userId },
    select: {
      id: true,
      threadId: true,
      linkedInboxAccountId: true,
      fromAddress: true,
      receivedAt: true,
    },
  });
  if (!mail) return null;
  const find = () =>
    prisma.mailMatterThread.findUnique({
      where: { userId_threadKey: { userId, threadKey: threadKeyOf(mail) } },
      include: { matter: true },
    });
  const thread = await find();
  if (thread || !make) return thread?.matter ?? null;
  // Mail from before the states has no matter yet; the user puts it somewhere all the same.
  const last = await prisma.emailMessage.findFirst({
    where: mail.threadId
      ? { userId, threadId: mail.threadId, linkedInboxAccountId: mail.linkedInboxAccountId }
      : { id: mail.id, userId },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    select: { id: true, fromAddress: true, receivedAt: true },
  });
  const newest = last ?? mail;
  const { matter } = await arrive(userId, {
    id: newest.id,
    threadId: mail.threadId,
    linkedInboxAccountId: mail.linkedInboxAccountId,
    address: newest.fromAddress,
    refs: [],
    receivedAt: newest.receivedAt,
    senderCheck: "none",
  });
  return matter;
}

/** What a move of this matter teaches: its situation and the signs of its last mail. */
async function taughtBy(userId: string, matter: MailMatter): Promise<string | null> {
  // The reason is that of the mail before, until the new one was read.
  if (matter.pending) return null;
  // Moved again: about the same mail, and the later word counts.
  const before = matter.source === "user" ? unpackLesson(matter.movedReason) : null;
  if (before) return packLesson(before.kind, Date.now(), before.signs);
  const mail = await prisma.emailMessage.findFirst({
    where: { id: matter.lastEmailId, userId },
    select: { fromAddress: true, subject: true, body: true, snippet: true },
  });
  return mail ? lessonOf(userId, matter.reason, mail) : null;
}

export type MoveResult = { ok: true; undoToken: string | null } | { ok: false };

/**
 * The user puts the matter of this mail somewhere. It stays there until a new mail comes in
 * it. `learn`: later mail of this sender in the same situation goes the same way
 * (learned.ts); Done and Later do not teach that.
 */
export async function moveMatter(
  userId: string,
  emailId: string,
  to: { state: MailState } | { laterUntil: Date },
  {
    learn = false,
    reason = "moved",
    retry = true,
  }: { learn?: boolean; reason?: string; retry?: boolean } = {},
): Promise<MoveResult> {
  const matter = await matterOfMail(userId, emailId, { make: true });
  if (!matter) return { ok: false };
  let stays = false;
  if ("state" in to && matter.state === to.state && matter.laterUntil === null) {
    const late =
      matter.state === "waiting" && matter.comesBackAt && matter.comesBackAt <= new Date();
    stays = !late;
  }
  // The mail itself is only read for a move that teaches: a move is the user's, whatever it says.
  const lesson = learn ? await taughtBy(userId, matter) : null;
  // Left where it is, it changes nothing; said of it in an answer, it teaches all the same.
  if (stays && (!lesson || matter.source === "user")) return { ok: true, undoToken: null };
  const undoToken = randomUUID();
  const undo = Object.fromEntries(KEPT_FOR_UNDO.map((name) => [name, matter[name]]));
  const moved =
    "laterUntil" in to
      ? { laterUntil: to.laterUntil }
      : stays
        ? { source: "user", reason: "said", movedTo: to.state, movedReason: lesson }
        : {
            state: to.state,
            source: "user",
            reason,
            laterUntil: null,
            comesBackAt: null,
            pending: false,
            ...(to.state === "mine" ? {} : { dueAt: null }),
            ...(lesson ? { movedTo: to.state, movedReason: lesson } : {}),
          };
  const { count } = await prisma.mailMatter.updateMany({
    where: { id: matter.id, userId, updatedAt: matter.updatedAt },
    data: { ...moved, undo: undo as Prisma.InputJsonValue, undoToken },
  });
  if (count > 0) return { ok: true, undoToken };
  // Something else changed it in the same moment: look again, once.
  return retry ? moveMatter(userId, emailId, to, { learn, reason, retry: false }) : { ok: false };
}

const day = (value: unknown) => (typeof value === "string" ? new Date(value) : null);

/** Takes the last hand move back. False when it is not the last one any more. */
export async function undoMove(userId: string, emailId: string, token?: string): Promise<boolean> {
  const matter = await matterOfMail(userId, emailId);
  if (!matter?.undoToken || (token !== undefined && matter.undoToken !== token)) return false;
  const kept = matter.undo as Record<string, unknown>;
  const { count } = await prisma.mailMatter.updateMany({
    where: { id: matter.id, userId, undoToken: matter.undoToken },
    data: {
      state: String(kept.state),
      source: String(kept.source),
      reason: String(kept.reason),
      quote: (kept.quote as string | null) ?? null,
      dueAt: day(kept.dueAt),
      sentAt: day(kept.sentAt),
      comesBackAt: day(kept.comesBackAt),
      laterUntil: day(kept.laterUntil),
      pending: kept.pending === true,
      movedTo: (kept.movedTo as string | null) ?? null,
      movedReason: (kept.movedReason as string | null) ?? null,
      undo: Prisma.DbNull,
      undoToken: null,
    },
  });
  return count > 0;
}
