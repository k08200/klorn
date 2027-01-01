/**
 * Mail from before the states (FOUR_STATES_ENABLED): each conversation without a matter gets
 * one from what is stored about its last mail (stored.ts). No model is asked; what was never
 * read stays "not read yet". Runs in the background when the user looks, a batch at a time.
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { fourStatesOpenTo } from "../config.js";
import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import { mayStartBackgroundWork } from "../handover/role.js";
import { track } from "../handover/running-work.js";
import { parseStoredFacts } from "../judge/v3/facts-store.js";
import { fraudAmong } from "../mail/suspected-fraud.js";
import { accountAllowsWork } from "../privacy/account-write-check.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { lockMatters, noteOwnReply, threadKeyOf } from "./matters.js";
import { referenceNumbers } from "./refs.js";
import { THREAD_KEY } from "./state-sql.js";
import { ANSWERED_DAYS, storedState } from "./stored.js";

const BATCH = 100;
/** The newest conversations; what is older than these is in All mail. */
const MAX_BATCHES = 50;
const AGAIN_MS = 60 * 60_000;
/** A mail this new is on its way through intake.ts. */
const SETTLED_MS = 5 * 60_000;

const lastRun = new Map<string, number>();

/** Starts it unless it ran within the hour. Never rejects, never waited for. */
export function startBackfill(userId: string, now = new Date()): void {
  if (!fourStatesOpenTo(userId) || !mayStartBackgroundWork()) return;
  if (now.getTime() - (lastRun.get(userId) ?? 0) < AGAIN_MS) return;
  lastRun.set(userId, now.getTime());
  void track(
    "mail-state-backfill",
    backfillStates(userId, now).catch((err) => {
      lastRun.delete(userId);
      logDbFailure("[MAIL-STATE] backfill failed", err, { ids: { userId } });
      captureDbFailure("[MAIL-STATE] backfill failed", err, {
        tags: { scope: "mail-state.backfill" },
        extra: { userId },
      });
    }),
  );
}

export async function backfillStates(userId: string, now = new Date()): Promise<number> {
  let written = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    if (!(await accountAllowsWork(userId, now))) break;
    const ids = await lastMailsWithoutMatter(userId, now);
    if (ids.length === 0) break;
    const made = await writeBatch(userId, ids, now);
    written += made;
    if (made === 0) break;
  }
  return written + (await firstMails(userId, now));
}

/** Mail the user wrote first, from before the states: nothing says that it asked something. */
async function firstMails(userId: string, now: Date): Promise<number> {
  const rows = await prisma.$queryRaw<
    Array<{ gmailId: string; threadId: string; to: string; inbox: string; sentAt: Date }>
  >(Prisma.sql`
    SELECT DISTINCT ON (s."inbox", s."threadId")
           s."gmailId", s."threadId", s."to", s."inbox", s."sentAt"
    FROM "SentMessage" s
    WHERE s."userId" = ${userId} AND s."threadId" IS NOT NULL
      AND s."sentAt" > ${new Date(now.getTime() - ANSWERED_DAYS * 86_400_000)}
      AND COALESCE(s."origin", 'user') IN ('user', 'approved')
      AND NOT EXISTS (
        SELECT 1 FROM "MailMatterThread" mt
        WHERE mt."userId" = s."userId" AND mt."threadKey" =
          (CASE s."inbox" WHEN 'primary' THEN '' ELSE s."inbox" END) || ':' || s."threadId")
      AND NOT EXISTS (
        SELECT 1 FROM "EmailMessage" e
        WHERE e."userId" = s."userId" AND e."threadId" = s."threadId")
    ORDER BY s."inbox", s."threadId", s."sentAt" DESC
    LIMIT ${BATCH}`);
  for (const row of rows) await noteOwnReply(userId, row);
  return rows.length;
}

/** The last mail of each conversation that has no matter, the newest first. */
async function lastMailsWithoutMatter(userId: string, now: Date): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT id FROM (
      SELECT DISTINCT ON (${THREAD_KEY}) e."id" AS id, e."receivedAt" AS at
      FROM "EmailMessage" e
      WHERE e."userId" = ${userId}
        AND NOT EXISTS (
          SELECT 1 FROM "MailMatterThread" mt
          WHERE mt."userId" = e."userId" AND mt."threadKey" = ${THREAD_KEY})
      ORDER BY ${THREAD_KEY}, e."receivedAt" DESC, e."id" DESC
    ) last
    WHERE at < ${new Date(now.getTime() - SETTLED_MS)}
    ORDER BY at DESC LIMIT ${BATCH}`);
  return rows.map(({ id }) => id);
}

async function writeBatch(userId: string, ids: string[], now: Date): Promise<number> {
  const where = { userId, source: "EMAIL" as const, sourceId: { in: ids } };
  const [mails, items, facts, fraud] = await Promise.all([
    prisma.emailMessage.findMany({
      where: { userId, id: { in: ids } },
      select: {
        id: true,
        threadId: true,
        linkedInboxAccountId: true,
        fromAddress: true,
        subject: true,
        snippet: true,
        body: true,
        receivedAt: true,
        dmarcPass: true,
        repliedAt: true,
      },
    }),
    prisma.attentionItem.findMany({
      where,
      select: { sourceId: true, tier: true, status: true, snoozedUntil: true },
    }),
    prisma.attentionFacts.findMany({ where }),
    fraudAmong(userId, ids),
  ]);
  const threadIds = mails.flatMap(({ threadId }) => (threadId ? [threadId] : []));
  const sent = await prisma.sentMessage.groupBy({
    by: ["threadId", "inbox"],
    where: {
      userId,
      threadId: { in: threadIds },
      OR: [{ origin: null }, { origin: { in: ["user", "approved"] } }],
    },
    _max: { sentAt: true },
  });
  const sentAt = new Map(sent.map((row) => [`${row.inbox}:${row.threadId}`, row._max.sentAt]));
  const itemOf = new Map(items.map((item) => [item.sourceId, item]));
  const factsOf = new Map(facts.map((row) => [row.sourceId, parseStoredFacts(row)]));

  const made = mails.map((mail) => {
    const item = itemOf.get(mail.id);
    const read = factsOf.get(mail.id);
    const text = mail.body?.trim() || mail.snippet || "";
    const answers = [
      mail.repliedAt,
      sentAt.get(`${mail.linkedInboxAccountId ?? "primary"}:${mail.threadId}`) ?? null,
    ].flatMap((at) => (at ? [at.getTime()] : []));
    const { quote = null, ...stored } = storedState(
      {
        subject: mail.subject,
        text,
        receivedAt: mail.receivedAt,
        dmarcPass: mail.dmarcPass,
        suspicious: fraud.has(mail.id),
        tier: item?.tier ?? null,
        status: item?.status ?? null,
        snoozedUntil: item?.snoozedUntil ?? null,
        repliedAt: answers.length > 0 ? new Date(Math.max(...answers)) : null,
        facts: read?.facts ?? null,
        signals: read?.signals ?? null,
        relationship: read?.relationship ?? null,
      },
      now,
    );
    return {
      threadKey: threadKeyOf(mail),
      matter: {
        ...stored,
        id: randomUUID(),
        userId,
        linkedInboxAccountId: mail.linkedInboxAccountId,
        source: "rule",
        quote: quote?.slice(0, 300) ?? null,
        refs: referenceNumbers(mail.subject, text),
        address: mail.fromAddress,
        lastEmailId: mail.id,
        lastMailAt: mail.receivedAt,
      },
    };
  });
  return prisma.$transaction(async (tx) => {
    await lockMatters(tx, userId);
    // A new mail may have made one of these matters meanwhile.
    const known = new Set(
      (
        await tx.mailMatterThread.findMany({
          where: { userId, threadKey: { in: made.map(({ threadKey }) => threadKey) } },
          select: { threadKey: true },
        })
      ).map(({ threadKey }) => threadKey),
    );
    const rest = made.filter(({ threadKey }) => !known.has(threadKey));
    await tx.mailMatter.createMany({ data: rest.map(({ matter }) => matter) });
    await tx.mailMatterThread.createMany({
      data: rest.map(({ threadKey, matter }) => ({ userId, threadKey, matterId: matter.id })),
    });
    return rest.length;
  }, INTERACTIVE_TX_OPTIONS);
}

/** Tests only. */
export function resetBackfill(): void {
  lastRun.clear();
}
