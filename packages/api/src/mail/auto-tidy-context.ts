/**
 * What protects a mail from auto-tidy, read from the user's own data: the lane, a
 * raised sender, mail the user sent, a grant, a file, the facts. Both rules
 * (promotions and codes) read the same.
 */

import { listActiveReplyGrants } from "../agentcore/autonomy-grants.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import type { Tier } from "../judge/tiers.js";
import { parseStoredFacts } from "../judge/v3/facts-store.js";
import { SENT_EVIDENCE_WHERE } from "../judge/v3/relationship-loader.js";
import { type LearnedRule, matchLearnedRules } from "../learning/learned-rules.js";
import type { TidyContext } from "./auto-tidy-rule.js";
import { extractEmailAddress } from "./email-address.js";
import { pinnedTierFromRules } from "./pin-match.js";

const OVERRIDES_READ = 1000;

export interface ContextMail {
  id: string;
  from: string;
  subject: string;
  threadId: string | null;
}

/** Addresses whose mail the user moved to a higher lane by hand. */
async function raisedAddresses(userId: string): Promise<Set<string>> {
  const overrides = await prisma.attentionItem.findMany({
    where: { userId, source: "EMAIL", isManualOverride: true, tier: { not: "SILENT" } },
    select: { sourceId: true },
    orderBy: { updatedAt: "desc" },
    take: OVERRIDES_READ,
  });
  if (overrides.length === 0) return new Set();
  const mails = await prisma.emailMessage.findMany({
    where: { userId, id: { in: overrides.map((row) => row.sourceId) } },
    select: { from: true },
  });
  return new Set(mails.map((mail) => extractEmailAddress(mail.from)));
}

/** Everything the rules need for these mails, read in one round. */
export async function contextReader(
  userId: string,
  mails: readonly ContextMail[],
  now: Date,
): Promise<(mail: ContextMail) => TidyContext> {
  const ids = mails.map((mail) => mail.id);
  const addresses = [...new Set(mails.map((mail) => extractEmailAddress(mail.from)))].filter(
    Boolean,
  );
  const threadIds = [...new Set(mails.flatMap((mail) => (mail.threadId ? [mail.threadId] : [])))];
  const [pins, learned, raised, sentTo, sentInThreads, grants, judged, files, facts] =
    await Promise.all([
      prisma.emailRule.findMany({
        where: { userId, isActive: true, actionType: "PIN_TIER" },
        select: { conditions: true, actionValue: true },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.learnedRule.findMany({
        where: { userId, status: "APPLIED" },
        select: { pattern: true, value: true, tier: true },
      }),
      raisedAddresses(userId),
      addresses.length === 0
        ? []
        : prisma.sentMessage.findMany({
            where: {
              userId,
              AND: [
                SENT_EVIDENCE_WHERE,
                {
                  OR: addresses.map((address) => ({
                    to: { contains: escapeLikePattern(address), mode: "insensitive" as const },
                  })),
                },
              ],
            },
            select: { to: true },
          }),
      threadIds.length === 0
        ? []
        : prisma.sentMessage.findMany({
            where: { userId, threadId: { in: threadIds }, ...SENT_EVIDENCE_WHERE },
            select: { threadId: true },
          }),
      listActiveReplyGrants(userId, now),
      prisma.attentionItem.findMany({
        where: { userId, source: "EMAIL", sourceId: { in: ids } },
        select: { sourceId: true, tier: true },
      }),
      prisma.emailAttachment.findMany({
        where: { userId, emailId: { in: ids }, NOT: { mimeType: { startsWith: "image/" } } },
        select: { emailId: true },
      }),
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
    ]);
  // A match inside a longer address counts too: that only keeps more mail.
  const recipients = sentTo.map((row) => row.to.toLowerCase());
  const repliedThreads = new Set(sentInThreads.map((row) => row.threadId));
  const granted = new Set(grants.map((grant) => grant.address));
  const withFile = new Set(files.map((row) => row.emailId));
  const factsOf = new Map(facts.map((row) => [row.sourceId, parseStoredFacts(row).facts]));
  const tierOf = new Map(judged.map((row) => [row.sourceId, row.tier]));
  const rules = learned as (LearnedRule & { tier: Tier })[];

  return (mail) => {
    const address = extractEmailAddress(mail.from);
    const pinned = pinnedTierFromRules(pins, address);
    const rule = matchLearnedRules({ from: mail.from, subject: mail.subject }, rules);
    return {
      tier: tierOf.get(mail.id) ?? null,
      raisedSender:
        raised.has(address) ||
        (pinned !== null && pinned !== "SILENT") ||
        (rule !== null && rule.tier !== "SILENT"),
      wroteToSender: address !== "" && recipients.some((to) => to.includes(address)),
      repliedInThread: mail.threadId !== null && repliedThreads.has(mail.threadId),
      hasAutonomyGrant: granted.has(address),
      hasFileAttachment: withFile.has(mail.id),
      facts: factsOf.get(mail.id) ?? null,
    };
  };
}
