import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { isVerificationSubject } from "../mail/verification-code.js";
import { todayEndedMailEnabled } from "../ops/feature-flags.js";
import { captureDbFailure } from "../report-db-failure.js";
import { usableDueString } from "./v3/due-source.js";

/**
 * Mail Today no longer lists because its moment has passed: a promotion whose
 * own end date is over, and a sign-in code nobody can use any more. Read from
 * the stored facts (AttentionFacts), so it costs no model call. The extractor
 * does not count "shop now" as an ask, so a plain sale mail has no date to end
 * on and stays.
 *
 * Only Today asks. The mail keeps its lane and Mail's lists show it as before.
 */

/** Codes stop working within minutes; an hour leaves room for the slow ones. */
export const CODE_MAIL_TODAY_MS = 60 * 60_000;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Every dated ask is past, and there is one: "early bird" may end before the sale. */
function allDuesPast(asks: unknown, now: Date): boolean {
  const dues = (Array.isArray(asks) ? asks : [])
    .map((ask) => (isRecord(ask) ? ask.due : null))
    .filter(usableDueString);
  return dues.length > 0 && dues.every((due) => Date.parse(due) < now.getTime());
}

/**
 * Whether the facts say the mail's moment has passed. Pure. Anything missing or
 * unreadable keeps the mail. So do a risk the facts name (a code the user may
 * not have asked for) and, for a promotion, any transaction: an overdue bill
 * must stay. A code mail must also say so in its subject: the facts call a
 * shop's purchased codes a code too.
 */
export function isEndedMail(facts: unknown, subject: string, receivedAt: Date, now: Date): boolean {
  if (!isRecord(facts)) return false;
  if (Array.isArray(facts.risk) && facts.risk.length > 0) return false;
  if (isRecord(facts.transaction)) {
    return (
      facts.transaction.kind === "code" &&
      now.getTime() - receivedAt.getTime() > CODE_MAIL_TODAY_MS &&
      isVerificationSubject(subject)
    );
  }
  if (facts.kind !== "promotion" || facts.addressedTo !== "bulk") return false;
  return allDuesPast(facts.asks, now);
}

/**
 * The user's ended mail received since `since`. Fail-soft: a failed read is
 * reported and leaves nothing out, it never fails Today. No query while
 * TODAY_ENDED_MAIL_ENABLED is off.
 */
export async function endedMailIds(userId: string, since: Date, now: Date): Promise<string[]> {
  if (!todayEndedMailEnabled()) return [];
  try {
    const rows = await prisma.$queryRaw<
      Array<{ id: string; subject: string; receivedAt: Date; facts: unknown }>
    >(
      Prisma.sql`
      SELECT e."id" AS id, e."subject" AS subject, e."receivedAt" AS "receivedAt", f."facts" AS facts
      FROM "EmailMessage" e
      JOIN "AttentionFacts" f
        ON f."userId" = e."userId" AND f."source" = 'EMAIL' AND f."sourceId" = e."id"
      WHERE e."userId" = ${userId}
        AND e."receivedAt" >= ${since}
        AND (
          f."facts"->'transaction'->>'kind' = 'code'
          OR (f."facts"->>'kind' = 'promotion' AND f."facts"->'asks' <> '[]'::jsonb)
        )`,
    );
    return rows
      .filter(({ facts, subject, receivedAt }) => isEndedMail(facts, subject, receivedAt, now))
      .map(({ id }) => id);
  } catch (err) {
    captureDbFailure("[TODAY] ended mail lookup failed", err, {
      tags: { scope: "today.ended-mail" },
      extra: { userId },
    });
    return [];
  }
}
