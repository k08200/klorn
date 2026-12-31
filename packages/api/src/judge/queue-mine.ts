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
import { type InboxScope, inboxSql, lanesSql } from "./email-lanes.js";
import { todayQueueCutoff } from "./today-push-window.js";
import { parseStoredFacts, type StoredFactsRow } from "./v3/facts-store.js";
import { HOME_MINE_TEXT_CAP, type HomeMineReason, homeMineReason } from "./v3/home-mine.js";

/** At most this many on Home, newest first: more would hide the urgent ones. */
export const QUEUE_MINE_LIMIT = 5;
/** QUEUE mail with a request in it read before the rule: plenty for five places. */
export const QUEUE_MINE_SCAN = 60;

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
    en: "You need to act on this, or you lose something.",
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

type Row = Omit<QueueMineMail, "reason"> &
  Omit<StoredFactsRow, "certainFields"> & {
    certainFields: string[] | null;
    head: string | null;
    dmarcPass: boolean | null;
  };

/**
 * The newest open QUEUE mail with a request in its stored facts, in one read.
 * The obvious noes are left out here so that their text is never sent: list and
 * copied mail, suspected scams, failed sender checks, mail Klorn answered, and
 * mail a later one in the same conversation speaks for.
 */
export function queueMineSql(userId: string, now: Date, scope: InboxScope): Prisma.Sql {
  const lane = lanesSql(["QUEUE"]);
  return Prisma.sql`
    SELECT e."id", e."subject", e."from", e."receivedAt", e."threadId", e."linkedInboxAccountId",
      e."dmarcPass", left(e."body", ${HOME_MINE_TEXT_CAP}::int) AS head,
      f."factsVersion", f."factsSource", f."facts", f."certainFields", f."signals", f."relationship"
    FROM "EmailMessage" e
    ${lane.join}
    JOIN "AttentionFacts" f
      ON f."userId" = e."userId" AND f."source" = 'EMAIL' AND f."sourceId" = e."id"
    WHERE e."userId" = ${userId}
      ${lane.predicate}
      ${inboxSql(scope)}
      AND e."receivedAt" >= ${todayQueueCutoff(now)}
      AND (a."status" = 'OPEN' OR (a."status" = 'SNOOZED' AND a."snoozedUntil" <= ${now}))
      AND NOT a."isManualOverride"
      AND e."dmarcPass" IS NOT FALSE
      AND e."repliedAt" IS NULL AND e."gmailCustomerReplyVerifiedAt" IS NULL
      AND f."factsSource" = 'llm'
      AND f."facts"->'asks' <> '[]'::jsonb
      AND f."facts"->>'addressedTo' NOT IN ('bulk', 'me_cc')
      AND NOT f."facts"->'risk' @> '["phishing_suspect"]'::jsonb
      AND NOT EXISTS (
        SELECT 1 FROM "EmailMessage" n
        WHERE n."userId" = e."userId" AND n."threadId" = e."threadId"
          AND n."linkedInboxAccountId" IS NOT DISTINCT FROM e."linkedInboxAccountId"
          AND n."receivedAt" > e."receivedAt"
      )
    ORDER BY e."receivedAt" DESC, e."id" DESC
    LIMIT ${QUEUE_MINE_SCAN}`;
}

/**
 * Every QUEUE mail that passes the rule, newest first; the caller cuts to
 * QUEUE_MINE_LIMIT. `answered` names those answered elsewhere, read beside the
 * cautions so that Home waits once. Throws on a failed read: a caution that
 * cannot be checked must not let a mail through.
 */
export async function queueMineMails(
  userId: string,
  now: Date,
  scope: InboxScope,
  answered: (mails: readonly QueueMineMail[]) => Promise<ReadonlySet<string>>,
): Promise<QueueMineMail[]> {
  if (scope.kind === "unknown") return [];
  const rows = await prisma.$queryRaw<Row[]>(queueMineSql(userId, now, scope));
  const mine = rows.flatMap((row): QueueMineMail[] => {
    const stored = parseStoredFacts({ ...row, certainFields: row.certainFields ?? [] });
    const reason =
      stored.facts &&
      homeMineReason({
        facts: stored.facts,
        signals: stored.signals,
        relationship: stored.relationship,
        senderAuthenticated: row.dmarcPass,
        subject: row.subject,
        text: row.head ?? "",
      });
    if (!reason) return [];
    const { id, subject, from, receivedAt, threadId, linkedInboxAccountId } = row;
    return [{ id, subject, from, receivedAt, threadId, linkedInboxAccountId, reason }];
  });
  if (mine.length === 0) return [];
  const senders = mine.map(({ id, from, receivedAt }) => ({
    id,
    sender: extractEmailAddress(from),
    receivedAt,
  }));
  const [cautioned, done] = await Promise.all([cautionedAmong(userId, senders), answered(mine)]);
  return mine.filter(({ id }) => !cautioned.has(id) && !done.has(id));
}
