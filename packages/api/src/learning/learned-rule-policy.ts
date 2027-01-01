/**
 * Learned-rule layer: when a mined rule starts to act by itself, and when it stops. Pure, no DB.
 *
 * Until 2027-01 a rule acted only after an admin had approved it, so for everybody else nothing
 * was ever learned beyond one exact address. Now a person's own corrections decide:
 *
 *  - It starts when the evidence is broad enough (below), only towards a quieter lane. A rule
 *    never makes the phone ring: two corrections of one sender do that already (sender prior).
 *  - It stops at the first objection: one mail that the rule covers and the person moves to
 *    another lane. That is also how a person takes a rule back, without any settings screen.
 *  - It does not come back from old evidence. What was stopped needs new corrections.
 *  - It does not fade because nobody corrects any more: that is what a right rule looks like.
 *
 * At judge time the user's pin, the marketing fast-path and the sender prior still come first,
 * urgent mail still goes to the model, and so does mail of people the user writes with
 * (poc-judge.ts).
 */

import type { Tier } from "../judge/tiers.js";
import { extractEmailAddress } from "../mail/email-address.js";
import { isPublicMailboxDomain } from "../mail/public-mailbox-domains.js";
import {
  type LearnedRuleCandidate,
  MIN_RULE_EVIDENCE,
  type OverrideObservation,
} from "./learned-rule-mining.js";
import { matchLearnedRules, type RulePattern } from "./learned-rules.js";

/** A word in a subject says less than a house, so it needs more, from more senders. */
const NEEDED: Record<RulePattern, { evidence: number; senders: number }> = {
  "sender-domain": { evidence: MIN_RULE_EVIDENCE, senders: 2 },
  "subject-keyword": { evidence: 5, senders: 3 },
};
const QUIETER: ReadonlySet<Tier> = new Set<Tier>(["QUEUE", "INFO", "SILENT"]);

/** Whether the rule may act without anybody approving it. Otherwise it stays a proposal. */
export function actsByItself(candidate: LearnedRuleCandidate): boolean {
  const needed = NEEDED[candidate.pattern];
  if (!QUIETER.has(candidate.tier)) return false;
  if (candidate.pattern === "sender-domain" && isPublicMailboxDomain(candidate.value)) return false;
  return candidate.evidenceCount >= needed.evidence && candidate.distinctSenders >= needed.senders;
}

/** A stored rule, reduced to what the decision needs. */
export interface StoredRule {
  id: string;
  pattern: string;
  value: string;
  tier: string;
  status: string;
  /** Epoch ms of its last change: since when it acts, or when it was stopped. */
  updatedAt: number;
}

export type RuleStep =
  | { do: "create"; status: "OPEN" | "APPLIED"; candidate: LearnedRuleCandidate }
  | { do: "renew"; id: string; status: "OPEN" | "APPLIED"; candidate: LearnedRuleCandidate }
  | { do: "stop"; id: string };

const keyOf = (r: { pattern: string; value: string }) => `${r.pattern}\n${r.value}`;
const isPattern = (p: string): p is RulePattern => p === "sender-domain" || p === "subject-keyword";

/** The person moved a mail that this rule covers to another lane, after the rule began to act. */
export function objectedTo(
  rule: StoredRule,
  observations: readonly OverrideObservation[],
): boolean {
  const { pattern, value } = rule;
  if (!isPattern(pattern)) return true;
  return observations.some(
    (o) =>
      o.updatedAt > rule.updatedAt &&
      o.tier !== rule.tier &&
      matchLearnedRules(o, [{ pattern, value, tier: o.tier }]) !== null,
  );
}

/** What has to change so that the stored rules follow the person's corrections. */
export function planRules(
  candidates: readonly LearnedRuleCandidate[],
  stored: readonly StoredRule[],
  observations: readonly OverrideObservation[],
): RuleStep[] {
  const steps: RuleStep[] = [];
  const byKey = new Map(stored.map((r) => [keyOf(r), r]));
  const mined = new Set(candidates.map(keyOf));
  const at = new Map(observations.map((o) => [o.sourceId, o.updatedAt]));

  for (const rule of stored) {
    if (rule.status === "APPLIED" && objectedTo(rule, observations))
      steps.push({ do: "stop", id: rule.id });
    // A proposal without evidence is none. A rule that acts is not touched by silence.
    if (rule.status === "OPEN" && !mined.has(keyOf(rule))) steps.push({ do: "stop", id: rule.id });
  }
  for (const candidate of candidates) {
    const status = actsByItself(candidate) ? "APPLIED" : "OPEN";
    const rule = byKey.get(keyOf(candidate));
    if (!rule) steps.push({ do: "create", status, candidate });
    else if (rule.status === "OPEN") steps.push({ do: "renew", id: rule.id, status, candidate });
    else if (rule.status === "DISMISSED") {
      const fresh = candidate.sourceIds.filter((id) => (at.get(id) ?? 0) > rule.updatedAt);
      const senders = new Set(
        observations
          .filter((o) => fresh.includes(o.sourceId))
          .map((o) => extractEmailAddress(o.from)),
      );
      const again = {
        ...candidate,
        sourceIds: fresh,
        evidenceCount: fresh.length,
        distinctSenders: senders.size,
      };
      if (actsByItself(again))
        steps.push({ do: "renew", id: rule.id, status: "APPLIED", candidate: again });
    }
  }
  return steps;
}
