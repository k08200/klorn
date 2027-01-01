/**
 * From a new mail to the state of its matter (FOUR_STATES_ENABLED): its matter is found or
 * made, a rule says what it means where one can (certain.ts), and otherwise the mail waits
 * for the model (reading-queue.ts). Called once the mail has its lane, which it never
 * touches, so that what the judge thinks of a fraud is known.
 */

import type { MailState } from "@klorn/contract";
import type { MailMatter } from "@prisma/client";
import { fourStatesOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { parseStoredFacts } from "../judge/v3/facts-store.js";
import {
  forbidsAutoResponse,
  parseStoredAutoResponseHeaders,
} from "../mail/auto-response-headers.js";
import { isSuspectedFraud } from "../mail/suspected-fraud.js";
import { getUserTimeZone } from "../user-timezone.js";
import { certainState } from "./certain.js";
import { endsByWord, type Finding } from "./finished.js";
import { mayAsk, withLearned, withRule } from "./learned.js";
import { applyReading, arrive, beforeOf } from "./matters.js";
import { type Point, storedPoints } from "./points.js";
import {
  HISTORY_MAILS,
  OPEN_MATTERS,
  type OwnInput,
  type Stands,
  type StateInput,
} from "./prompt.js";
import { referenceNumbers } from "./refs.js";
import type { SenderCheck } from "./settle.js";
import { firstAsk } from "./stored.js";

export const MAIL_COLUMNS = {
  id: true,
  gmailId: true,
  threadId: true,
  linkedInboxAccountId: true,
  from: true,
  fromAddress: true,
  to: true,
  cc: true,
  subject: true,
  snippet: true,
  body: true,
  labels: true,
  receivedAt: true,
  dmarcPass: true,
  listUnsubscribeUrl: true,
  listUnsubscribeMailto: true,
  autoResponseHeaders: true,
} as const;

export const readMail = (userId: string, id: string) =>
  prisma.emailMessage.findFirst({ where: { id, userId }, select: MAIL_COLUMNS });

export type StateMail = NonNullable<Awaited<ReturnType<typeof readMail>>>;

export function senderCheckOf(mail: { dmarcPass: boolean | null }): SenderCheck {
  return mail.dmarcPass === null ? "none" : mail.dmarcPass ? "pass" : "fail";
}

export const textOf = (mail: { body: string | null; snippet: string | null }): string =>
  mail.body?.trim() || mail.snippet || "";

const isList = (mail: StateMail) =>
  mail.listUnsubscribeUrl !== null || mail.listUnsubscribeMailto !== null;

/** What the facts of this mail say is asked, and by when. */
async function askOf(userId: string, emailId: string) {
  const row = await prisma.attentionFacts.findUnique({
    where: { userId_source_sourceId: { userId, source: "EMAIL", sourceId: emailId } },
  });
  return firstAsk(row ? parseStoredFacts(row).facts : null);
}

/** Writes what a mail means, with what the user's own moves taught, and rings if it should. */
export async function settleMatter(
  userId: string,
  matterId: string,
  mail: StateMail,
  settled: Finding,
  source: "model" | "rule",
  open: readonly Point[] | null = null,
): Promise<boolean> {
  let final: Finding = settled.keeps
    ? settled
    : ((await withRule(userId, mail.fromAddress, settled)) ??
      (await withLearned(
        userId,
        matterId,
        { ...mail, senderCheck: senderCheckOf(mail) },
        settled,
      )));
  const closes = final.state === "done" && source === "model" && endsByWord(final.reason);
  const ask =
    !final.keeps && (final.state === "mine" || closes) ? await askOf(userId, mail.id) : null;
  // What was read of the mail itself asks something of the user by a day still ahead.
  if (closes && ask?.dueAt && ask.dueAt > mail.receivedAt) {
    final = { state: "mine", reason: "left", ring: false };
  }
  // Read as finished, and the mail speaks against it: worth a question.
  if (final.reason === "left" && source === "model" && (await mayAsk(userId, mail.fromAddress))) {
    final = { ...final, reason: "doubt" };
  }
  const written = await applyReading(userId, matterId, mail, {
    ...final,
    source,
    open,
    ...(final.state === "mine" ? ask : {}),
  });
  if (written && final.ring && final.reason !== "caution") {
    const { ringForState } = await import("./ring.js");
    await ringForState(userId, mail);
  }
  return written;
}

/** A new mail has its lane. Resolves once its matter is settled or waits for the model. */
export async function noteNewMail(userId: string, emailId: string): Promise<void> {
  if (!fourStatesOpenTo(userId)) return;
  const mail = await readMail(userId, emailId);
  if (!mail) return;
  const senderCheck = senderCheckOf(mail);
  const text = textOf(mail);
  const refs = referenceNumbers(mail.subject, text);
  const { matter, before } = await arrive(userId, {
    ...mail,
    address: mail.fromAddress,
    refs,
    senderCheck,
  });
  // A mail that came late behind a newer one of its conversation.
  if (matter.lastEmailId !== mail.id || !matter.pending) return;
  const certain = certainState({
    subject: mail.subject,
    body: text,
    labels: mail.labels,
    hasListUnsubscribe: isList(mail),
    senderCheck,
    suspicious: await isSuspectedFraud(userId, mail),
    before: before?.state ?? null,
    knownOrder: before?.reason === "s59" && refs.some((ref) => matter.refs.includes(ref)),
  });
  if (certain) {
    await settleMatter(userId, matter.id, mail, certain, "rule");
    return;
  }
  const { queueReading } = await import("./reading-queue.js");
  queueReading(userId, matter.id);
}

const STATE_WORDS = {
  mine: "mine",
  waiting: "waiting",
  see: "see",
  done: "done",
} as const satisfies Record<MailState, string>;

/** The earlier mail of the matter: what came in, and the day and subject of what went out. */
async function historyOf(
  userId: string,
  matter: MailMatter,
  mail: { id: string; receivedAt: Date },
  /** The user's own mail that is being read: not part of what came before it. */
  sentAt?: Date,
) {
  const threads = await prisma.mailMatterThread.findMany({
    where: { userId, matterId: matter.id },
    select: { threadKey: true },
    take: 20,
  });
  const ids = threads.flatMap(({ threadKey }) => {
    const at = threadKey.indexOf(":");
    return [{ account: threadKey.slice(0, at) || null, threadId: threadKey.slice(at + 1) }];
  });
  if (ids.length === 0) return [];
  const [came, went] = await Promise.all([
    prisma.emailMessage.findMany({
      where: {
        userId,
        id: { not: mail.id },
        receivedAt: { lte: mail.receivedAt },
        OR: ids.map(({ account, threadId }) => ({ linkedInboxAccountId: account, threadId })),
      },
      orderBy: { receivedAt: "desc" },
      take: HISTORY_MAILS,
      select: { from: true, subject: true, body: true, snippet: true, receivedAt: true },
    }),
    prisma.sentMessage.findMany({
      where: {
        userId,
        sentAt: sentAt ? { lt: sentAt } : { lte: mail.receivedAt },
        OR: ids.map(({ account, threadId }) => ({ inbox: account ?? "primary", threadId })),
      },
      orderBy: { sentAt: "desc" },
      take: HISTORY_MAILS,
      select: { subject: true, sentAt: true },
    }),
  ]);
  return [
    ...came.map((row) => ({
      at: row.receivedAt,
      by: "them" as const,
      from: row.from,
      subject: row.subject,
      text: textOf(row),
    })),
    ...went.map((row) => ({
      at: row.sentAt,
      by: "owner" as const,
      from: "",
      subject: row.subject,
      text: null,
    })),
  ]
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(-HISTORY_MAILS);
}

/** Other matters of this account still open, the newest first. */
async function openMattersOf(userId: string, matter: MailMatter) {
  const open = await prisma.mailMatter.findMany({
    where: {
      userId,
      id: { not: matter.id },
      linkedInboxAccountId: matter.linkedInboxAccountId,
      state: { in: ["mine", "waiting"] },
    },
    orderBy: { lastMailAt: "desc" },
    take: OPEN_MATTERS,
    select: { state: true, lastEmailId: true },
  });
  const mails = await prisma.emailMessage.findMany({
    where: { userId, id: { in: open.map(({ lastEmailId }) => lastEmailId) } },
    select: { id: true, from: true, subject: true },
  });
  const byId = new Map(mails.map((row) => [row.id, row]));
  return open.flatMap(({ state, lastEmailId }) => {
    const row = byId.get(lastEmailId);
    const word = STATE_WORDS[state as MailState];
    return row && word ? [{ state: word, text: `${row.from}: ${row.subject}` }] : [];
  });
}

/** An open matter as it stood, with what was open in it; null for any other. */
export const standsOf = (
  before: { state: string } | null,
  { open }: Pick<MailMatter, "open">,
): Stands | null =>
  before?.state === "mine" || before?.state === "waiting"
    ? { state: before.state, open: storedPoints(open) }
    : null;

/** What the model is given about a mail of the user's own. */
export async function ownInputFor(
  userId: string,
  matter: MailMatter,
  mail: { sentAt: Date; to: string; subject: string; text: string },
  stands: Stands | null,
): Promise<OwnInput> {
  const [timeZone, history] = await Promise.all([
    getUserTimeZone(userId),
    historyOf(userId, matter, { id: "", receivedAt: mail.sentAt }, mail.sentAt),
  ]);
  return { ...mail, timeZone, history, stands };
}

/** Everything the model is given about a mail; scripts/mail-state-bench.ts builds the same. */
export async function stateInputFor(
  userId: string,
  matter: MailMatter,
  mail: StateMail,
): Promise<StateInput> {
  const [timeZone, user, linked, history, matters] = await Promise.all([
    getUserTimeZone(userId),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } }),
    mail.linkedInboxAccountId
      ? prisma.linkedInboxAccount.findFirst({
          where: { id: mail.linkedInboxAccountId, userId },
          select: { email: true },
        })
      : null,
    historyOf(userId, matter, mail),
    openMattersOf(userId, matter),
  ]);
  const headers = parseStoredAutoResponseHeaders(mail.autoResponseHeaders);
  return {
    receivedAt: mail.receivedAt,
    timeZone,
    owner: { name: user?.name ?? null, address: linked?.email ?? user?.email ?? null },
    history,
    matters,
    stands: standsOf(beforeOf(matter).before, matter),
    senderCheck: senderCheckOf(mail),
    automatic: isList(mail) || (headers !== null && forbidsAutoResponse(headers)),
    from: mail.from,
    to: mail.to,
    cc: mail.cc,
    subject: mail.subject,
    body: textOf(mail),
  };
}
