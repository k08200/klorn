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
import { senderEmail } from "../notify/notification-format.js";
import { getUserTimeZone } from "../user-timezone.js";
import { lastDayIn, promisedDay } from "./finished.js";
import { lessonOf } from "./learned.js";
import { kindOf } from "./learning.js";
import { isUrgent, type OwnWords, questionsIn, readOwnWords, thanksIn } from "./own-words.js";
import type { Point } from "./points.js";
import type { SenderCheck, Settled } from "./settle.js";
import { ANSWERED_DAYS } from "./stored.js";
import { readingMode } from "./whole.js";
import { afterWorkingDays, answerDue, morningAfter } from "./working-days.js";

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
  /** The mail changes nothing: the matter stands where it stood before it. */
  keeps?: true;
  quote?: string | null;
  dueAt?: Date | null;
  /** What it leaves open; null when that was not read. */
  open?: readonly Point[] | null;
  /** When it is the user's again; left out, the mail is searched for the day. */
  comesBackAt?: Date | null;
}

const day = (value: unknown) => (typeof value === "string" ? new Date(value) : null);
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

const openColumn = ({ open }: Pick<Reading, "open">) => ({
  open: open?.length ? (open as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
});

/** Letters and digits, or long: nobody else's order has it by chance. */
const isStrong = (ref: string): boolean =>
  (ref.length >= 6 && /[A-Z]/.test(ref)) || ref.replace(/\D/g, "").length >= 8;

/** How the matter stood before a mail that still has to be read. */
interface Before {
  state: MailState;
  reason: string;
  source: string;
  sentAt: string | null;
  comesBackAt: string | null;
}

/** Kept in `undo` from the arrival of a mail until it is read; no hand move has it then. */
export function beforeOf(matter: MailMatter): { before: Before | null; outsider: boolean } {
  const kept = matter.pending
    ? (matter.undo as { before?: Before; outsider?: boolean } | null)
    : null;
  const before =
    kept?.before ??
    (matter.state === "mine"
      ? {
          state: "mine",
          reason: matter.reason,
          source: matter.source,
          sentAt: null,
          comesBackAt: null,
        }
      : null);
  return { before: before as Before | null, outsider: kept?.outsider === true };
}

/** By the number alone: of the same sender, or a number so long that it can only be this one. */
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
  const strong = mail.refs.filter(isStrong);
  return (
    named.find((matter) => sameSender(matter.address, mail.address)) ??
    named.find((matter) => matter.refs.some((ref) => strong.includes(ref))) ??
    null
  );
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
    const outsider = !thread && !sameSender(matter.address, mail.address);
    const standing = {
      outsider,
      ...(matter.state === "new"
        ? {}
        : {
            before: {
              state: matter.state,
              reason: matter.reason,
              source: matter.source,
              sentAt: matter.sentAt?.toISOString() ?? null,
              comesBackAt: matter.comesBackAt?.toISOString() ?? null,
            },
          }),
    };
    const updated = await tx.mailMatter.update({
      where: { id: matter.id, userId },
      data: {
        refs,
        ...(outsider ? {} : { address: mail.address }),
        linkedInboxAccountId: mail.linkedInboxAccountId,
        lastEmailId: mail.id,
        lastMailAt: mail.receivedAt,
        pending: true,
        tries: 0,
        laterUntil: null,
        // A mail before it that was never read: what stood before that one still counts.
        undo: matter.state === "new" && matter.pending && matter.undo ? matter.undo : standing,
        undoToken: null,
        ring: false,
        ...(matter.state === "mine" ? {} : { state: "new", source: "rule", reason: "new" }),
      },
    });
    return { matter: updated, before };
  });
}

/** Somebody promised an answer: when it is late, the matter is the owner's to ask again. */
const ANSWER_DUE = new Set(["s7", "s12", "s17", "s76", "owed"]);

/** When the user looks again for what they wait for: after the day it was to come. */
async function expectedBy(
  userId: string,
  mail: { receivedAt: Date; body?: string | null; snippet?: string | null },
  reason: string,
): Promise<Date | null> {
  const timeZone = await getUserTimeZone(userId);
  const named = promisedDay(mail.body?.trim() || mail.snippet || "", mail.receivedAt, timeZone);
  if (named) return morningAfter(named, timeZone);
  return ANSWER_DUE.has(reason) ? afterWorkingDays(mail.receivedAt, timeZone) : null;
}

/**
 * Writes what a mail means, unless a newer mail came or the user moved the matter meanwhile.
 * Returns whether it was written.
 */
export async function applyReading(
  userId: string,
  matterId: string,
  mail: { id: string; receivedAt: Date; body?: string | null; snippet?: string | null },
  reading: Reading,
): Promise<boolean> {
  const where = { id: matterId, userId, lastEmailId: mail.id, pending: true };
  if (reading.keeps) {
    const matter = await prisma.mailMatter.findFirst({ where });
    const before = matter && beforeOf(matter).before;
    if (before) {
      const { count } = await prisma.mailMatter.updateMany({
        where,
        data: {
          state: before.state,
          reason: before.reason,
          source: before.source,
          sentAt: day(before.sentAt),
          // They wrote, so the silence starts again.
          comesBackAt:
            before.state === "waiting" && before.comesBackAt
              ? ((await expectedBy(userId, mail, "s7")) ?? day(before.comesBackAt))
              : day(before.comesBackAt),
          pending: false,
          tries: 0,
          ...openColumn(reading),
          undo: Prisma.DbNull,
        },
      });
      return count > 0;
    }
  }
  const known = reading.comesBackAt !== undefined;
  let comesBackAt = known
    ? (reading.comesBackAt ?? null)
    : reading.state === "waiting"
      ? await expectedBy(userId, mail, reading.reason)
      : null;
  // "We got your mail" is no answer: the user's own patience runs on.
  // Unless they name the day on which they come.
  const named = promisedDay(
    mail.body?.trim() || mail.snippet || "",
    mail.receivedAt,
    await getUserTimeZone(userId),
  );
  if (!known && comesBackAt && !named && kindOf(reading.reason) === "s17") {
    const matter = await prisma.mailMatter.findFirst({ where });
    const set = matter && day(beforeOf(matter).before?.comesBackAt);
    if (set && set < comesBackAt) comesBackAt = set;
  }
  const { count } = await prisma.mailMatter.updateMany({
    where,
    data: {
      ...readingColumns(reading),
      ...openColumn(reading),
      comesBackAt,
      sentAt: null,
      pending: false,
      tries: 0,
      undo: Prisma.DbNull,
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
/**
 * A question or a promise between people: the user's answer, or the thing promised, ends it
 * when it asks and promises nothing. Elsewhere (a form, a proof, an approval, an appeal) the
 * other side works on with what it got.
 */
const AN_ANSWER_ENDS = new Set([...A_YES_ENDS, "s5", "s14", "s24", "s29", "s30", "promised"]);

const SORROW = "s16";

interface Sent {
  text?: string;
  words: OwnWords | null;
  /** It opens its conversation. */
  first: boolean;
  /** How many things the mail it answers asked. */
  asked?: number;
}

const bodyOf = async (userId: string, id: string): Promise<string | null> =>
  (await prisma.emailMessage.findFirst({ where: { id, userId }, select: { body: true } }))?.body ??
  null;

/** What a mail of the user's own makes of a matter; null leaves it as it is. */
function afterOwnWords(matter: Pick<MailMatter, "state" | "reason" | "dueAt">, mail: Sent) {
  const { words } = mail;
  const reason = kindOf(matter.reason);
  if (words?.kind === "promise") {
    return { state: "mine", reason: "promised", quote: cut(words.quote, 300), dueAt: words.dueAt };
  }
  const asks = words?.kind === "asks";
  const waiting = {
    state: "waiting",
    reason: asks ? "asked" : mail.first ? "wrote" : "sent",
    quote: null,
    dueAt: matter.dueAt ?? (asks ? words.dueAt : null),
  };
  // Kind words to somebody in trouble ask for nothing back.
  // An appointment said yes to stands in the calendar.
  const settled = !asks && (reason === "s84" || (reason === SORROW && mail.text !== undefined));
  const tells = words?.kind === "tells";
  if (words?.kind !== "confirms" && !tells && !settled) return waiting;
  // Turned down, and the user only thanks for the word: it is over as it was.
  if (matter.state === "done" && mail.text && thanksIn(mail.text)) return null;
  const ends = tells ? AN_ANSWER_ENDS : A_YES_ENDS;
  // Several things were asked, and no rule can tell whether each has its answer: it waits.
  const unsure = (mail.asked ?? 0) > 1 && reason !== "promised";
  if (settled || (!unsure && (ends.has(reason) || matter.state === "see"))) {
    return { state: "done", reason: "answered", quote: null, dueAt: null };
  }
  if (matter.state === "waiting") return null;
  if (tells) return waiting;
  // A bill or a form is not done by saying yes to it.
  return matter.state === "mine" && /^(?:s\d+|pay)$/.test(reason) && !A_YES_ANSWERS.has(reason)
    ? null
    : waiting;
}

/**
 * A mail of the user's own went out in this conversation: the other side moves next, unless
 * its words (never stored, own-words.ts) promise something or only say yes.
 */
export async function noteOwnReply(
  userId: string,
  mail: {
    threadId: string | null;
    inbox: string;
    sentAt: Date;
    text?: string;
    gmailId?: string;
    to?: string;
    subject?: string;
  },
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
  if (!matter && mail.gmailId && mail.to) {
    const made = await openOwnMatter(userId, threadKey, {
      ...mail,
      gmailId: mail.gmailId,
      to: mail.to,
    });
    // What it asks for, it waits for. One that asks nothing may be all there is to say.
    if (made && (made.reason === "wrote" || readingMode() === "whole"))
      await readOwnMail(userId, made.id, mail, { before: null });
  }
  if (!matter || mail.sentAt < matter.lastMailAt || matter.reason === "caution") return;
  // The scan of the Sent folder records the same mail again.
  if (matter.sentAt && mail.sentAt <= matter.sentAt) return;
  const timeZone = await getUserTimeZone(userId);
  const words = mail.text ? readOwnWords(mail.text, mail.sentAt, timeZone) : null;
  // Thanks for a solved case do not open it again, and what the user closed stays closed.
  const opens = words?.kind === "promise" || words?.kind === "asks";
  if (matter.state === "done" && !REPLY_REOPENS.has(kindOf(matter.reason)) && !opens) {
    // Neither thanks nor a yes: it may say that something is wrong after all, and is read.
    const more = words?.kind !== "confirms" && mail.text && !thanksIn(mail.text);
    if (more && matter.source !== "user")
      await readOwnMail(userId, matter.id, mail, { before: matter });
    return;
  }
  // The user moved it after this mail went out.
  if (matter.source === "user" && matter.updatedAt > mail.sentAt) return;
  const first = isSentId(matter.lastEmailId);
  const answered = first ? null : await bodyOf(userId, matter.lastEmailId);
  const asked = answered && words && !opens ? questionsIn(answered) : 0;
  // The day they gave still counts while the user waits for a word on it.
  const dueAt =
    matter.dueAt ?? (answered ? lastDayIn(answered, matter.lastMailAt, timeZone) : null);
  const ruled = afterOwnWords({ ...matter, dueAt }, { text: mail.text, words, first, asked });
  // Until the reading has said so nothing is over; if it fails, the matter comes back by itself.
  const unread = ruled?.state === "done" && readingMode() === "whole" && mail.text?.trim();
  const after = unread ? { ...ruled, state: "waiting", reason: "sent", dueAt } : ruled;
  const read = () => readOwnMail(userId, matter.id, mail, { before: matter });
  if (!after) return await read();
  await prisma.mailMatter.updateMany({
    where: { id: matter.id, userId, lastEmailId: matter.lastEmailId },
    data: {
      ...after,
      source: "reply",
      sentAt: mail.sentAt,
      comesBackAt:
        after.state === "waiting"
          ? answerDue(mail.sentAt, timeZone, {
              ring: matter.ring || isUrgent(mail.text ?? ""),
              dueAt: after.dueAt,
            })
          : null,
      laterUntil: null,
      pending: false,
      ring: false,
      undo: Prisma.DbNull,
      undoToken: null,
    },
  });
  await read();
}

/** The rules have placed it; what it leaves open is read in the background (own-reading.ts). */
async function readOwnMail(
  userId: string,
  matterId: string,
  mail: { gmailId?: string; sentAt: Date; text?: string; to?: string; subject?: string },
  { before }: { before: MailMatter | null },
): Promise<void> {
  const { gmailId, sentAt, text, to, subject } = mail;
  if (!text?.trim()) return;
  const { queueOwnMail } = await import("./reading-queue.js");
  queueOwnMail({
    userId,
    matterId,
    mail: { id: gmailId, sentAt, text, to: to ?? "", subject: subject ?? "" },
    before,
  });
}

/** The id of a matter without a mail that came in: "sent:" and the id of the mail that went out. */
const SENT_ID = "sent:";
export const sentId = (gmailId: string): string => `${SENT_ID}${gmailId}`;
export const isSentId = (id: string): boolean => id.startsWith(SENT_ID);

/** Older mail of the user's own waits for nobody any more, as far as anyone can tell. */
const OPENS_FOR_MS = ANSWERED_DAYS * 86_400_000;

/** A mail the user wrote first makes its matter as it goes out. */
async function openOwnMatter(
  userId: string,
  threadKey: string,
  mail: {
    gmailId: string;
    threadId: string | null;
    to: string;
    inbox: string;
    sentAt: Date;
    text?: string;
  },
): Promise<MailMatter | null> {
  const address = senderEmail(mail.to.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)[0]);
  if (!address || Date.now() - mail.sentAt.getTime() > OPENS_FOR_MS) return null;
  const linkedInboxAccountId = mail.inbox === "primary" ? null : mail.inbox;
  const [user, linked, came] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
    linkedInboxAccountId
      ? prisma.linkedInboxAccount.findFirst({
          where: { id: linkedInboxAccountId, userId },
          select: { email: true },
        })
      : null,
    // Its mails are here and still without a state: backfill.ts gives them theirs.
    prisma.emailMessage.findFirst({
      where: { userId, threadId: mail.threadId, linkedInboxAccountId },
      select: { id: true },
    }),
  ]);
  if (came || [user?.email, linked?.email].some((own) => own?.toLowerCase() === address)) {
    return null;
  }
  const timeZone = await getUserTimeZone(userId);
  const words = mail.text ? readOwnWords(mail.text, mail.sentAt, timeZone) : null;
  const fresh = { state: "new", reason: "new", dueAt: null };
  const after = afterOwnWords(fresh, { text: mail.text, words, first: true });
  if (!after) return null;
  // A mail that asks nothing is not asked about again; its wait ends by itself (sent-only.ts).
  const comesBackAt =
    after.state === "waiting" && words?.kind === "asks"
      ? answerDue(mail.sentAt, timeZone, { ring: isUrgent(mail.text ?? ""), dueAt: after.dueAt })
      : null;
  return prisma.$transaction(async (tx) => {
    await lockMatters(tx, userId);
    const known = await tx.mailMatterThread.findUnique({
      where: { userId_threadKey: { userId, threadKey } },
    });
    if (known) return null;
    return tx.mailMatter.create({
      data: {
        ...after,
        userId,
        linkedInboxAccountId,
        source: "reply",
        address,
        refs: [],
        lastEmailId: sentId(mail.gmailId),
        lastMailAt: mail.sentAt,
        sentAt: mail.sentAt,
        comesBackAt,
        threads: { create: { userId, threadKey } },
      },
    });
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
] as const;

async function matterOfMail(
  userId: string,
  emailId: string,
  { make = false }: { make?: boolean } = {},
): Promise<MailMatter | null> {
  if (isSentId(emailId)) {
    return prisma.mailMatter.findFirst({ where: { userId, lastEmailId: emailId } });
  }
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
  // The reason is that of the mail before, until the new one was read.
  const lesson =
    learn && !matter.pending && "state" in to
      ? await lessonOf(userId, matter.lastEmailId, matter.reason)
      : null;
  // Left where it is, it changes nothing; said of it in an answer, it teaches all the same.
  if (stays && (!lesson || matter.source === "user")) return { ok: true, undoToken: null };
  const undoToken = randomUUID();
  const lessonId = lesson && randomUUID();
  const undo = {
    ...Object.fromEntries(KEPT_FOR_UNDO.map((name) => [name, matter[name]])),
    lessonId,
  };
  const moved =
    "laterUntil" in to
      ? { laterUntil: to.laterUntil }
      : stays
        ? { source: "user", reason: "said", movedTo: to.state }
        : {
            state: to.state,
            source: "user",
            reason,
            laterUntil: null,
            comesBackAt: null,
            pending: false,
            ...(to.state === "mine" ? {} : { dueAt: null }),
            ...(lesson ? { movedTo: to.state } : {}),
          };
  const count = await prisma.$transaction(async (tx) => {
    const done = await tx.mailMatter.updateMany({
      where: { id: matter.id, userId, updatedAt: matter.updatedAt },
      data: { ...moved, undo: undo as Prisma.InputJsonValue, undoToken },
    });
    if (done.count > 0 && lesson && lessonId && "state" in to) {
      await tx.mailStateLesson.create({ data: { ...lesson, id: lessonId, state: to.state } });
    }
    return done.count;
  });
  if (count > 0) return { ok: true, undoToken };
  // Something else changed it in the same moment: look again, once.
  return retry ? moveMatter(userId, emailId, to, { learn, reason, retry: false }) : { ok: false };
}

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
      undo: Prisma.DbNull,
      undoToken: null,
    },
  });
  if (count > 0 && typeof kept.lessonId === "string") {
    await prisma.mailStateLesson.deleteMany({ where: { id: kept.lessonId, userId } });
  }
  return count > 0;
}
