/**
 * Per-item runners for the lane benchmark. Each returns the lane a pipeline
 * gives one item, judged on arrival, plus what is needed to explain it.
 *
 *  - keyword: production with the model down — the deterministic front, then
 *    the v2 keyword fallback. No LLM call; runs in CI.
 *  - v2: the production judge, unchanged (`judgeEmail`).
 *  - v3: what the live v3 path does for a user under JUDGE_V3_POLICY: the v2
 *    shortcuts keep their lane (live-decision.ts PRECEDENCE_SOURCES), otherwise
 *    the production facts extractor and `laneFromFactsV3`. The interrupt
 *    budget is not applied: the benchmark scores the lane, not the day's quota.
 */
import type { LiveTier } from "@klorn/contract";
import { hasSpamLabel, judgeEmail, keywordFallbackJudgement } from "../judge/poc-judge.js";
import { toLiveTier } from "../judge/tiers.js";
import { extractFacts } from "../judge/v3/facts-extractor.js";
import type { FactsV1 } from "../judge/v3/facts-schema.js";
import { judgeV3LivePolicyVersion } from "../judge/v3/flags.js";
import { MARKETING_SOURCE, marketingNeedsFacts, textSigns } from "../judge/v3/marketing-check.js";
import { asksDeadline, asksKind, laneFromFactsV3, type PolicyVersion } from "../judge/v3/policy.js";
import type { PreFactSignals } from "../judge/v3/pre-facts.js";
import { deterministicFront } from "./front.js";
import {
  type LaneBenchItem,
  senderAuthenticatedOf,
  toClassifiableEmail,
  toFactsInput,
  toJudgeContext,
  toRelationship,
} from "./lane-bench.js";
import type { LaneRow } from "./metrics.js";

export const LANE_PIPELINES = ["keyword", "v2", "v3"] as const;
export type LanePipeline = (typeof LANE_PIPELINES)[number];

export interface LaneResult extends LaneRow {
  /** Which stage decided: a front source, "llm", "keyword-fallback", "v3", "v3-no-facts". */
  source: string;
  /** v2: the tier rule branch or floor; v3: the deciding reason code. */
  decidedBy?: string;
  /** v2: the four scores. */
  features?: { confidence: number; senderTrust: number; reversibility: number; urgency: number };
  /** v3: merged facts, kept so another policy version can be scored without new calls. */
  facts?: FactsV1 | null;
  automatedSender?: boolean;
  /** v3.3: the mail asks someone else by name, the user is only copied. */
  asksSomeoneElse?: boolean;
  /** v3.6: the answer to the alert question. */
  alert?: PreFactSignals["alert"];
  issues?: string[];
  reasons?: unknown;
  reasonText?: string;
  /** v3.3 on: the raw answer to the one extra question, to explain a lane. */
  shortAnswer?: string;
  /** Asks or dues the evidence check removed. */
  dropped?: { path: string; evidence: string }[];
}

const base = (item: LaneBenchItem) => ({
  id: item.id,
  truth: item.gold,
  rule: item.rule,
  boundary: item.boundary,
});

export function judgeLaneKeyword(item: LaneBenchItem): LaneResult {
  const email = toClassifiableEmail(item);
  const front = deterministicFront(email, toJudgeContext(item));
  if (front) return { ...base(item), predicted: toLiveTier(front.tier), source: front.source };
  const j = keywordFallbackJudgement(email);
  return {
    ...base(item),
    predicted: toLiveTier(j.tier),
    source: "keyword-fallback",
    decidedBy: j.decidedBy,
    features: j.features,
  };
}

export async function judgeLaneV2(item: LaneBenchItem, model: string): Promise<LaneResult> {
  const j = await judgeEmail(
    toClassifiableEmail(item),
    undefined,
    toJudgeContext(item),
    undefined,
    model,
  );
  return {
    ...base(item),
    predicted: toLiveTier(j.tier),
    source: j.source,
    reasonText: j.reason,
    decidedBy: j.decidedBy,
    features: j.features,
    // Only the model's own score is a probability; shortcuts carry constants.
    confidence: j.source === "llm" ? j.features.confidence : null,
  };
}

/** The lane v3 gives stored facts: used live below and to re-score under another version. */
export function laneFromStoredFacts(
  item: LaneBenchItem,
  facts: FactsV1,
  automatedSender: boolean,
  version?: PolicyVersion,
  asksSomeoneElse = false,
  answers: Pick<PreFactSignals, "alert"> = {},
): { lane: LiveTier; decidedBy: string; reasons: unknown } {
  const decision = laneFromFactsV3({
    facts,
    relationship: toRelationship(item),
    spam: hasSpamLabel(item.labels),
    automatedSender,
    asksSomeoneElse,
    senderAuthenticated: senderAuthenticatedOf(item),
    ...answers,
    ...textSigns(toClassifiableEmail(item)),
    // A benchmark mail is its text: there is no HTML part to hide a link in.
    htmlLinkHosts: "none",
    decidedAt: new Date(item.receivedAt),
    version,
  });
  return { lane: decision.lane, decidedBy: decision.reasons[0]?.code ?? "none", reasons: decision.reasons };
}

export async function judgeLaneV3(
  item: LaneBenchItem,
  model: string,
  version?: PolicyVersion,
): Promise<LaneResult> {
  const front = deterministicFront(toClassifiableEmail(item), toJudgeContext(item));
  // No version given: the one JUDGE_V3_POLICY_VERSION selects, as live.
  const policy = version ?? judgeV3LivePolicyVersion();
  const decided = front && {
    ...base(item),
    predicted: toLiveTier(front.tier),
    source: front.source,
  };
  const readsOn =
    front?.source === MARKETING_SOURCE &&
    marketingNeedsFacts(policy, toClassifiableEmail(item), senderAuthenticatedOf(item));
  if (decided && !readsOn) return decided;
  let shortAnswer: string | undefined;
  const x = await extractFacts(toFactsInput(item), {
    model,
    refineDue: asksDeadline(policy),
    refineKind: asksKind(policy),
    onShortAnswer: (raw) => {
      shortAnswer = raw.slice(0, 300);
    },
  });
  if (!x.facts) {
    if (decided) return decided;
    // Live, the v2 lane stands here. The report counts these; a run with any is not a v3 measurement.
    return { ...base(item), predicted: "QUEUE", source: "v3-no-facts", issues: x.issues };
  }
  const asksSomeoneElse = x.signals.asksSomeoneElse === true;
  const { alert } = x.signals;
  const { lane, decidedBy, reasons } = laneFromStoredFacts(
    item,
    x.facts,
    x.signals.automatedSender,
    policy,
    asksSomeoneElse,
    { alert },
  );
  return {
    ...base(item),
    predicted: lane,
    source: "v3",
    decidedBy,
    reasons,
    facts: x.facts,
    automatedSender: x.signals.automatedSender,
    asksSomeoneElse,
    alert,
    issues: x.issues,
    shortAnswer,
    dropped: x.evidenceCheck.dropped,
  };
}
