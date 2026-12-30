/**
 * The QUEUE mail that comes to Home because it waits for the user's own answer
 * or decision (HOME_QUEUE_MINE_ENABLED, on top of PEOPLE_HOME). The rule is
 * v3/home-mine.ts; this reads what it needs, from facts already stored, so it
 * costs no model call. The mail keeps its lane.
 *
 * Unlike a PUSH mail, one of these stays after it is read: it leaves when it is
 * answered, Done, Later, put in a lane by the user, or older than Today's QUEUE
 * window.
 */

import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { cautionedAmong } from "../mail/mail-caution.js";
import { toShippedLanguage } from "../shipped-languages.js";
import { type InboxScope, newestEmailIdsInLane } from "./email-lanes.js";
import { todayQueueCutoff } from "./today-push-window.js";
import { parseStoredFacts } from "./v3/facts-store.js";
import { HOME_MINE_TEXT_CAP, type HomeMineReason, homeMineReason } from "./v3/home-mine.js";

/** At most this many on Home, newest first: more would hide the urgent ones. */
export const QUEUE_MINE_LIMIT = 5;
/** QUEUE mail read before the rule. */
const QUEUE_MINE_SCAN = 200;

const WHY: Record<HomeMineReason, Record<"en" | "ko" | "zh", string>> = {
  answer: {
    en: "Waiting for your answer.",
    ko: "내 답을 기다리는 메일이에요.",
    zh: "对方在等你的回复。",
  },
  decide: {
    en: "Waiting for your decision.",
    ko: "내가 정해 줘야 하는 메일이에요.",
    zh: "需要你来决定。",
  },
  act: {
    en: "Something only you can do, with a loss if it is left.",
    ko: "내가 직접 해야 하고, 놓치면 손해가 있어요.",
    zh: "需要你亲自处理，错过会有损失。",
  },
};

export function queueMineWhy(reason: HomeMineReason, language?: string | null): string {
  return WHY[reason][toShippedLanguage(language)];
}

export interface QueueMineMail {
  id: string;
  subject: string;
  from: string;
  receivedAt: Date;
  threadId: string | null;
  linkedInboxAccountId: string | null;
  reason: HomeMineReason;
}

/**
 * Every QUEUE mail of the window that passes the rule, newest first; the caller
 * drops the answered ones and cuts to QUEUE_MINE_LIMIT. Throws on a failed read:
 * a caution that cannot be checked must not let a mail through.
 */
export async function queueMineMails(
  userId: string,
  now: Date,
  scope: InboxScope,
): Promise<QueueMineMail[]> {
  const ids = await newestEmailIdsInLane({
    userId,
    lane: "QUEUE",
    scope,
    hideHandled: true,
    hideAgedOut: true,
    receivedSince: todayQueueCutoff(now),
    skip: 0,
    take: QUEUE_MINE_SCAN,
  });
  if (ids.length === 0) return [];
  const [storedFacts, items] = await Promise.all([
    prisma.attentionFacts.findMany({
      where: { userId, source: "EMAIL", sourceId: { in: ids } },
      select: {
        sourceId: true,
        factsVersion: true,
        factsSource: true,
        facts: true,
        certainFields: true,
        signals: true,
        relationship: true,
      },
    }),
    // Closed already, or put in QUEUE by the user: that is their answer.
    prisma.attentionItem.findMany({
      where: {
        userId,
        source: "EMAIL",
        sourceId: { in: ids },
        OR: [{ status: "RESOLVED" }, { isManualOverride: true }],
      },
      select: { sourceId: true },
    }),
  ]);
  const settled = new Set(items.map(({ sourceId }) => sourceId));
  const known = new Map(
    storedFacts.flatMap((row) => {
      const stored = parseStoredFacts(row);
      return stored.facts?.asks.length && !settled.has(row.sourceId)
        ? [[row.sourceId, { ...stored, facts: stored.facts }] as const]
        : [];
    }),
  );
  if (known.size === 0) return [];

  // The start of each body only: whole bodies of many mails are megabytes.
  const rows = await prisma.$queryRaw<
    Array<
      Omit<QueueMineMail, "reason"> & {
        head: string | null;
        dmarcPass: boolean | null;
        superseded: boolean;
      }
    >
  >(Prisma.sql`
    SELECT e."id", e."subject", e."from", e."receivedAt", e."threadId", e."linkedInboxAccountId",
      e."dmarcPass", left(e."body", ${HOME_MINE_TEXT_CAP}::int) AS head,
      EXISTS (
        SELECT 1 FROM "EmailMessage" n
        WHERE n."userId" = e."userId" AND n."threadId" = e."threadId"
          AND n."linkedInboxAccountId" IS NOT DISTINCT FROM e."linkedInboxAccountId"
          AND n."receivedAt" > e."receivedAt"
      ) AS superseded
    FROM "EmailMessage" e
    WHERE e."userId" = ${userId} AND e."id" IN (${Prisma.join([...known.keys()])})
    ORDER BY e."receivedAt" DESC, e."id" DESC`);
  const mine = rows.flatMap(({ head, dmarcPass, superseded, ...mail }) => {
    const stored = known.get(mail.id);
    // A later mail in the same conversation speaks for it.
    if (!stored || superseded) return [];
    const reason = homeMineReason({
      facts: stored.facts,
      signals: stored.signals,
      relationship: stored.relationship,
      senderAuthenticated: dmarcPass,
      subject: mail.subject,
      text: head ?? "",
    });
    return reason ? [{ ...mail, reason }] : [];
  });
  const cautioned = await cautionedAmong(
    userId,
    mine.map(({ id, from, receivedAt }) => ({ id, sender: extractEmailAddress(from), receivedAt })),
  );
  return mine.filter(({ id }) => !cautioned.has(id));
}
