/**
 * Correction-loop context for the judge.
 *
 * Closes the loop that PR-#496-era code left open: manual tier overrides
 * were stamped into AttentionItem.tierReason ("Manual override — …") for
 * the POC accuracy gate, but never fed back into classification. This
 * module mines them — no new tables, no migration — into:
 *
 *  - corrections: up to 5 few-shot examples for the judge prompt,
 *    same-sender first, then same-domain, then most recent.
 *  - senderPrior: a per-sender pattern strong enough to skip the LLM
 *    (≥2 identical manual overrides, or ≥3 identical recent
 *    classifications for QUEUE/SILENT). Tier allowlist + urgency guard
 *    live in poc-judge.ts:canShortCircuit.
 *
 * Everything here is best-effort: any DB error returns EMPTY_JUDGE_CONTEXT
 * so classification never blocks on the correction loop.
 */

import {
  CONTACT_ENGAGEMENT_IN_JUDGE,
  LEARNED_RULES_IN_JUDGE,
  SENDER_TRAITS_IN_JUDGE,
} from "../config.js";
import { db } from "../db.js";
import { escapeLikePattern } from "../db-like.js";
import { embedTexts, isEmbeddingEnabled, rankBySimilarity } from "../embedding.js";
import {
  getCachedInteractionGraph,
  getCachedInteractionNode,
  nodeMatchesEmail,
  propagatedImportanceForDomain,
} from "../learning/interaction-graph.js";
import { getAppliedRulesForMatch } from "../learning/learned-rule-store.js";
import type { LearnedRule } from "../learning/learned-rules.js";
import {
  type CorrectionExample,
  READ_BEHAVIOR,
  SENDER_PRIOR_POLICY,
  type SenderFacts,
  type SenderPrior,
} from "../learning/sender-policy.js";
import { getActiveSenderTraits, type SenderTraitFact } from "../learning/sender-trait-store.js";
import { getTrustScore } from "../learning/trust-score.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { pinnedTierFromRules } from "../mail/pin-match.js";
import { fetchTriagePriorities } from "../mail/triage-priorities.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { getUserTimeZone } from "../user-timezone.js";
import { NOT_AGENT_SET } from "./agent-tier.js";
import { isJudgeAlertPushOpenTo } from "./alert-push.js";
import { isAutomatedSender } from "./keyword-policy.js";
import {
  EMPTY_JUDGE_CONTEXT,
  isJudgePhishingFloorEnabled,
  isJudgeTimeAnchorEnabled,
  type JudgeContext,
} from "./poc-judge.js";
import { isTier, type Tier } from "./tiers.js";

// Sender-prior thresholds live in sender-policy.ts (the single source). Aliased
// locally for readability where they're used.
const {
  correctionPoolSize: CORRECTION_POOL_SIZE,
  maxFewShot: MAX_FEW_SHOT,
  overrideMin: OVERRIDE_PRIOR_MIN,
  overrideMaxAgeDays: OVERRIDE_PRIOR_MAX_AGE_DAYS,
  historySample: SENDER_HISTORY_SAMPLE,
} = SENDER_PRIOR_POLICY;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Without the sender index, the newest rows of the window the read-behavior fact re-checks. */
const READ_BEHAVIOR_CANDIDATE_LIMIT = 500;

export interface JudgeContextInput {
  from: string;
  /**
   * Subject of the email being judged. Only used to semantically rank the
   * correction few-shots (embedding.ts) when EMBEDDING_MODEL is set; absent or
   * flag-off falls back to lexical (same-sender/domain/recency) ranking.
   */
  subject?: string;
  /** EmailMessage.id of the email being judged — excluded from its own prior. */
  excludeEmailId?: string;
  /**
   * COUNTERFACTUAL EVAL ONLY (correction-eval.ts): also hide this email's
   * own manual correction from the few-shot pool, so the eval measures
   * "would the judge have gotten it right without the user's fix". The
   * runtime path must NOT set this — re-judging a corrected email is
   * supposed to see its correction; that is the correction loop working.
   */
  excludeOwnCorrection?: boolean;
}

interface OverrideRow {
  sourceId: string;
  tier: string | null;
}

interface EmailRow {
  id: string;
  from: string;
  subject: string;
}

interface SenderItemRow {
  sourceId: string;
  tier: string | null;
  tierReason: string | null;
  isManualOverride: boolean;
  updatedAt: Date;
}

function domainOf(address: string): string | null {
  const at = address.lastIndexOf("@");
  return at > 0 ? address.slice(at + 1) : null;
}

/**
 * Rank override examples for the prompt: same sender beats same domain
 * beats everything else; ties keep the (already newest-first) query order.
 */
function rankCorrections(
  rows: OverrideRow[],
  emailsById: Map<string, EmailRow>,
  senderAddress: string,
): CorrectionExample[] {
  const senderDomain = domainOf(senderAddress);

  const scored = rows.flatMap((row, index) => {
    const email = emailsById.get(row.sourceId);
    if (!email || !isTier(row.tier)) return [];
    const address = extractEmailAddress(email.from);
    const sameSender = senderAddress.length > 0 && address === senderAddress;
    const sameDomain = senderDomain !== null && domainOf(address) === senderDomain;
    const score = sameSender ? 0 : sameDomain ? 1 : 2;
    return [
      { example: { from: email.from, subject: email.subject, tier: row.tier }, score, index },
    ];
  });

  return scored
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .slice(0, MAX_FEW_SHOT)
    .map((s) => s.example);
}

/** Text an email contributes to embedding-based ranking (matches the few-shot line). */
function correctionText(from: string, subject: string): string {
  return `${from} ${subject}`.trim();
}

/**
 * Semantically rank the correction pool by cosine similarity of the incoming
 * email to each candidate (embedding.ts), returning the top few-shots. Returns
 * null on any embedding failure (query or all candidates) so the caller falls
 * back to the deterministic lexical ranking — semantic is an enhancement, never
 * a new failure mode.
 */
async function semanticRankCorrections(
  incomingText: string,
  rows: readonly OverrideRow[],
  emailsById: Map<string, EmailRow>,
): Promise<CorrectionExample[] | null> {
  const candidates = rows.flatMap((row) => {
    const email = emailsById.get(row.sourceId);
    if (!email || !isTier(row.tier)) return [];
    return [
      {
        example: { from: email.from, subject: email.subject, tier: row.tier },
        text: correctionText(email.from, email.subject),
      },
    ];
  });
  if (candidates.length === 0) return [];

  const vectors = await embedTexts([incomingText, ...candidates.map((c) => c.text)]);
  const query = vectors[0];
  if (!query) return null; // query embedding failed → lexical fallback
  const candidateVectors = vectors.slice(1);
  const topIdx = rankBySimilarity(query, candidateVectors, MAX_FEW_SHOT);
  if (topIdx.length === 0) return null; // all candidate embeddings failed
  return topIdx.map((i) => candidates[i].example);
}

/**
 * Fail-soft in its OWN try/catch (#677): this used to share the outer
 * buildJudgeContext catch with fetchSenderItems, so a transient error here
 * silently wiped the sender-prior/history context too, not just corrections.
 */
async function fetchCorrections(
  userId: string,
  senderAddress: string,
  excludeSourceId?: string,
  incomingText?: string,
): Promise<CorrectionExample[]> {
  try {
    const rows = (await db.attentionItem.findMany({
      where: {
        userId,
        source: "EMAIL",
        isManualOverride: true,
        // An agent-set tier is never a correction (step A2b). Structurally it
        // cannot be one (isManualOverride stays false), so this is defence in depth.
        ...NOT_AGENT_SET,
        tier: { not: null },
        ...(excludeSourceId ? { sourceId: { not: excludeSourceId } } : {}),
      },
      orderBy: { updatedAt: "desc" },
      take: CORRECTION_POOL_SIZE,
      select: { sourceId: true, tier: true },
    })) as OverrideRow[];
    if (rows.length === 0) return [];

    const emails = (await db.emailMessage.findMany({
      where: { id: { in: rows.map((r) => r.sourceId) } },
      select: { id: true, from: true, subject: true },
    })) as EmailRow[];
    const emailsById = new Map(emails.map((e) => [e.id, e]));

    // Semantic ranking when an embedding model is configured and we have the
    // incoming email's text; otherwise (and on any embedding failure) fall back to
    // the deterministic same-sender/domain/recency ranking.
    if (isEmbeddingEnabled() && incomingText) {
      const semantic = await semanticRankCorrections(incomingText, rows, emailsById);
      if (semantic) return semantic;
    }
    return rankCorrections(rows, emailsById, senderAddress);
  } catch (err) {
    logDbFailure("[judge-context] corrections fetch failed", err);
    captureDbFailure("[judge-context] corrections fetch failed", err, {
      tags: { scope: "judge-context-corrections" },
      extra: { userId },
    });
    return [];
  }
}

/**
 * Repeated identical corrections by the user, the only prior there is. The
 * model's own verdicts never build one (#712): three that agreed used to skip
 * the model, so one mistake confirmed itself.
 */
function buildPrior(items: SenderItemRow[]): SenderPrior | null {
  const now = Date.now();
  const overrides = items.filter(
    (i) => isTier(i.tier) && now - i.updatedAt.getTime() <= OVERRIDE_PRIOR_MAX_AGE_DAYS * DAY_MS,
  );
  if (overrides.length < OVERRIDE_PRIOR_MIN) return null;
  const tier = overrides[0].tier;
  if (!isTier(tier) || !overrides.every((o) => o.tier === tier)) return null;
  return { tier, count: overrides.length, kind: "override" };
}

/**
 * Feature flag (default OFF): when enabled, fetchSenderItems reads the indexed
 * `fromAddress` equality column instead of the unindexable `from` ILIKE
 * substring scan. Read dynamically per call (mirrors poc-judge.isJudgeBodyEnabled)
 * so the founder can flip it via env without a redeploy. MUST stay off until the
 * column is deployed AND `pnpm backfill:from-address` has populated existing rows
 * — an unbackfilled row has fromAddress=null and would silently drop from the
 * equality path, so the flag is the correctness gate.
 */
export function isSenderAddressIndexEnabled(): boolean {
  const v = process.env.SENDER_ADDRESS_INDEX_ENABLED?.toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

/** Sender-history email ids for this sender, via the indexed fromAddress column. */
async function fetchSenderEmailIdsIndexed(
  userId: string,
  senderAddress: string,
  excludeEmailId?: string,
): Promise<string[]> {
  // Equality on the normalized column (senderAddress is already lowercased, as
  // is the persisted fromAddress) — exact, so no JS re-check is needed.
  const emails = (await db.emailMessage.findMany({
    where: {
      userId,
      fromAddress: senderAddress,
      ...(excludeEmailId ? { id: { not: excludeEmailId } } : {}),
    },
    orderBy: { receivedAt: "desc" },
    take: SENDER_HISTORY_SAMPLE,
    select: { id: true },
  })) as Array<{ id: string }>;
  return emails.map((e) => e.id);
}

/** Sender-history email ids via the legacy `from` ILIKE substring scan. */
async function fetchSenderEmailIdsLegacy(
  userId: string,
  senderAddress: string,
  excludeEmailId?: string,
): Promise<string[]> {
  const emails = (await db.emailMessage.findMany({
    where: {
      userId,
      from: { contains: escapeLikePattern(senderAddress), mode: "insensitive" },
      ...(excludeEmailId ? { id: { not: excludeEmailId } } : {}),
    },
    orderBy: { receivedAt: "desc" },
    take: SENDER_HISTORY_SAMPLE,
    select: { id: true, from: true },
  })) as Array<{ id: string; from: string }>;
  // `contains` is a substring match: querying "alice@corp.com" also matches
  // "malice@corp.com". Re-check the parsed address (extractEmailAddress is
  // lowercased, as is senderAddress) so a different sender that merely shares
  // an address suffix can't contaminate this sender's prior / tier history.
  return emails.filter((e) => extractEmailAddress(e.from) === senderAddress).map((e) => e.id);
}

/**
 * The lanes the USER chose for this sender's recent mail (the newest
 * SENDER_HISTORY_SAMPLE mails). Never the model's own verdicts (#712): they
 * are not the recipient's decisions, and reading them back would let the judge
 * confirm itself. Fail-soft in its OWN try/catch (#677) — see fetchCorrections
 * above for why.
 */
async function fetchSenderItems(
  userId: string,
  senderAddress: string,
  excludeEmailId?: string,
): Promise<SenderItemRow[]> {
  if (!senderAddress) return [];

  try {
    const ownIds = isSenderAddressIndexEnabled()
      ? await fetchSenderEmailIdsIndexed(userId, senderAddress, excludeEmailId)
      : await fetchSenderEmailIdsLegacy(userId, senderAddress, excludeEmailId);
    if (ownIds.length === 0) return [];

    return (await db.attentionItem.findMany({
      where: {
        userId,
        source: "EMAIL",
        sourceId: { in: ownIds },
        isManualOverride: true,
        // An agent-set tier is never the user's (step A2b). Structurally it
        // cannot be one (isManualOverride stays false): defence in depth.
        ...NOT_AGENT_SET,
      },
      select: {
        sourceId: true,
        tier: true,
        tierReason: true,
        isManualOverride: true,
        updatedAt: true,
      },
    })) as SenderItemRow[];
  } catch (err) {
    logDbFailure("[judge-context] sender-items fetch failed", err);
    captureDbFailure("[judge-context] sender-items fetch failed", err, {
      tags: { scope: "judge-context-sender-items" },
      extra: { userId },
    });
    return [];
  }
}

/**
 * How often the user chose each lane for this sender. The same rows feed
 * buildPrior: mixed or single choices are too weak to skip the model, but are
 * still evidence worth showing it.
 */
function buildTierHistory(
  items: SenderItemRow[],
): { tierHistory: SenderFacts["tierHistory"]; manualOverrides: number } | null {
  const tierHistory: SenderFacts["tierHistory"] = {};
  let manualOverrides = 0;
  for (const item of items) {
    if (!isTier(item.tier)) continue;
    tierHistory[item.tier] = (tierHistory[item.tier] ?? 0) + 1;
    manualOverrides++;
  }
  return manualOverrides === 0 ? null : { tierHistory, manualOverrides };
}

/** Top-contact activity from the cached interaction graph (never rebuilds). */
async function fetchInteractionFact(
  userId: string,
  senderAddress: string,
): Promise<SenderFacts["interaction"]> {
  if (!senderAddress) return null;
  const node = await getCachedInteractionNode(userId, senderAddress);
  if (!node) return null;
  return {
    emailCount: node.emailCount,
    lastEmailDaysAgo: node.lastEmailDaysAgo,
    upcomingMeetings: node.upcomingMeetings,
  };
}

/**
 * Minimum dismisses (with zero outbound engagement) before a dismissed-only
 * sender grounds a negative importance fact. Below this a stray dismiss says
 * nothing; at or above it the pattern is real. Softer than the feedback
 * adaptor's SILENT-forcing threshold (4) — this only nudges senderTrust.
 */
const ENGAGEMENT_DISMISS_FACT_THRESHOLD = 3;

/**
 * Learned contact-engagement from the interaction graph — how much the user
 * actually engages with this sender (measured outbound replies/sends, minus
 * dismisses). Flag-gated (CONTACT_ENGAGEMENT_IN_JUDGE, default off); a SOFT
 * grounding fact for the LLM's senderTrust, never a hard tier decision.
 * Cache-only read (never rebuilds).
 */
async function fetchLearnedImportanceFact(
  userId: string,
  senderAddress: string,
): Promise<SenderFacts["engagement"]> {
  if (!CONTACT_ENGAGEMENT_IN_JUDGE || !senderAddress) return null;
  // Fully fail-soft: this is one of six independent Promise.all branches in
  // buildJudgeContext — a throw here (e.g. a malformed cache node) must not wipe
  // the other five. Degrade to "no engagement fact", with a signal.
  try {
    const graph = await getCachedInteractionGraph(userId);
    if (!graph) return null;
    const lower = senderAddress.toLowerCase();

    // Direct, measured engagement — the strong signal — always wins.
    const node = graph.nodes.find((n) => nodeMatchesEmail(n, lower));
    const outbound = node?.outboundCount ?? 0;
    const dismiss = node?.dismissCount ?? 0;
    if (node && node.learnedImportance != null && outbound > 0) {
      return {
        importance: node.learnedImportance,
        outboundCount: outbound,
        dismissCount: dismiss,
        propagated: false,
      };
    }

    // Measured negative: the user keeps clearing this sender without ever
    // engaging back. A dismissed-only sender (outbound 0) with enough dismisses
    // is a real low-importance signal — surface it so the judge can lower
    // senderTrust. Thresholded so a single stray dismiss doesn't ground anything.
    if (outbound === 0 && dismiss >= ENGAGEMENT_DISMISS_FACT_THRESHOLD) {
      return { importance: 0, outboundCount: 0, dismissCount: dismiss, propagated: false };
    }

    // Cold-start: no direct engagement, but the user engages with this sender's
    // organization — a soft, discounted, inferred prior (never a measured claim).
    const propagated = propagatedImportanceForDomain(graph, senderAddress);
    if (propagated > 0) {
      return { importance: propagated, outboundCount: 0, propagated: true };
    }
    return null;
  } catch (err) {
    logDbFailure("[JUDGE-CONTEXT] fetchLearnedImportanceFact failed", err);
    captureDbFailure("[JUDGE-CONTEXT] fetchLearnedImportanceFact failed", err, {
      tags: { scope: "judge-context-engagement" },
      extra: { userId },
    });
    return null;
  }
}

/** Commitment track record — only when the badge is load-bearing (≥3 fresh data points). */
async function fetchCommitmentFact(
  userId: string,
  senderAddress: string,
): Promise<SenderFacts["commitments"]> {
  if (!senderAddress) return null;
  const score = await getTrustScore(userId, senderAddress);
  if (!score || score.badge === "unknown") return null;
  return { onTime: score.onTimeCount, total: score.totalCount };
}

/**
 * Extracted sender traits for judge grounding (Phase 3b). Flag-gated
 * (SENDER_TRAITS_IN_JUDGE, default off) and fail-soft in its OWN try/catch:
 * a trait-query error logs a signal and returns [] rather than bubbling to the
 * outer catch, so a trait outage never costs the correction loop.
 */
async function fetchSenderTraits(
  userId: string,
  senderAddress: string,
): Promise<SenderTraitFact[]> {
  if (!SENDER_TRAITS_IN_JUDGE || !senderAddress) return [];
  try {
    return await getActiveSenderTraits(userId, senderAddress);
  } catch (err) {
    // A raw Prisma error can embed the sender address (PII) in its message and
    // meta; both sinks get the failure's facts only, never the error object.
    logDbFailure("[judge-context] sender-trait fetch failed", err);
    captureDbFailure("[judge-context] sender-trait fetch failed", err, {
      tags: { scope: "judge-context-traits" },
      extra: { userId },
    });
    return [];
  }
}

/** The window's mail from this sender and how much was read, by the indexed fromAddress column. */
async function countReadBehaviorIndexed(
  userId: string,
  senderAddress: string,
  since: Date,
): Promise<{ read: number; total: number }> {
  const senderWindow = { userId, fromAddress: senderAddress, receivedAt: { gte: since } };
  const [total, read] = await Promise.all([
    db.emailMessage.count({ where: senderWindow }),
    db.emailMessage.count({ where: { ...senderWindow, isRead: true } }),
  ]);
  return { read, total };
}

/**
 * The same counts without the index. `contains` on the raw From header is only a
 * prefilter: the header is the sender's to write, so a spoofed display name
 * ('"alice@corp.com" <x@evil.co>') or a substring address (malice@corp.com) also
 * matches it. The parsed address decides, as in fetchSenderEmailIdsLegacy. Only the
 * newest READ_BEHAVIOR_CANDIDATE_LIMIT candidates are read, so past that many in the
 * window (a very busy sender, or a flood of lookalikes) the sample is the most
 * recent mail, which leans unread; the indexed path counts the whole window.
 */
async function countReadBehaviorLegacy(
  userId: string,
  senderAddress: string,
  since: Date,
): Promise<{ read: number; total: number }> {
  const candidates = (await db.emailMessage.findMany({
    where: {
      userId,
      from: { contains: escapeLikePattern(senderAddress), mode: "insensitive" },
      receivedAt: { gte: since },
    },
    select: { from: true, isRead: true },
    orderBy: { receivedAt: "desc" },
    take: READ_BEHAVIOR_CANDIDATE_LIMIT,
  })) as Array<{ from: string; isRead: boolean }>;
  const own = candidates.filter((mail) => extractEmailAddress(mail.from) === senderAddress);
  return { read: own.filter((mail) => mail.isRead).length, total: own.length };
}

/**
 * Measured read behavior for the sender — the passive half of the engagement
 * channel (CONTACT_ENGAGEMENT_IN_JUDGE). Counts the sender's mail in the
 * READ_BEHAVIOR window and how much of it the user actually opened (isRead is
 * synced from Gmail, so this reflects real reading wherever it happens).
 * Suppressed below READ_BEHAVIOR.minSample — a tiny sample grounds nothing.
 * Fail-soft in its OWN try/catch like the other flagged channels.
 */
async function fetchReadBehaviorFact(
  userId: string,
  senderAddress: string,
): Promise<SenderFacts["readBehavior"]> {
  if (!CONTACT_ENGAGEMENT_IN_JUDGE || !senderAddress) return null;
  try {
    const since = new Date(Date.now() - READ_BEHAVIOR.windowDays * DAY_MS);
    const { read, total } = isSenderAddressIndexEnabled()
      ? await countReadBehaviorIndexed(userId, senderAddress, since)
      : await countReadBehaviorLegacy(userId, senderAddress, since);
    if (total < READ_BEHAVIOR.minSample) return null;
    return { read, total };
  } catch (err) {
    logDbFailure("[judge-context] read-behavior fetch failed", err);
    captureDbFailure("[judge-context] read-behavior fetch failed", err, {
      tags: { scope: "judge-context-read-behavior" },
      extra: { userId },
    });
    return null;
  }
}

/**
 * APPLIED learned rules for judge short-circuiting (Slice 4). Flag-gated
 * (LEARNED_RULES_IN_JUDGE, default off) and fail-soft in its OWN try/catch: a
 * rule-query error logs a signal and returns [] rather than bubbling to the
 * outer catch, so a rule outage never costs the correction loop. Returns ALL
 * the user's APPLIED rules; the per-email match runs in poc-judge.
 */
/** The user's own priorities text — cached per user (triage-priorities.ts),
 *  so a backfill does not read the row per email. Fail-soft like the rest. */
async function fetchUserPriorities(userId: string): Promise<string | null> {
  try {
    return await fetchTriagePriorities(userId);
  } catch (err) {
    logDbFailure("[judge-context] priorities fetch failed", err);
    captureDbFailure("[judge-context] priorities fetch failed", err, {
      tags: { scope: "judge-context-priorities" },
      extra: { userId },
    });
    return null;
  }
}

/**
 * The user's zone for the judge's time anchor — read only while
 * JUDGE_TIME_ANCHOR is on for this user, so the flag-off context (and its DB reads) is
 * unchanged. A failed read leaves it null: the anchor then uses the default
 * zone rather than dropping the judgement.
 */
async function fetchJudgeTimeZone(userId: string): Promise<string | null> {
  if (!isJudgeTimeAnchorEnabled(userId)) return null;
  try {
    return await getUserTimeZone(userId);
  } catch (err) {
    logDbFailure("[judge-context] time zone fetch failed", err);
    captureDbFailure("[judge-context] time zone fetch failed", err, {
      tags: { scope: "judge-context-time-zone" },
      extra: { userId },
    });
    return null;
  }
}

async function fetchLearnedRules(userId: string): Promise<LearnedRule[]> {
  if (!LEARNED_RULES_IN_JUDGE) return [];
  try {
    return await getAppliedRulesForMatch(userId);
  } catch (err) {
    logDbFailure("[judge-context] learned-rule fetch failed", err);
    captureDbFailure("[judge-context] learned-rule fetch failed", err, {
      tags: { scope: "judge-context-learned-rules" },
      extra: { userId },
    });
    return [];
  }
}

/**
 * The user's PIN_TIER rule for this sender, if any: mail/pin-match.ts holds
 * the matcher (exact address beats exact domain, equality only, public
 * mailbox domains refused), shared with the Rules DSL dry-run. Fail-open null.
 */
export async function fetchPinnedTier(userId: string, senderAddress: string): Promise<Tier | null> {
  try {
    return await lookupPinnedTier(userId, senderAddress);
  } catch (err) {
    logDbFailure("[judge-context] pin fetch failed", err);
    return null;
  }
}

/** Mail that proves a sender: this many, the first at least this long ago (as policy v3 asks). */
const PROVEN_SENDER_MIN_MAILS = 3;
const PROVEN_SENDER_MIN_AGE_MS = 30 * DAY_MS;

/**
 * Whether the user has, over time, received mail from this exact address whose
 * DMARC check passed. Read only while JUDGE_PHISHING_FLOOR is on, or for a
 * machine sender while JUDGE_ALERT_PUSH is open to the user, so the flag-off
 * context and its reads are unchanged. A failed read is "no", the careful side
 * for both.
 */
async function fetchProvenSender(
  userId: string,
  from: string,
  senderAddress: string,
  excludeEmailId?: string,
): Promise<boolean> {
  const wanted =
    isJudgePhishingFloorEnabled() || (isJudgeAlertPushOpenTo(userId) && isAutomatedSender(from));
  if (!senderAddress || !wanted) return false;
  try {
    const earlier = (await db.emailMessage.findMany({
      where: {
        userId,
        fromAddress: senderAddress,
        dmarcPass: true,
        NOT: { labels: { hasSome: ["SPAM", "TRASH"] } },
        ...(excludeEmailId ? { id: { not: excludeEmailId } } : {}),
      },
      orderBy: { receivedAt: "asc" },
      take: PROVEN_SENDER_MIN_MAILS,
      select: { receivedAt: true },
    })) as Array<{ receivedAt: Date }>;
    return (
      earlier.length >= PROVEN_SENDER_MIN_MAILS &&
      Date.now() - earlier[0].receivedAt.getTime() >= PROVEN_SENDER_MIN_AGE_MS
    );
  } catch (err) {
    logDbFailure("[judge-context] proven-sender fetch failed", err);
    captureDbFailure("[judge-context] proven-sender fetch failed", err, {
      tags: { scope: "judge-context-proven-sender" },
      extra: { userId },
    });
    return false;
  }
}

/** fetchPinnedTier without the fail-open: a lookup failure throws, so a
 * caller that must tell "no pin" from "unknown" can (v3 relationship). */
export async function lookupPinnedTier(
  userId: string,
  senderAddress: string,
): Promise<Tier | null> {
  if (!senderAddress) return null;
  const rules = await db.emailRule.findMany({
    where: { userId, isActive: true, actionType: "PIN_TIER" },
    select: { conditions: true, actionValue: true },
    // Deterministic if duplicates ever exist: the newest pin wins.
    orderBy: { updatedAt: "desc" },
  });
  return pinnedTierFromRules(rules, senderAddress);
}

/**
 * Fetch correction few-shots, sender prior, and sender facts for one email.
 * Never throws — a broken correction loop must degrade to plain
 * classification. All six Promise.all branches are now independently
 * fail-soft (#677): fetchCorrections and fetchSenderItems catch in their own
 * try/catch, same as fetchSenderTraits/fetchLearnedRules; getCachedInteractionNode
 * and getTrustScore are internally fail-soft. A transient error in ANY one
 * branch no longer wipes the other five — this outer catch now only fires on
 * something outside those six calls (e.g. extractEmailAddress throwing).
 */
export async function buildJudgeContext(
  userId: string,
  input: JudgeContextInput,
): Promise<JudgeContext> {
  try {
    const senderAddress = extractEmailAddress(input.from || "");
    const correctionExcludeId =
      input.excludeOwnCorrection && input.excludeEmailId ? input.excludeEmailId : undefined;
    // Only build the embedding query text when the feature is on — keeps the
    // no-embedding path (and the eval gate) byte-identical.
    const incomingText = isEmbeddingEnabled()
      ? correctionText(input.from || "", input.subject || "")
      : undefined;
    const [
      corrections,
      senderItems,
      interaction,
      commitments,
      senderTraits,
      learnedRules,
      pinnedTier,
      engagement,
      readBehavior,
      userPriorities,
      timeZone,
      provenSender,
    ] = await Promise.all([
      fetchCorrections(userId, senderAddress, correctionExcludeId, incomingText),
      fetchSenderItems(userId, senderAddress, input.excludeEmailId),
      fetchInteractionFact(userId, senderAddress),
      fetchCommitmentFact(userId, senderAddress),
      fetchSenderTraits(userId, senderAddress),
      fetchLearnedRules(userId),
      fetchPinnedTier(userId, senderAddress),
      fetchLearnedImportanceFact(userId, senderAddress),
      fetchReadBehaviorFact(userId, senderAddress),
      fetchUserPriorities(userId),
      fetchJudgeTimeZone(userId),
      fetchProvenSender(userId, input.from || "", senderAddress, input.excludeEmailId),
    ]);

    const senderPrior = senderItems.length > 0 ? buildPrior(senderItems) : null;
    const history = buildTierHistory(senderItems);
    const senderFacts: SenderFacts | null =
      history || interaction || commitments || engagement || readBehavior
        ? {
            tierHistory: history?.tierHistory ?? {},
            manualOverrides: history?.manualOverrides ?? 0,
            interaction,
            commitments,
            engagement,
            readBehavior,
          }
        : null;

    return {
      corrections,
      senderPrior,
      senderFacts,
      senderTraits,
      learnedRules,
      pinnedTier,
      userPriorities,
      ...(timeZone ? { timeZone } : {}),
      ...(provenSender ? { provenSender } : {}),
    };
  } catch (err) {
    // console + captureError: captureError is a no-op when Sentry is off, so a
    // failed judge-context build would otherwise degrade silently (CLAUDE.md).
    logDbFailure("[JUDGE-CONTEXT] buildJudgeContext failed, using empty context", err, {
      level: "error",
    });
    captureDbFailure("[JUDGE-CONTEXT] buildJudgeContext failed, using empty context", err, {
      tags: { scope: "judge-context" },
      extra: { userId },
    });
    return EMPTY_JUDGE_CONTEXT;
  }
}
