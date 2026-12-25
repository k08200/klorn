/**
 * Does the user already know this exact sender address? Read for one rule: the
 * phishing floor (poc-judge.ts) does not lower a mail that passed DMARC from a
 * sender the user knows.
 *
 * Narrow on purpose. The address must match exactly, never its domain alone:
 *  - the user has written to it (Klorn's unattended replies do not count); or
 *  - it sent mail at least KNOWN_SENDER_MIN_DAYS ago, so a harmless first mail
 *    sent just before the scam does not buy trust.
 * One mail from it in the spam folder means not known, whatever else is true.
 * A failed lookup is "not known": the floor then works as if this did not exist.
 */

import { db } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { isSenderAddressIndexEnabled } from "./judge-context.js";
import { senderMailbox, writtenTo } from "./v3/relationship.js";
import { prismaRelationshipDeps } from "./v3/relationship-loader.js";

/** The earlier mail must be at least this old. */
export const KNOWN_SENDER_MIN_DAYS = 7;
const DAY_MS = 86_400_000;
/** Rows read per question; the legacy substring match is checked exactly after. */
const ROW_LIMIT = 50;

export async function isKnownSender(
  userId: string,
  senderAddress: string,
  excludeEmailId?: string,
  now: Date = new Date(),
): Promise<boolean> {
  const sender = senderMailbox(senderAddress);
  if (!sender) return false;
  try {
    // The gate the sender history uses: equality on the indexed column once it
    // is backfilled, the substring scan until then.
    const from = isSenderAddressIndexEnabled()
      ? { fromAddress: sender }
      : { from: { contains: escapeLikePattern(sender), mode: "insensitive" as const } };
    const anyFrom = async (extra: object): Promise<boolean> => {
      const rows = (await db.emailMessage.findMany({
        where: {
          userId,
          ...from,
          ...(excludeEmailId ? { id: { not: excludeEmailId } } : {}),
          ...extra,
        },
        select: { from: true, fromAddress: true },
        orderBy: { receivedAt: "desc" },
        take: ROW_LIMIT,
      })) as { from: string; fromAddress: string | null }[];
      return rows.some((r) => senderMailbox(r.fromAddress || r.from) === sender);
    };

    if (await anyFrom({ labels: { has: "SPAM" } })) return false;
    const before = new Date(now.getTime() - KNOWN_SENDER_MIN_DAYS * DAY_MS);
    if (await anyFrom({ receivedAt: { lt: before } })) return true;
    const sent = await prismaRelationshipDeps.sentRowsMentioning(userId, sender);
    return sent.some((row) => writtenTo(row, sender));
  } catch (err) {
    logDbFailure("[judge-context] known-sender lookup failed", err);
    captureDbFailure("[judge-context] known-sender lookup failed", err, {
      tags: { scope: "judge-context-known-sender" },
      extra: { userId },
    });
    return false;
  }
}
