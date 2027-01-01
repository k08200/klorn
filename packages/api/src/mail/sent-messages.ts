/**
 * Sent messages + "waiting on" (2026-09-18): mail I sent that nobody has
 * answered. The other half of the reply axis (reply-state.ts is "do I owe
 * a reply"; this is "who owes me one") — Superhuman's "waiting on", Bond's
 * two-way tracking, Inbox Zero's Reply Zero.
 *
 * Two sources fill `SentMessage`:
 *   1. every send that goes out through Klorn (reply route, compose, the
 *      agent executor, auto replies, mailto unsubscribes) — recorded at send
 *      time with its `origin`, zero extra Gmail calls;
 *   2. a throttled scan of the Gmail Sent folder (every account, latest
 *      page, at most every 30 minutes per user) so mail sent from Gmail
 *      directly counts too;
 *   3. a one-time import of the last 12 months of the Sent folder
 *      (sent-history-import.ts, SENT_HISTORY_BACKFILL_ENABLED, default OFF).
 * Rows the scan or the import create are labelled by sent-origin-classifier.ts.
 * Rows the scan creates unlabelled are the user's own Gmail sends: they stamp
 * the mail they answered on the decision ledger (provider-replies.ts). The
 * import never does: a year of old replies says nothing about today's lanes.
 *
 * "Waiting" = the latest thing I sent in a thread is at least `minDays`
 * old and no message from someone else arrived in that thread after it.
 * The local mirror is INBOX-only, so an answer that Gmail filed elsewhere
 * (archived by a filter) is not seen — a stated limit.
 */

import { Prisma } from "@prisma/client";
import { fourStatesOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { keptAnswer, rowsVersion } from "../kept-answers.js";
import { senderEmail } from "../notify/notification-format.js";
import { dueDigestOpenTo } from "../pim/due-digest-flag.js";
import { ingestUserReplyPromise } from "../pim/reply-promise.js";
import { decodeEntities } from "./email-text.js";
import { listGmailMailbox, type MailboxItemWire } from "./gmail-mailbox.js";
import { UNKNOWN_DATE } from "./mailbox-dates.js";
import { noteProviderReplies } from "./provider-replies.js";
import { reportSentError } from "./sent-errors.js";
import { clampSentField } from "./sent-fields.js";
import { classifySentRows } from "./sent-origin-classifier.js";

/**
 * Who sent a recorded mail:
 *   - "user": a manual send through Klorn;
 *   - "approved": the agent drafted it and the user approved these exact
 *     bytes (chat approve → outbox → executor);
 *   - "auto_reply": an autonomous reply the user never saw before it left;
 *   - "unsubscribe": a mailto unsubscribe request.
 * Null = seen only by the Sent-folder scan, with no proof that Klorn sent it
 * (counted as the user's own mail; legacy rows were labelled by migration
 * 20261101000000_sent_message_origin_backfill). Relationship evidence is null,
 * "user" and "approved"; "auto_reply" and "unsubscribe" never are.
 */
export type SentOrigin = "user" | "approved" | "auto_reply" | "unsubscribe";

export interface SentMessageInput {
  gmailId: string;
  threadId: string | null;
  to: string;
  subject: string;
  sentAt: Date;
  /** "primary" or a LinkedInboxAccount id — where a live read must go. */
  inbox: string;
  /** Set by Klorn's own send paths; the Sent-folder scan leaves it out. */
  origin?: SentOrigin;
  /**
   * Set by the Sent-folder scan and the history import from
   * sent-origin-classifier.ts: written when the row is created, never on
   * update, so it cannot overwrite a label recorded at send time.
   */
  inferredOrigin?: SentOrigin;
  /**
   * The per-contact consent an unattended reply relied on (epic #1844).
   * Written whenever given (create or update); the scan never gives it.
   */
  autonomyGrantId?: string;
  /** The words of the mail, read once for the state of its matter and never stored. */
  text?: string;
}

/**
 * Upsert one sent message. Fail-soft: a bookkeeping miss must never fail a
 * send that already went out, and the periodic scan re-records anyway.
 * A record without an origin (the scan) never writes one on update, so a
 * later scan cannot erase what Klorn recorded at send time. `to` and
 * `subject` are stored truncated to SENT_FIELD_MAX. Returns whether the row
 * was written.
 */
export async function recordSentMessage(userId: string, input: SentMessageInput): Promise<boolean> {
  const { origin, inferredOrigin, text, ...rest } = input;
  const fields = { ...rest, to: clampSentField(rest.to), subject: clampSentField(rest.subject) };
  const originField = origin ? { origin } : {};
  const createOrigin = origin ?? inferredOrigin;
  const createOriginField = createOrigin ? { origin: createOrigin } : {};
  const upsert = () =>
    prisma.sentMessage.upsert({
      where: { userId_gmailId: { userId, gmailId: fields.gmailId } },
      create: { ...fields, ...createOriginField, userId },
      update: {
        threadId: fields.threadId,
        to: fields.to,
        subject: fields.subject,
        sentAt: fields.sentAt,
        inbox: fields.inbox,
        ...originField,
        // Only Klorn's unattended send passes it; the scan never does, so a
        // scan that won the insert cannot erase it.
        ...(fields.autonomyGrantId ? { autonomyGrantId: fields.autonomyGrantId } : {}),
      },
    });
  try {
    try {
      await upsert();
    } catch (err) {
      // The Sent scan can insert the same row between this upsert's read and
      // its insert. Once more: the row now exists, so the update path runs
      // and the origin still lands.
      if (!isUniqueConflict(err)) throw err;
      await upsert();
    }
    await noteSent(userId, { ...fields, text }, createOrigin);
    return true;
  } catch (err) {
    reportSentError("sent-messages.record", err, userId);
    return false;
  }
}

/** A reply that went out passes the matter to the other side (mail-state/matters.ts). */
async function noteSent(
  userId: string,
  mail: Pick<
    SentMessageInput,
    "gmailId" | "to" | "subject" | "threadId" | "inbox" | "sentAt" | "text"
  >,
  origin: SentOrigin | undefined,
): Promise<void> {
  if (!fourStatesOpenTo(userId) || origin === "auto_reply" || origin === "unsubscribe") return;
  try {
    const { noteOwnReply } = await import("../mail-state/matters.js");
    await noteOwnReply(userId, mail);
  } catch (err) {
    reportSentError("sent-messages.mail-state", err, userId);
  }
}

function isUniqueConflict(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";
}

const SENT_SYNC_INTERVAL_MS = 30 * 60_000;
const lastSentSyncAt = new Map<string, number>();

/** Which of these gmailIds the user already has a row for. */
export async function recordedGmailIds(userId: string, gmailIds: string[]): Promise<Set<string>> {
  if (gmailIds.length === 0) return new Set();
  const existing = await prisma.sentMessage.findMany({
    where: { userId, gmailId: { in: gmailIds } },
    select: { gmailId: true },
  });
  return new Set(existing.map((r) => r.gmailId));
}

type ScannedRow = Omit<SentMessageInput, "origin" | "inferredOrigin">;

/** What a stored row says about where and when a message was sent. */
interface SentStamp {
  threadId: string | null;
  sentAt: Date;
  inbox: string;
}

/**
 * The stored rows for these gmailIds, by gmailId. A sent message does not
 * change once sent, so the scan compares these fields (never the content) and
 * writes only when one differs. Rewriting every known row on every scan was up
 * to 50 upserts per mailbox, one after another, inside the scheduler's 30 s
 * budget for the user. A row whose stamp cannot be read maps to null: it is
 * written as before.
 */
async function recordedSentStamps(
  userId: string,
  gmailIds: string[],
): Promise<Map<string, SentStamp | null>> {
  if (gmailIds.length === 0) return new Map();
  const existing = await prisma.sentMessage.findMany({
    where: { userId, gmailId: { in: gmailIds } },
    select: { gmailId: true, threadId: true, sentAt: true, inbox: true },
  });
  return new Map(
    existing.map((r) => [
      r.gmailId,
      r.sentAt instanceof Date
        ? { threadId: r.threadId ?? null, sentAt: r.sentAt, inbox: r.inbox }
        : null,
    ]),
  );
}

function sameStamp(stamp: SentStamp | null | undefined, row: ScannedRow): boolean {
  return (
    !!stamp &&
    stamp.threadId === (row.threadId ?? null) &&
    stamp.inbox === row.inbox &&
    stamp.sentAt.getTime() === row.sentAt.getTime()
  );
}

function toScannedRow(item: MailboxItemWire): ScannedRow | null {
  const sentAt = new Date(item.receivedAt);
  // NaN, or the mailbox's "date unknown" epoch: never record a made-up sentAt.
  if (Number.isNaN(sentAt.getTime()) || sentAt.getTime() === UNKNOWN_DATE.getTime()) return null;
  return {
    gmailId: item.gmailId,
    threadId: item.threadId,
    to: clampSentField(item.to),
    subject: clampSentField(item.subject),
    sentAt,
    inbox: item.inbox,
    // The start of the new text, HTML-escaped ("I&#39;ll").
    ...(item.snippet ? { text: decodeEntities(item.snippet) } : {}),
  };
}

/**
 * Labels for the rows the scan is about to create, or null when they cannot be
 * read. The classifier is deliberately not behind the import's flag: a
 * Gmail-native mailto unsubscribe found by the scan is an unsubscribe too.
 */
async function labelFreshRows(
  userId: string,
  fresh: readonly ScannedRow[],
): Promise<Map<string, SentOrigin> | null> {
  if (fresh.length === 0) return new Map();
  try {
    return await classifySentRows(
      userId,
      fresh.map(({ gmailId, to, subject, sentAt, inbox }) => ({
        gmailId,
        to,
        subject,
        sentAt,
        inbox,
      })),
    );
  } catch (err) {
    reportSentError("sent-messages.classify", err, userId);
    return null;
  }
}

/**
 * Record the scanned rows: known ones only when their stamp changed, new ones
 * with their label.
 * A new row waits for the next scan when labels could not be read. Returns the
 * rows written and the gmailIds created unlabelled now: the user's own sends
 * from Gmail itself.
 */
async function recordScannedRows(
  userId: string,
  rows: readonly ScannedRow[],
  known: ReadonlyMap<string, SentStamp | null>,
  labels: ReadonlyMap<string, SentOrigin> | null,
): Promise<{ written: number; ownSends: string[] }> {
  let written = 0;
  const ownSends: string[] = [];
  for (const row of rows) {
    const isNew = !known.has(row.gmailId);
    if (isNew && labels === null) continue;
    // Stored and unchanged: nothing to write.
    if (!isNew && sameStamp(known.get(row.gmailId), row)) continue;
    const inferredOrigin = isNew ? labels?.get(row.gmailId) : undefined;
    const ok = await recordSentMessage(userId, inferredOrigin ? { ...row, inferredOrigin } : row);
    if (!ok) continue;
    written += 1;
    if (isNew && !inferredOrigin) ownSends.push(row.gmailId);
  }
  return { written, ownSends };
}

/**
 * Scan the Sent folder of every connected account (one page each) and
 * record what is there, labelling the rows it creates (sent-origin-classifier).
 * If the labels cannot be read, the rows already recorded are still updated
 * and the new ones wait for the next scan (they stay in the newest page): a
 * new row is never written unlabelled because of a classifier error.
 * Throttled per user so the scheduler can call it every tick. Returns the
 * number of rows written (0 when throttled, not connected, or failed —
 * failures are captured, never thrown).
 */
export async function syncSentMessages(userId: string, now = Date.now()): Promise<number> {
  const last = lastSentSyncAt.get(userId) ?? 0;
  if (now - last < SENT_SYNC_INTERVAL_MS) return 0;
  lastSentSyncAt.set(userId, now);
  try {
    const page = await listGmailMailbox(userId, "sent", undefined, "all");
    if (!page) return 0;
    const rows = page.items.flatMap((item) => toScannedRow(item) ?? []);
    const known = await recordedSentStamps(
      userId,
      rows.map((r) => r.gmailId),
    );
    const labels = await labelFreshRows(
      userId,
      rows.filter((r) => !known.has(r.gmailId)),
    );
    const { written, ownSends } = await recordScannedRows(userId, rows, known, labels);
    if (ownSends.length > 0) {
      await noteProviderReplies(userId, ownSends);
      await notePromisesInOwnSends(userId, page.items, ownSends);
    }
    return written;
  } catch (err) {
    reportSentError("sent-messages.sync", err, userId);
    return 0;
  }
}

/**
 * The user's own Gmail sends found now may promise something ("I'll send it
 * Thursday"): each becomes a commitment the user owes (pim/reply-promise.ts,
 * DUE_DIGEST; off: no query). The scan has Gmail's snippet only, the start of
 * the new text, HTML-escaped ("I&#39;ll"), so it is decoded first.
 */
async function notePromisesInOwnSends(
  userId: string,
  items: readonly MailboxItemWire[],
  ownSends: readonly string[],
): Promise<void> {
  if (!dueDigestOpenTo(userId)) return;
  const own = new Set(ownSends);
  for (const item of items) {
    if (!own.has(item.gmailId) || !item.snippet) continue;
    const sentAt = new Date(item.receivedAt);
    if (Number.isNaN(sentAt.getTime())) continue;
    await ingestUserReplyPromise(userId, {
      messageId: item.gmailId,
      threadId: item.threadId,
      inbox: item.inbox,
      sentAt,
      text: decodeEntities(item.snippet),
    });
  }
}

/** Test seam — the throttle is module state. */
export function resetSentSyncThrottleForTests(): void {
  lastSentSyncAt.clear();
}

export interface WaitingOnItem {
  gmailId: string;
  threadId: string;
  to: string;
  subject: string;
  /** ISO — when I sent it. */
  sentAt: string;
  daysWaiting: number;
  inbox: string;
}

export interface SentRow {
  gmailId: string;
  threadId: string | null;
  to: string;
  subject: string;
  sentAt: Date;
  inbox: string;
  origin?: string | null;
}

export interface ReplyRow {
  threadId: string | null;
  receivedAt: Date | null;
  from: string | null;
}

const DAY_MS = 86_400_000;

/**
 * The pure rule, exported for its tests. Per thread only the LATEST thing I
 * sent counts; a thread is waiting when that message is at least `minDays`
 * old and nothing from someone else arrived after it. Notes to myself and
 * my own copies (a CC to self) never count, and neither does a mailto
 * unsubscribe: no list answers one. Oldest wait first.
 */
export function computeWaitingOn(
  sent: readonly SentRow[],
  replies: readonly ReplyRow[],
  opts: { now: Date; minDays: number; userEmail: string | null },
): WaitingOnItem[] {
  const me = opts.userEmail?.trim().toLowerCase() || null;
  const latestByThread = new Map<string, SentRow>();
  for (const row of sent) {
    if (!row.threadId || row.origin === "unsubscribe") continue;
    const current = latestByThread.get(row.threadId);
    if (!current || row.sentAt > current.sentAt) latestByThread.set(row.threadId, row);
  }
  const cutoff = opts.now.getTime() - opts.minDays * DAY_MS;
  const out: WaitingOnItem[] = [];
  for (const row of latestByThread.values()) {
    if (row.sentAt.getTime() > cutoff) continue;
    const recipient = senderEmail(row.to).toLowerCase();
    if (!recipient || (me && recipient === me)) continue;
    const answered = replies.some(
      (reply) =>
        reply.threadId === row.threadId &&
        reply.receivedAt !== null &&
        reply.receivedAt > row.sentAt &&
        !(me && senderEmail(reply.from ?? "").toLowerCase() === me),
    );
    if (answered) continue;
    out.push({
      gmailId: row.gmailId,
      threadId: row.threadId as string,
      to: row.to,
      subject: row.subject,
      sentAt: row.sentAt.toISOString(),
      daysWaiting: Math.floor((opts.now.getTime() - row.sentAt.getTime()) / DAY_MS),
      inbox: row.inbox,
    });
  }
  return out.sort((a, b) => (a.sentAt < b.sentAt ? -1 : a.sentAt > b.sentAt ? 1 : 0));
}

/** Whether this sent mail is still waited on: true unless an answer to it is there to see. */
export async function isStillWaitingOn(
  userId: string,
  gmailId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const mail = await prisma.sentMessage.findFirst({
    where: { userId, gmailId },
    select: { threadId: true },
  });
  // Gone, or without its conversation: nothing says that it was answered.
  if (!mail?.threadId) return true;
  const [sent, replies, user] = await Promise.all([
    prisma.sentMessage.findMany({
      where: { userId, threadId: mail.threadId },
      select: {
        gmailId: true,
        threadId: true,
        to: true,
        subject: true,
        sentAt: true,
        inbox: true,
        origin: true,
      },
    }),
    prisma.emailMessage.findMany({
      where: { userId, threadId: mail.threadId },
      select: { threadId: true, receivedAt: true, from: true },
    }),
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
  ]);
  const opts = { now, minDays: 0, userEmail: user?.email ?? null };
  return computeWaitingOn(sent, replies, opts).length > 0;
}

export const WAITING_ON_DEFAULT_MIN_DAYS = 2;
const WAITING_ON_WINDOW_DAYS = 30;

interface WaitingRows {
  sent: SentRow[];
  replies: ReplyRow[];
  userEmail: string | null;
}

/**
 * What I sent since `since` and what came in those threads. Open apps ask every
 * minute, so it is read again only when one of the rows is another
 * (kept-answers.ts). Sent rows have no time of change: all they say is compared.
 */
const waitingRows = (userId: string, since: Date): Promise<WaitingRows> => {
  const from = Prisma.sql`(${since}::timestamptz AT TIME ZONE 'UTC')`;
  const sent = Prisma.sql`"SentMessage" s WHERE s."userId" = ${userId} AND s."sentAt" >= ${from}
    AND s."threadId" IS NOT NULL`;
  return keptAnswer<WaitingRows>({
    userId,
    name: "waiting-on",
    versions: [
      Prisma.sql`SELECT ${since.toISOString()}::text`,
      rowsVersion(sent, [
        Prisma.sql`s."gmailId"`,
        Prisma.sql`s."threadId"`,
        Prisma.sql`s."to"`,
        Prisma.sql`s."subject"`,
        Prisma.sql`s."sentAt"`,
        Prisma.sql`s."inbox"`,
        Prisma.sql`s."origin"`,
      ]),
      rowsVersion(
        Prisma.sql`"EmailMessage" e WHERE e."userId" = ${userId} AND e."receivedAt" >= ${from}
          AND e."threadId" IN (SELECT s."threadId" FROM ${sent})`,
        [
          Prisma.sql`e."id"`,
          Prisma.sql`e."threadId"`,
          Prisma.sql`e."receivedAt"`,
          Prisma.sql`e."from"`,
        ],
      ),
      Prisma.sql`SELECT "email" FROM "User" WHERE "id" = ${userId}`,
    ],
    load: async () => ({ whole: true, answer: await readWaitingRows(userId, since) }),
  });
};

/** Two queries: sent rows in the window, replies in those threads. */
async function readWaitingRows(userId: string, since: Date): Promise<WaitingRows> {
  const sent = await prisma.sentMessage.findMany({
    where: { userId, sentAt: { gte: since }, threadId: { not: null } },
    select: {
      gmailId: true,
      threadId: true,
      to: true,
      subject: true,
      sentAt: true,
      inbox: true,
      origin: true,
    },
  });
  if (!sent.length) return { sent, replies: [], userEmail: null };
  const threadIds = [...new Set(sent.map((s) => s.threadId).filter((t): t is string => !!t))];
  const [replies, user] = await Promise.all([
    prisma.emailMessage.findMany({
      where: { userId, threadId: { in: threadIds }, receivedAt: { gte: since } },
      select: { threadId: true, receivedAt: true, from: true },
    }),
    prisma.user.findUnique({ where: { id: userId }, select: { email: true } }),
  ]);
  return { sent, replies, userEmail: user?.email ?? null };
}

/** The rule over the last WAITING_ON_WINDOW_DAYS days. */
export async function waitingOnThreads(
  userId: string,
  opts: { minDays?: number; now?: Date } = {},
): Promise<WaitingOnItem[]> {
  const now = opts.now ?? new Date();
  const minDays = opts.minDays ?? WAITING_ON_DEFAULT_MIN_DAYS;
  const since = now.getTime() - WAITING_ON_WINDOW_DAYS * DAY_MS;
  // From the start of that day, so that the rows are the same all day long.
  const rows = await waitingRows(userId, new Date(Math.floor(since / DAY_MS) * DAY_MS));
  return computeWaitingOn(
    rows.sent.filter(({ sentAt }) => sentAt.getTime() >= since),
    rows.replies.filter(({ receivedAt }) => receivedAt !== null && receivedAt.getTime() >= since),
    { now, minDays, userEmail: rows.userEmail },
  );
}
