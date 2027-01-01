/**
 * What the search for quote requests (findUnreadForModel in
 * today-customer-replies.ts) found out about a mail without asking the model:
 * nothing to ask about, or a request by its words. Kept per mail in the database,
 * so that a server that starts again, or the other one, reads only the mails
 * nobody has looked at yet. A verdict holds while the mail was not written since
 * (`mailUpdatedAt`) and what else decides it is the same (`rules`).
 */

import { createHash } from "node:crypto";
import { prisma } from "../db.js";
import { logDbFailure } from "../report-db-failure.js";

/** Raise it when the code that decides changes: every mail is then looked at again. */
const RULES_VERSION = 1;
/** Should that be forgotten, every mail is looked at again once a week all the same. */
const LOOK_AGAIN_MS = 7 * 86_400_000;

/** Of everything beside the mail itself that decides: the user's labels, addresses, mailboxes, flags. */
export const quoteSearchRules = (parts: readonly unknown[]): string =>
  createHash("sha256")
    .update(JSON.stringify([RULES_VERSION, Math.floor(Date.now() / LOOK_AGAIN_MS), ...parts]))
    .digest("base64url")
    .slice(0, 22);

export interface UnsettledMail {
  id: string;
  from: string;
  receivedAt: Date;
  updatedAt: Date;
}

/**
 * The user's mails since `since` without a verdict that holds, newest first, and
 * those whose words make them a request. More than the page query's filter lets
 * through: the caller asks for them by id with it. null: not known, read them all.
 */
export async function unsettledMails(
  userId: string,
  since: Date,
  rules: string,
  answered: readonly string[],
  take: number,
): Promise<{ mails: UnsettledMail[]; requests: string[] } | null> {
  if (typeof prisma.$queryRaw !== "function") return null;
  try {
    const [mails, requests] = await Promise.all([
      prisma.$queryRaw<UnsettledMail[]>`
        SELECT e."id", e."from", e."receivedAt", e."updatedAt"
        FROM "EmailMessage" e
        LEFT JOIN "QuoteSearchVerdict" v
          ON v."emailId" = e."id" AND v."mailUpdatedAt" = e."updatedAt" AND v."rules" = ${rules}
        WHERE e."userId" = ${userId}
          AND e."receivedAt" >= (${since}::timestamptz AT TIME ZONE 'UTC')
          AND e."gmailCustomerReplyVerifiedAt" IS NULL
          AND COALESCE(e."listUnsubscribeMailto", '') = ''
          AND COALESCE(e."listUnsubscribeUrl", '') = ''
          AND v."emailId" IS NULL
          AND NOT (e."id" = ANY(${[...answered]}::text[]))
        ORDER BY e."receivedAt" DESC, e."id" DESC
        LIMIT ${take}`,
      prisma.$queryRaw<{ id: string }[]>`
        SELECT e."id"
        FROM "QuoteSearchVerdict" v
        JOIN "EmailMessage" e ON e."id" = v."emailId" AND e."updatedAt" = v."mailUpdatedAt"
        WHERE v."userId" = ${userId} AND e."userId" = ${userId}
          AND v."rules" = ${rules} AND v."request"
          AND e."receivedAt" >= (${since}::timestamptz AT TIME ZONE 'UTC')
        ORDER BY e."receivedAt" ASC`,
    ]);
    return { mails, requests: requests.map(({ id }) => id) };
  } catch (err) {
    logDbFailure("[quote-search] verdicts not read", err);
    return null;
  }
}

/** Keeps what was found out; whether it was stored. A failure costs one more look. */
export async function keepQuoteSearchVerdicts(
  userId: string,
  rules: string,
  verdicts: ReadonlyArray<{ id: string; updatedAt: Date; request: boolean }>,
): Promise<boolean> {
  if (!verdicts.length || typeof prisma.$executeRaw !== "function") return false;
  try {
    // Only where the mail is still there: one deleted meanwhile has no verdict.
    await prisma.$executeRaw`
      INSERT INTO "QuoteSearchVerdict" ("emailId", "userId", "mailUpdatedAt", "rules", "request")
      SELECT e."id", e."userId", d."at" AT TIME ZONE 'UTC', ${rules}, d."request"
      FROM unnest(
        ${verdicts.map(({ id }) => id)}::text[],
        ${verdicts.map(({ updatedAt }) => updatedAt.toISOString())}::timestamptz[],
        ${verdicts.map(({ request }) => request)}::boolean[]
      ) AS d("id", "at", "request")
      JOIN "EmailMessage" e ON e."id" = d."id" AND e."userId" = ${userId}
      ORDER BY e."id"
      ON CONFLICT ("emailId") DO UPDATE SET
        "mailUpdatedAt" = EXCLUDED."mailUpdatedAt",
        "rules" = EXCLUDED."rules",
        "request" = EXCLUDED."request"`;
    return true;
  } catch (err) {
    logDbFailure("[quote-search] verdicts not kept", err);
    return false;
  }
}
