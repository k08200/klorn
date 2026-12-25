import { prisma } from "../db.js";
import { likeContainsPattern } from "../db-like.js";
import { WIDE_BODY_SEARCH_TERMS, WIDE_SHORT_SEARCH_TERMS } from "./quote-request-shortlist.js";

const BODY = WIDE_BODY_SEARCH_TERMS.map((term) => likeContainsPattern(term.toLowerCase()));
const SHORT = WIDE_SHORT_SEARCH_TERMS.map((term) => likeContainsPattern(term.toLowerCase()));

/**
 * Ids of the user's mail whose body, subject or preview the wider shortlist
 * names (wideQuoteMatch), bulk mail left out. Raw SQL because one OR per term
 * decompresses a long body again for each of some 150 terms; LIKE ANY does it
 * once. On a made-up mailbox of 40,000 mails that is 87 MB of pages read
 * instead of 4.7 GB, and a third of the time.
 */
export async function wideShortlistIds(
  userId: string,
  receivedSince: Date,
  updatedSince: Date | undefined,
  take: number,
): Promise<Array<{ id: string }>> {
  return prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "EmailMessage"
    WHERE "userId" = ${userId}
      AND "receivedAt" >= ${receivedSince}
      AND "updatedAt" >= ${updatedSince ?? new Date(0)}
      AND ("listUnsubscribeMailto" IS NULL OR "listUnsubscribeMailto" = '')
      AND ("listUnsubscribeUrl" IS NULL OR "listUnsubscribeUrl" = '')
      AND (
        lower("subject") LIKE ANY(${SHORT})
        OR lower("snippet") LIKE ANY(${SHORT})
        OR lower("body") LIKE ANY(${BODY})
      )
    LIMIT ${take}`;
}
