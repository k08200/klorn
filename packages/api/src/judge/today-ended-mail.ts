import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { captureDbFailure } from "../report-db-failure.js";
import { earliestAskDue } from "./v3/due-source.js";

/**
 * Mail Today no longer lists because its moment has passed: a promotion whose
 * own end date is over, and a sign-in code nobody can use any more. Read from
 * the stored facts (AttentionFacts), so it costs no model call.
 *
 * Only Today asks. The mail keeps its lane and Mail's lists show it as before.
 */

/** Codes stop working within minutes; an hour leaves room for the slow ones. */
export const CODE_MAIL_TODAY_MS = 60 * 60_000;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Whether the facts say the mail's moment has passed. Pure. Anything missing or
 * unreadable keeps the mail. So do a risk the facts name (a code the user may
 * not have asked for) and, for a promotion, any transaction: an overdue bill
 * must stay.
 */
export function isEndedMail(facts: unknown, receivedAt: Date, now: Date): boolean {
  if (!isRecord(facts)) return false;
  if (Array.isArray(facts.risk) && facts.risk.length > 0) return false;
  if (isRecord(facts.transaction)) {
    return (
      facts.transaction.kind === "code" && now.getTime() - receivedAt.getTime() > CODE_MAIL_TODAY_MS
    );
  }
  if (facts.kind !== "promotion" || facts.addressedTo !== "bulk") return false;
  const due = earliestAskDue(facts);
  return due !== null && due.at.getTime() < now.getTime();
}

/**
 * The user's ended mail received since `since`. Fail-soft: a failed read is
 * reported and leaves nothing out, it never fails Today.
 */
export async function endedMailIds(userId: string, since: Date, now: Date): Promise<string[]> {
  try {
    const rows = await prisma.$queryRaw<Array<{ id: string; receivedAt: Date; facts: unknown }>>(
      Prisma.sql`
      SELECT e."id" AS id, e."receivedAt" AS "receivedAt", f."facts" AS facts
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
      .filter(({ facts, receivedAt }) => isEndedMail(facts, receivedAt, now))
      .map(({ id }) => id);
  } catch (err) {
    captureDbFailure("[TODAY] ended mail lookup failed", err, {
      tags: { scope: "today.ended-mail" },
      extra: { userId },
    });
    return [];
  }
}
