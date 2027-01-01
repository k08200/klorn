/**
 * "Due soon" (DUE_DIGEST, deadline plan decision 4): the open commitments the
 * user owes that are due within the next 24 hours or are already overdue,
 * read from the Commitment ledger. One selection serves both surfaces, so they
 * never disagree: Today's "Due soon" group (routes/due-soon.ts) and the one
 * phone alert a day (pim/due-digest.ts).
 *
 * What takes a row out (the founder's completion signals, on the ledger):
 *   1. the user's reply in the thread → completionSuggestedAt (a reply that is
 *      itself a promise is the next commitment instead; pim/reply-promise.ts);
 *   2. the person owed acknowledging receipt → completionSuggestedAt
 *      (pim/commitment-completion.ts). Both only SUGGEST: the row stays OPEN and
 *      Today still lists it, marked; the bundle leaves it out;
 *   3. the mail marked Done or archived in Klorn → the row is closed DONE, with
 *      a receipt (resolveHandledInKlorn); "Later" on the mail hides the row
 *      while the mail is snoozed (nothing is written);
 *   4. no signal → it stays open and is listed, with "Already handled".
 *
 * Deadlines are bucketed by judge/v3/due-bucket.ts in the user's zone
 * (AutomationConfig.timezone, Asia/Seoul when unset), the same function the
 * mail row's D-n chip reads.
 */

import type { DueSoonItem, DueSoonOrigin } from "@klorn/contract";
import type { CommitmentStatus } from "@prisma/client";
import { checklistOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { AGING_REASON_PREFIX } from "../judge/attention-aging.js";
import { DUE_SOON_MS, dueBucket } from "../judge/v3/due-bucket.js";
import { wordsStateHour } from "../judge/v3/due-clock.js";
import { isTombstonedId } from "../mail/imap-tombstone.js";
import { isVerificationSubject } from "../mail/verification-code.js";
import { captureDbFailure } from "../report-db-failure.js";
import { getUserTimeZone } from "../user-timezone.js";
import { ASK_DEDUP_PREFIX, maybeSyncAskCommitments, pastDueWhenRead } from "./ask-commitments.js";
import { maybeRefreshCompletionSuggestions } from "./commitment-completion.js";
import { writeCommitmentReceipt } from "./commitment-receipts.js";
import { updateCommitment } from "./commitments.js";
import { dueDigestOpenTo } from "./due-digest-flag.js";
import { PROMISE_DEDUP_PREFIX } from "./promise-keys.js";

/** Overdue rows older than this are left out: a month-old miss is not "due soon". */
export const DUE_SOON_OVERDUE_MAX_DAYS = 30;
/** Rows read per list. */
export const DUE_SOON_READ_LIMIT = 200;
/** Rows listed. */
export const DUE_SOON_LIST_LIMIT = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
const PRIMARY_INBOX = "primary";

/** One open ledger row with what the list needs from its mail. */
export interface DueSoonRow {
  id: string;
  title: string;
  status: CommitmentStatus;
  dueAt: Date | null;
  dueText: string | null;
  evidenceText: string | null;
  dedupKey: string | null;
  counterpartyName: string | null;
  counterpartyEmail: string | null;
  completionSuggestedAt: Date | null;
  threadId: string | null;
  createdAt: Date;
  /** The mail the row is anchored on (sourceId), when it is a mail the user has. */
  mail: { id: string; subject: string | null; linkedInboxAccountId: string | null } | null;
  /** That mail's AttentionItem status: SNOOZED = "Later" in Klorn. */
  mailItemStatus: string | null;
}

export function originOf(dedupKey: string | null): DueSoonOrigin {
  if (dedupKey?.startsWith(ASK_DEDUP_PREFIX)) return "ask";
  if (dedupKey?.startsWith(PROMISE_DEDUP_PREFIX)) return "promise";
  return "ledger";
}

/**
 * Whether the row's own words give the hour of its deadline. A row made by hand,
 * or with no words, was not read from a text: its time is what someone entered.
 */
export function statesItsHour(
  row: Pick<DueSoonRow, "dueAt" | "dueText" | "evidenceText" | "dedupKey">,
  timeZone: string,
): boolean {
  if (!row.dueAt || row.dedupKey === null) return true;
  const { dueAt, dueText, evidenceText } = row;
  if (!dueText && !evidenceText) return true;
  return (
    (!!dueText && wordsStateHour(dueText, dueAt, timeZone, { phrase: true })) ||
    (!!evidenceText && wordsStateHour(evidenceText, dueAt, timeZone))
  );
}

function threadKeyOf(row: DueSoonRow): string | null {
  if (!row.threadId) return null;
  return `${row.mail?.linkedInboxAccountId ?? PRIMARY_INBOX}:${row.threadId}`;
}

/**
 * An ask row made before ask-commitments.ts refused such asks: a sign-in code
 * mail's, or one long past due when Klorn first read it (createdAt, when the
 * row was made from it). Never a promise or a hand-made row.
 */
export function neverOwed(row: DueSoonRow): boolean {
  if (originOf(row.dedupKey) !== "ask") return false;
  return isVerificationSubject(row.mail?.subject ?? "") || readLate(row);
}

/** An ask row whose deadline was long past when it was made. */
function readLate(row: DueSoonRow): boolean {
  return (
    originOf(row.dedupKey) === "ask" &&
    row.dueAt !== null &&
    pastDueWhenRead(row.dueAt, row.createdAt)
  );
}

/** How many of the rows read the late-read rule hides (logged for a week, loadDueSoon). */
export function countReadLate(rows: readonly DueSoonRow[]): number {
  return rows.filter(readLate).length;
}

/** Where the row's deadline sits: a row whose words give no hour is overdue only after its day. */
function positionOf(row: DueSoonRow, now: Date, timeZone: string) {
  return dueBucket(row.dueAt as Date, now, timeZone, statesItsHour(row, timeZone));
}

/** What is still ahead first, soonest first; then what was missed, most recent first. */
function byWhatIsNext(now: Date, timeZone: string): (a: DueSoonRow, b: DueSoonRow) => number {
  const missed = (r: DueSoonRow) => positionOf(r, now, timeZone).bucket === "overdue";
  return (a, b) => {
    const dueA = (a.dueAt as Date).getTime();
    const dueB = (b.dueAt as Date).getTime();
    const missedA = missed(a);
    if (missedA !== missed(b)) return missedA ? 1 : -1;
    return missedA ? dueB - dueA : dueA - dueB;
  };
}

/**
 * The due-soon list, pure: open rows due at most 24 hours from `now` and at
 * most DUE_SOON_OVERDUE_MAX_DAYS overdue: what is still ahead first (soonest
 * first), then what was missed (most recent first).
 * Left out: rows whose mail is snoozed ("Later"); asks the user never owed
 * (neverOwed); with includeSuggested false
 * (the bundle), rows a later message suggests were done; and an ask the user
 * answered with a promise in the same thread and account, since the promise
 * row (made after it) is what they owe now.
 */
export function selectDueSoon(
  rows: readonly DueSoonRow[],
  now: Date,
  timeZone: string,
  opts: { includeSuggested: boolean },
): DueSoonItem[] {
  const horizon = now.getTime() + DUE_SOON_MS;
  const floor = now.getTime() - DUE_SOON_OVERDUE_MAX_DAYS * DAY_MS;
  const open = rows.filter(
    (r) =>
      r.status === "OPEN" &&
      r.dueAt !== null &&
      r.dueAt.getTime() <= horizon &&
      r.dueAt.getTime() >= floor &&
      r.mailItemStatus !== "SNOOZED" &&
      !neverOwed(r) &&
      (opts.includeSuggested || r.completionSuggestedAt === null),
  );
  // The latest promise per thread: an ask made before it is superseded.
  const promiseAt = new Map<string, number>();
  for (const r of rows) {
    const key = threadKeyOf(r);
    if (!key || r.status !== "OPEN" || originOf(r.dedupKey) !== "promise") continue;
    promiseAt.set(key, Math.max(promiseAt.get(key) ?? 0, r.createdAt.getTime()));
  }
  return open
    .filter((r) => {
      if (originOf(r.dedupKey) !== "ask") return true;
      const key = threadKeyOf(r);
      const at = key ? promiseAt.get(key) : undefined;
      return at === undefined || r.createdAt.getTime() > at;
    })
    .sort(byWhatIsNext(now, timeZone))
    .slice(0, DUE_SOON_LIST_LIMIT)
    .map((r) => {
      const dueAt = r.dueAt as Date;
      const position = positionOf(r, now, timeZone);
      return {
        id: r.id,
        title: r.title,
        dueAt: dueAt.toISOString(),
        dueText: r.dueText,
        dueBucket: position.bucket,
        dueDays: position.days,
        dueTimeKnown: statesItsHour(r, timeZone),
        evidence: r.evidenceText,
        origin: originOf(r.dedupKey),
        counterpartyName: r.counterpartyName,
        counterpartyEmail: r.counterpartyEmail,
        emailId: r.mail?.id ?? null,
        subject: r.mail?.subject ?? null,
        linkedInboxAccountId: r.mail?.linkedInboxAccountId ?? null,
        completionSuggested: r.completionSuggestedAt !== null,
      };
    });
}

/** The user's open rows near their deadline, with their mail. Scoped by userId throughout. */
export async function loadDueSoonRows(userId: string, now: Date): Promise<DueSoonRow[]> {
  const rows = await prisma.commitment.findMany({
    where: {
      userId,
      status: "OPEN",
      owner: "USER",
      dueAt: {
        lte: new Date(now.getTime() + DUE_SOON_MS),
        gte: new Date(now.getTime() - DUE_SOON_OVERDUE_MAX_DAYS * DAY_MS),
      },
    },
    select: {
      id: true,
      title: true,
      status: true,
      dueAt: true,
      dueText: true,
      evidenceText: true,
      dedupKey: true,
      counterpartyName: true,
      counterpartyEmail: true,
      completionSuggestedAt: true,
      threadId: true,
      createdAt: true,
      sourceType: true,
      sourceId: true,
    },
    // Latest due first: at the read limit it is the oldest misses that fall off.
    orderBy: { dueAt: "desc" },
    take: DUE_SOON_READ_LIMIT,
  });
  const mailIds = [
    ...new Set(rows.flatMap((r) => (r.sourceType === "EMAIL" && r.sourceId ? [r.sourceId] : []))),
  ];
  const [mails, items] =
    mailIds.length === 0
      ? [[], []]
      : await Promise.all([
          prisma.emailMessage.findMany({
            where: { userId, id: { in: mailIds } },
            select: { id: true, subject: true, linkedInboxAccountId: true },
          }),
          prisma.attentionItem.findMany({
            where: { userId, source: "EMAIL", sourceId: { in: mailIds } },
            select: { sourceId: true, status: true },
          }),
        ]);
  const mailById = new Map(mails.map((m) => [m.id, m]));
  const statusByMail = new Map(items.map((i) => [i.sourceId, i.status as string]));
  return rows.map(({ sourceType, sourceId, ...r }) => {
    const mail = sourceType === "EMAIL" && sourceId ? (mailById.get(sourceId) ?? null) : null;
    return {
      ...r,
      mail,
      mailItemStatus: mail ? (statusByMail.get(mail.id) ?? null) : null,
    };
  });
}

const LATE_LOG_USERS_MAX = 10_000;
const lastLateCount = new Map<string, number>();

/**
 * One line each time the number of rows the late-read rule hides from a user's
 * Today changes. A count only: no user, no mail. Temporary, to see for a week
 * that the rule hides few rows (remove after 2026-12-30).
 */
function logReadLate(userId: string, hidden: number): void {
  if ((lastLateCount.get(userId) ?? 0) === hidden) return;
  if (lastLateCount.size >= LATE_LOG_USERS_MAX) lastLateCount.clear();
  lastLateCount.set(userId, hidden);
  console.log(`[DUE] late-read asks hidden=${hidden}`);
}

/** Today's list (suggested rows included, marked) or the bundle's (left out). */
export async function loadDueSoon(
  userId: string,
  now: Date,
  opts: { includeSuggested: boolean },
): Promise<{ items: DueSoonItem[]; timeZone: string }> {
  const [timeZone, rows] = await Promise.all([
    getUserTimeZone(userId),
    loadDueSoonRows(userId, now),
  ]);
  if (opts.includeSuggested) logReadLate(userId, countReadLate(rows));
  return { items: selectDueSoon(rows, now, timeZone, opts), timeZone };
}

/** A mail the USER closed in Klorn: Done / archive (RESOLVED, not aged out) or dismissed. */
export function closedByUser(item: { status: string; resolvedReason: string | null }): boolean {
  if (item.status === "DISMISSED") return true;
  if (item.status !== "RESOLVED") return false;
  // The aging sweep resolves on its own rules; only "acted" means the user acted
  // (the mail left every folder Klorn reads it from).
  return item.resolvedReason === null || item.resolvedReason === `${AGING_REASON_PREFIX}acted`;
}

const RESOLVE_LIMIT = 200;

/**
 * Signal 3: the open USER rows whose mail the user marked Done (DISMISSED) or
 * archived (RESOLVED: in Klorn, which also deletes the mail row, or in the
 * mailbox itself) are closed DONE, each with a receipt. Age-outs and an IMAP
 * repair are not the user and close nothing; Later only hides the row. A promise the user
 * wrote (madeBy USER) is left alone: its mail is only where it was said, and
 * replying in Klorn closes that mail at the very moment the promise is made.
 * With the checklist open to the user nothing is closed: the row is asked about
 * instead ("Is this done?").
 * Returns how many it closed.
 */
export async function resolveHandledInKlorn(userId: string, now = new Date()): Promise<number> {
  const open = await prisma.commitment.findMany({
    where: {
      userId,
      status: "OPEN",
      owner: "USER",
      sourceType: "EMAIL",
      sourceId: { not: null },
      NOT: { madeBy: "USER" },
    },
    select: { id: true, sourceId: true, dueAt: true },
    take: RESOLVE_LIMIT,
  });
  if (open.length === 0) return 0;
  const mailIds = [...new Set(open.map((r) => r.sourceId as string))];
  const [items, mails] = await Promise.all([
    prisma.attentionItem.findMany({
      where: {
        userId,
        source: "EMAIL",
        sourceId: { in: mailIds },
        status: { in: ["RESOLVED", "DISMISSED"] },
      },
      select: { sourceId: true, status: true, resolvedReason: true },
    }),
    prisma.emailMessage.findMany({
      where: { userId, id: { in: mailIds } },
      select: { id: true, gmailId: true, linkedInboxAccountId: true },
    }),
  ]);
  // An IMAP UID-validity repair tombstones the mail and resolves its item: the
  // system's repair, not the user's archive.
  const repaired = new Set(mails.filter((m) => isTombstonedId(m.gmailId)).map((m) => m.id));
  const closed = new Map(items.filter(closedByUser).map((i) => [i.sourceId, i.status]));
  const accountOf = new Map(mails.map((m) => [m.id, m.linkedInboxAccountId]));
  let resolved = 0;
  for (const row of open) {
    const itemStatus = closed.get(row.sourceId as string);
    if (!itemStatus || repaired.has(row.sourceId as string)) continue;
    // With the checklist nothing is ticked off by itself: the closed mail only asks.
    if (checklistOpenTo(userId)) {
      await prisma.commitment.updateMany({
        where: { id: row.id, userId, status: "OPEN", completionSuggestedAt: null },
        data: { completionSuggestedAt: now },
      });
      continue;
    }
    await writeCommitmentReceipt({
      userId,
      action: "commitment_resolved_in_klorn",
      target: row.id,
      input: { commitmentId: row.id, mailId: row.sourceId, mailStatus: itemStatus },
      payload: { commitmentId: row.id, status: "DONE" },
      commitmentIds: [row.id],
      linkedInboxAccountId: accountOf.get(row.sourceId as string) ?? null,
      snapshot: { status: "OPEN" },
      outcome: "done",
      approvedAt: now,
      // The user's own Done / archive in Klorn is the approval.
      approvedBy: userId,
    });
    await updateCommitment(row.id, userId, { status: "DONE" });
    resolved++;
  }
  return resolved;
}

const REFRESH_COOLDOWN_MS = 60_000;
const REFRESH_TRACKED_USERS_MAX = 10_000;
const lastRefreshAt = new Map<string, number>();

/** Test seam: the cooldown is module state. */
export function resetDueStateThrottleForTests(): void {
  lastRefreshAt.clear();
}

/**
 * Bring the ledger up to date before a list or the bundle reads it: the asks
 * into rows (throttled inside), the completion suggestions (throttled inside),
 * and signal 3, at most once a minute per user. Never throws: the list must
 * show even when a step failed (it is reported).
 */
export async function refreshDueState(userId: string, now = new Date()): Promise<void> {
  if (!dueDigestOpenTo(userId)) return;
  const last = lastRefreshAt.get(userId);
  if (last !== undefined && now.getTime() - last < REFRESH_COOLDOWN_MS) return;
  if (lastRefreshAt.size >= REFRESH_TRACKED_USERS_MAX) lastRefreshAt.clear();
  lastRefreshAt.set(userId, now.getTime());
  try {
    await maybeSyncAskCommitments(userId, now);
    await resolveHandledInKlorn(userId, now);
  } catch (err) {
    captureDbFailure("[DUE] due-soon refresh failed", err, {
      tags: { scope: "due_digest.refresh" },
      extra: { userId },
    });
  }
  await maybeRefreshCompletionSuggestions(userId, now.getTime());
}
