/**
 * Auto-tidy, shadow only (docs/superpowers/plans/2026-12-24-mail-auto-tidy.md,
 * T1). For each user it reaches, the sweep finds promotions that arrived 1 to 24
 * hours ago, runs the pure rule (auto-tidy-rule.ts) and records what it would
 * have done in MailTidyShadow. It moves nothing, calls no provider and no model.
 *
 * Older mail is never looked at: a backlog is only ever cleaned up through a
 * plan the user confirms. At most DAILY_MOVE_CAP would-be moves are recorded per
 * user and UTC day, the cap the real moves will have.
 *
 * With MAIL_AUTO_TIDY_ENABLED off this makes no query at all.
 */

import type { Prisma } from "@prisma/client";
import { listActiveReplyGrants } from "../agentcore/autonomy-grants.js";
import { mailAutoTidyReach } from "../config.js";
import { prisma } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import type { Tier } from "../judge/tiers.js";
import { parseStoredFacts } from "../judge/v3/facts-store.js";
import { SENT_EVIDENCE_WHERE } from "../judge/v3/relationship-loader.js";
import { type LearnedRule, matchLearnedRules } from "../learning/learned-rules.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import {
  decidePromotionTidy,
  type TidyContext,
  type TidyDecision,
  type TidyOutcome,
} from "./auto-tidy-rule.js";
import { extractEmailAddress } from "./email-address.js";
import { pinnedTierFromRules } from "./pin-match.js";

export const TIDY_DELAY_MS = 60 * 60 * 1000;
export const TIDY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const DAILY_MOVE_CAP = 200;
export const TIDY_SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const CONTEXT_CHUNK = 200;
const USERS_PER_SWEEP = 200;
const OVERRIDES_READ = 1000;
const RULE = "promotion";

const CANDIDATE_SELECT = {
  id: true,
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

async function reachedUserIds(): Promise<string[]> {
  const reach = mailAutoTidyReach();
  if (reach.kind === "none") return [];
  if (reach.kind === "only") return reach.userIds;
  const rows = await prisma.automationConfig.findMany({
    where: { autoTidyPromotions: true },
    select: { userId: true },
    orderBy: { userId: "asc" },
    take: USERS_PER_SWEEP,
  });
  return rows.map((row) => row.userId);
}

/** SILENT mail with bulk evidence in the window that has no shadow row yet. */
async function candidatesFor(userId: string, now: Date): Promise<Candidate[]> {
  const settledBefore = new Date(now.getTime() - TIDY_DELAY_MS);
  const rows = await prisma.emailMessage.findMany({
    where: {
      userId,
      receivedAt: { gte: new Date(now.getTime() - TIDY_WINDOW_MS), lte: settledBefore },
      // A mail synced late has not been in Klorn for the hour yet.
      createdAt: { lte: settledBefore },
      isStarred: false,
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
  const ids = rows.map((row) => row.id);
  const [silent, recorded] = await Promise.all([
    prisma.attentionItem.findMany({
      where: { userId, source: "EMAIL", sourceId: { in: ids }, tier: "SILENT" },
      select: { sourceId: true },
    }),
    prisma.mailTidyShadow.findMany({
      where: { userId, rule: RULE, emailId: { in: ids } },
      select: { emailId: true },
    }),
  ]);
  const isSilent = new Set(silent.map((row) => row.sourceId));
  const isRecorded = new Set(recorded.map((row) => row.emailId));
  return rows.filter((row) => isSilent.has(row.id) && !isRecorded.has(row.id));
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

/** Everything the rule needs for these mails, read in one round. */
async function contextReader(
  userId: string,
  mails: readonly Candidate[],
  now: Date,
): Promise<(mail: Candidate) => TidyContext> {
  const ids = mails.map((mail) => mail.id);
  const addresses = [...new Set(mails.map((mail) => extractEmailAddress(mail.from)))].filter(
    Boolean,
  );
  const threadIds = [...new Set(mails.flatMap((mail) => (mail.threadId ? [mail.threadId] : [])))];
  const [pins, learned, raised, sentTo, sentInThreads, grants, files, facts] = await Promise.all([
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
  const rules = learned as (LearnedRule & { tier: Tier })[];

  return (mail) => {
    const address = extractEmailAddress(mail.from);
    const pinned = pinnedTierFromRules(pins, address);
    const rule = matchLearnedRules({ from: mail.from, subject: mail.subject }, rules);
    return {
      tier: "SILENT",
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

function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export interface ShadowCounts extends Record<TidyOutcome, number> {
  /** Would-be moves left for a later day by the cap. */
  overCap: number;
}

export async function shadowUser(userId: string, now: Date): Promise<ShadowCounts> {
  const counts: ShadowCounts = { would_move: 0, no_facts: 0, not_bulk: 0, overCap: 0 };
  const candidates = await candidatesFor(userId, now);
  if (candidates.length === 0) return counts;
  let room =
    DAILY_MOVE_CAP -
    (await prisma.mailTidyShadow.count({
      where: { userId, outcome: "would_move", createdAt: { gte: startOfUtcDay(now) } },
    }));
  const rows: Prisma.MailTidyShadowCreateManyInput[] = [];
  for (let start = 0; start < candidates.length; start += CONTEXT_CHUNK) {
    const chunk = candidates.slice(start, start + CONTEXT_CHUNK);
    const contextOf = await contextReader(userId, chunk, now);
    for (const mail of chunk) {
      const decision = decide(mail, contextOf(mail));
      if (decision.outcome === "keep") continue;
      if (decision.outcome === "would_move") {
        if (room <= 0) {
          counts.overCap += 1;
          continue;
        }
        room -= 1;
      }
      counts[decision.outcome] += 1;
      rows.push({ userId, emailId: mail.id, rule: RULE, createdAt: now, ...decision });
    }
  }
  if (rows.length > 0) {
    await prisma.mailTidyShadow.createMany({ data: rows, skipDuplicates: true });
  }
  return counts;
}

let sweeping = false;

/** One sweep over every reached user. Never rejects; one user's failure skips only that user. */
export async function sweepAutoTidyShadow(now = new Date()): Promise<void> {
  if (sweeping || mailAutoTidyReach().kind === "none") return;
  sweeping = true;
  try {
    for (const userId of await reachedUserIds()) {
      try {
        const counts = await shadowUser(userId, now);
        if (Object.values(counts).some((count) => count > 0)) {
          console.log(
            `[AUTO-TIDY] shadow would_move=${counts.would_move} no_facts=${counts.no_facts} not_bulk=${counts.not_bulk} over_cap=${counts.overCap}`,
          );
        }
      } catch (err) {
        reportFailure(err, { userId });
      }
    }
  } catch (err) {
    reportFailure(err, {});
  } finally {
    sweeping = false;
  }
}

function reportFailure(err: unknown, ids: { userId?: string }): void {
  logDbFailure("[AUTO-TIDY] shadow sweep failed", err, { ids });
  captureDbFailure("[AUTO-TIDY] shadow sweep failed", err, {
    tags: { scope: "auto-tidy.shadow" },
    extra: ids,
  });
}
