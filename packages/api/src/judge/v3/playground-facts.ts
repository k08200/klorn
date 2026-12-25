/**
 * The key-free playground on facts and policy v3 (PLAYGROUND_FACTS_ENABLED,
 * OFF by default). Same extractor and policy as the live v3 judge, for a mail
 * a stranger pasted: no user, no mailbox headers, no relationship. The sender
 * is therefore a new one with no DMARC verdict, as a first mail would be.
 *
 * There is no v2 or keyword fallback. When the facts step gives nothing the
 * result is null and the page says the sort did not run: a guess shown as
 * Klorn's verdict would misstate what the engine does.
 */

import { JUDGE_MODEL } from "../../llm/openai.js";
import { dynamicFlag } from "../../ops/feature-flags.js";
import { parseTimeZoneInput } from "../../time-zone.js";
import { isClearMarketing } from "../keyword-policy.js";
import { type ExtractFactsOptions, extractFacts, type FactsMailInput } from "./facts-extractor.js";
import { judgeV3LivePolicyVersion } from "./flags.js";
import { laneFromFactsV3, type PolicyDecision, type PolicyVersion } from "./policy.js";
import { type ApiReason, reason, withEvidenceLocation } from "./reasons.js";
import { NEW_SENDER } from "./relationship.js";

export const PLAYGROUND_FACTS_FLAG = "PLAYGROUND_FACTS_ENABLED";

export function isPlaygroundFactsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return dynamicFlag(env, PLAYGROUND_FACTS_FLAG);
}

/**
 * Most model calls one sort can make: 2 answers (one retry of a malformed one)
 * times 2 transport attempts each (facts-extractor.ts). The route pre-charges
 * for all of them.
 */
export const PLAYGROUND_FACTS_MAX_CALLS = 4;

/** No new attempt starts after this: the page itself gives up at 40 seconds. */
const RETRY_DEADLINE_MS = 25_000;

const FALLBACK_TIME_ZONE = "UTC";

export interface PlaygroundFactsInput {
  from: string;
  subject: string;
  body: string | null;
  /** The visitor's browser zone, unvalidated. */
  timeZone?: string | undefined;
}

export interface PlaygroundFactsVerdict {
  engine: "facts";
  tier: PolicyDecision["lane"];
  /** The deciding reason first. */
  reasons: ApiReason[];
  policyVersion: PolicyVersion;
  source: "facts" | "fast-path";
  /** The model that read the mail; null when a rule decided without one. */
  model: string | null;
  /** The zone relative times were resolved in. */
  timeZone: string;
  /** True when the visitor's zone was missing or not a real one, so UTC was used. */
  timeZoneFallback: boolean;
}

function mailInput(input: PlaygroundFactsInput, now: Date, timeZone: string): FactsMailInput {
  return {
    from: input.from,
    to: null,
    cc: null,
    userAddresses: [],
    subject: input.subject,
    snippet: input.body,
    body: input.body,
    labels: [],
    hasListUnsubscribe: null,
    listId: null,
    precedence: null,
    autoSubmitted: null,
    hasCalendarInvite: null,
    userRepliedAfter: null,
    senderAuthenticated: null,
    dateHeader: null,
    receivedAt: now,
    userTimeZone: timeZone,
  };
}

/** Null when no model gave a usable answer. Budget refusals propagate. */
export async function judgePlaygroundFacts(
  input: PlaygroundFactsInput,
  options: Pick<ExtractFactsOptions, "complete"> & { now?: Date } = {},
): Promise<PlaygroundFactsVerdict | null> {
  const now = options.now ?? new Date();
  const zone = parseTimeZoneInput(input.timeZone);
  const timeZone = zone ?? FALLBACK_TIME_ZONE;
  const base = {
    engine: "facts" as const,
    policyVersion: judgeV3LivePolicyVersion(),
    timeZone,
    timeZoneFallback: zone === null,
  };

  // The live judge's marketing shortcut also runs before any model.
  if (isClearMarketing({ labels: [], subject: input.subject })) {
    const kind = reason("kind", { fact: "kind", params: { kind: "promotion" } });
    return {
      ...base,
      tier: "SILENT",
      reasons: [withEvidenceLocation(kind, input.subject)],
      source: "fast-path",
      model: null,
    };
  }

  const startedAt = Date.now();
  const extraction = await extractFacts(mailInput(input, now, timeZone), {
    // Pinned like the v2 demo: the pre-charge is priced on this model.
    model: JUDGE_MODEL,
    abandoned: () => Date.now() - startedAt > RETRY_DEADLINE_MS,
    ...(options.complete ? { complete: options.complete } : {}),
  });
  if (!extraction.facts) return null;

  const decision = laneFromFactsV3({
    facts: extraction.facts,
    relationship: NEW_SENDER,
    automatedSender: extraction.signals.automatedSender,
    senderAuthenticated: null,
    decidedAt: now,
    version: base.policyVersion,
  });
  return {
    ...base,
    tier: decision.lane,
    // "relationship" only restates the made-up new sender.
    reasons: decision.reasons
      .filter((r) => r.code !== "relationship")
      .map((r) => withEvidenceLocation(r, input.subject)),
    source: "facts",
    model: extraction.model ?? JUDGE_MODEL,
  };
}
