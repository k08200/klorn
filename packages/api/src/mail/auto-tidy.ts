/**
 * Auto-tidy for promotions (docs/superpowers/plans/2026-12-24-mail-auto-tidy.md).
 * For each user who turned it on, the sweep looks at mail that arrived 1 to 24
 * hours ago, and after the switch went on. The pure rule (auto-tidy-rule.ts)
 * picks the promotions; what the sender is about (auto-tidy-topic.ts) and what
 * the user answered decide the rest:
 *
 *   - "keep" for the sender: stays;
 *   - "delete" for the sender: mail that arrived after the answer goes to Trash;
 *   - no answer: goes only for a clear topic (sales, a service's own news,
 *     community news) of a sender whose mail the user does not open. Any other
 *     sender is asked about once and its mail stays until the user answers.
 *
 * Older mail is never looked at. With MAIL_AUTO_TIDY_ENABLED off this makes no
 * query at all.
 */

import type { MailTidySender, Prisma } from "@prisma/client";
import { mailAutoTidyReach } from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { endIfBrokenOff, endIfStopping, finishAlways } from "../handover/stop-signal.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import { contextReader } from "./auto-tidy-context.js";
import { DAY_MS, moveToTrash, notInLedger, reportTidyFailure, roomLeft } from "./auto-tidy-move.js";
import { decidePromotionTidy, type TidyContext, type TidyDecision } from "./auto-tidy-rule.js";
import { usersTidying } from "./auto-tidy-settings.js";
import { isClearTopic, sortSender } from "./auto-tidy-topic.js";
import { displayNameOf, extractEmailAddress } from "./email-address.js";

export const TIDY_DELAY_MS = 60 * 60 * 1000;
export const TIDY_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const CONTEXT_CHUNK = 200;
/** New senders sorted per user and sweep; the rest wait for the next one. */
const SORTS_PER_SWEEP = 10;
const SUBJECTS_PER_SORT = 5;
/** A sender whose sorting failed is not tried again for this long. */
const SORT_RETRY_MS = 6 * 60 * 60 * 1000;
const FAILED_SORTS_HELD = 5000;
/** This many of a sender's mails opened by the user since the switch: ask, even for a clear topic. */
export const READS_THAT_ASK = 2;

const CANDIDATE_SELECT = {
  id: true,
  gmailId: true,
  receivedAt: true,
  from: true,
  subject: true,
  labels: true,
  isStarred: true,
  isRead: true,
  autoReadAt: true,
  repliedAt: true,
  threadId: true,
  hasListHeader: true,
  listUnsubscribeMailto: true,
  listUnsubscribeUrl: true,
} satisfies Prisma.EmailMessageSelect;

type Candidate = Prisma.EmailMessageGetPayload<{ select: typeof CANDIDATE_SELECT }>;

/** SILENT mail with bulk evidence in the window that no clean-up has touched. */
async function candidatesFor(userId: string, since: Date, now: Date): Promise<Candidate[]> {
  const settledBefore = new Date(now.getTime() - TIDY_DELAY_MS);
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      receivedAt: { gte: since > dayAgo ? since : dayAgo, lte: settledBefore },
      // A mail synced late has not been in Klorn for the hour yet.
      createdAt: { lte: settledBefore },
      isStarred: false,
      // Read by the user, not by Klorn's own mark: it stays anyway.
      NOT: { isRead: true, autoReadAt: null },
      OR: [
        { labels: { has: "CATEGORY_PROMOTIONS" } },
        { listUnsubscribeUrl: { not: null } },
        { listUnsubscribeMailto: { not: null } },
        { hasListHeader: true },
        { subject: { contains: "(광고)" } },
        { subject: { contains: "[광고]" } },
      ],
    },
    select: CANDIDATE_SELECT,
    orderBy: { receivedAt: "asc" },
  });
  if (rows.length === 0) return [];
  const silent = await prisma.attentionItem.findMany({
    where: {
      userId,
      source: "EMAIL",
      sourceId: { in: rows.map((row) => row.id) },
      tier: "SILENT",
    },
    select: { sourceId: true },
  });
  const isSilent = new Set(silent.map((row) => row.sourceId));
  return notInLedger(
    userId,
    rows.filter((row) => isSilent.has(row.id)),
  );
}

function decide(mail: Candidate, context: TidyContext): TidyDecision {
  return decidePromotionTidy(
    {
      ...mail,
      hasListHeader:
        mail.hasListHeader === true ||
        mail.listUnsubscribeUrl !== null ||
        mail.listUnsubscribeMailto !== null,
    },
    context,
  );
}

interface Match {
  mail: Candidate;
  address: string;
  outcome: "match" | "not_bulk";
}

async function matchesOf(userId: string, mails: readonly Candidate[], now: Date): Promise<Match[]> {
  const matches: Match[] = [];
  for (let start = 0; start < mails.length; start += CONTEXT_CHUNK) {
    const chunk = mails.slice(start, start + CONTEXT_CHUNK);
    const contextOf = await contextReader(userId, chunk, now);
    for (const mail of chunk) {
      const { outcome } = decide(mail, contextOf(mail));
      const address = extractEmailAddress(mail.from);
      if (outcome !== "keep" && address) matches.push({ mail, address, outcome });
    }
  }
  return matches;
}

const failedSorts = new Map<string, number>();

function sortFailed(key: string, now: Date): void {
  if (failedSorts.size >= FAILED_SORTS_HELD) failedSorts.clear();
  failedSorts.set(key, now.getTime());
}

async function sortNewSender(
  userId: string,
  address: string,
  mails: readonly Candidate[],
  now: Date,
): Promise<MailTidySender | null> {
  const key = `${userId}:${address}`;
  if (now.getTime() - (failedSorts.get(key) ?? 0) < SORT_RETRY_MS) return null;
  try {
    const topic = await sortSender(userId, {
      from: mails[0]?.from ?? address,
      subjects: mails.slice(-SUBJECTS_PER_SORT).map((mail) => mail.subject),
    });
    failedSorts.delete(key);
    const displayName = displayNameOf(mails[0]?.from ?? "")?.slice(0, 200) ?? null;
    return await prisma.mailTidySender.upsert({
      where: { userId_address: { userId, address } },
      create: { userId, address, displayName, topic },
      update: {},
    });
  } catch (err) {
    endIfBrokenOff();
    // Unsorted: its mail stays. The provider's error can quote mail, so facts only.
    sortFailed(key, now);
    logLlmFailure("[AUTO-TIDY] sorting a sender failed", err);
    captureLlmFailure("[AUTO-TIDY] sorting a sender failed", err, {
      tags: { scope: "auto-tidy.sort" },
      extra: { userId },
    });
    return null;
  }
}

/** The stored row of each sender, sorting the ones seen for the first time. */
async function sendersFor(
  userId: string,
  matches: readonly Match[],
  now: Date,
): Promise<Map<string, MailTidySender>> {
  const addresses = [...new Set(matches.map((match) => match.address))];
  const rows = await prisma.mailTidySender.findMany({
    where: { userId, address: { in: addresses } },
  });
  const senders = new Map(rows.map((row) => [row.address, row]));
  // Only a clear match makes a sender worth a question.
  const unknown = [
    ...new Set(matches.filter((m) => m.outcome === "match").map((m) => m.address)),
  ].filter((address) => !senders.has(address));
  for (const address of unknown.slice(0, SORTS_PER_SWEEP)) {
    const mails = matches.filter((m) => m.address === address).map((m) => m.mail);
    const row = await sortNewSender(userId, address, mails, now);
    if (row) senders.set(address, row);
  }
  return senders;
}

/** Unanswered senders that still write stay past the 180-day sweep (log-retention.ts): one write a day. */
async function markStillWriting(
  userId: string,
  senders: ReadonlyMap<string, MailTidySender>,
  now: Date,
): Promise<void> {
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const due = [...senders.values()].filter((row) => row.choice === null && row.lastMailAt < dayAgo);
  if (due.length === 0) return;
  await prisma.mailTidySender.updateMany({
    where: { userId, address: { in: due.map((row) => row.address) } },
    data: { lastMailAt: now },
  });
}

/** Unanswered senders of a clear topic whose mail the user opens: from now on, ask. */
async function markOpened(
  userId: string,
  senders: ReadonlyMap<string, MailTidySender>,
  since: Date,
): Promise<Set<string>> {
  const open = [...senders.values()].filter(
    (row) => row.choice === null && isClearTopic(row.topic) && !row.readByUser,
  );
  if (open.length === 0) return new Set();
  const read = await prisma.emailMessage.findMany({
    where: {
      userId,
      isRead: true,
      autoReadAt: null,
      receivedAt: { gte: since },
      OR: open.map((row) => ({
        from: { contains: escapeLikePattern(row.address), mode: "insensitive" as const },
      })),
    },
    select: { from: true },
  });
  const counts = new Map<string, number>();
  for (const { from } of read) {
    const address = extractEmailAddress(from);
    counts.set(address, (counts.get(address) ?? 0) + 1);
  }
  const opened = open
    .map((row) => row.address)
    .filter((address) => (counts.get(address) ?? 0) >= READS_THAT_ASK);
  if (opened.length > 0) {
    await prisma.mailTidySender.updateMany({
      where: { userId, address: { in: opened } },
      data: { readByUser: true },
    });
  }
  return new Set(opened);
}

function goes(match: Match, sender: MailTidySender | undefined, opened: ReadonlySet<string>) {
  if (!sender || sender.choice === "KEEP") return false;
  if (sender.choice === "DELETE") {
    // The question says "from the next mail on".
    return sender.choiceAt !== null && match.mail.receivedAt > sender.choiceAt;
  }
  return (
    match.outcome === "match" &&
    isClearTopic(sender.topic) &&
    !sender.readByUser &&
    !opened.has(match.address)
  );
}

/** One user's sweep. Returns how many mails went to Trash. */
export async function tidyPromotions(userId: string, since: Date, now: Date): Promise<number> {
  const matches = await matchesOf(userId, await candidatesFor(userId, since, now), now);
  if (matches.length === 0) return 0;
  const senders = await sendersFor(userId, matches, now);
  await markStillWriting(userId, senders, now);
  const opened = await markOpened(userId, senders, since);
  const targets = matches
    .filter((match) => goes(match, senders.get(match.address), opened))
    .slice(0, await roomLeft(userId, now));
  let moved = 0;
  for (const { mail } of targets) {
    endIfStopping();
    if (await finishAlways(() => moveToTrash(userId, mail, "promotion"))) moved += 1;
  }
  return moved;
}

let sweeping = false;

/** One sweep over every user who turned it on. Never rejects; one user's failure skips only that user. */
export async function sweepPromotions(now = new Date()): Promise<void> {
  if (sweeping || mailAutoTidyReach().kind === "none") return;
  sweeping = true;
  try {
    for (const { userId, since } of await usersTidying("promotions")) {
      endIfStopping();
      try {
        const moved = await tidyPromotions(userId, since, now);
        if (moved > 0) console.log(`[AUTO-TIDY] promotions moved=${moved}`);
      } catch (err) {
        reportTidyFailure("sweep", err, { userId });
      }
    }
  } catch (err) {
    reportTidyFailure("sweep", err, {});
  } finally {
    sweeping = false;
  }
}
