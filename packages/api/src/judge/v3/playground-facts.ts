/**
 * The playground on facts and policy v3 (PLAYGROUND_FACTS_ENABLED, OFF by
 * default), on Klorn's account or on a visitor's own key and model. Same extractor and policy as the live v3 judge, for a mail
 * a stranger pasted: no user, no mailbox headers, no relationship. The sender
 * is therefore a new one with no DMARC verdict, as a first mail would be.
 *
 * There is no v2 or keyword fallback. When the facts step gives nothing the
 * result is null and the page says the sort did not run: a guess shown as
 * Klorn's verdict would misstate what the engine does.
 */

import { createCompletion, JUDGE_MODEL } from "../../llm/openai.js";
import { dynamicFlag } from "../../ops/feature-flags.js";
import { localDateKey, parseTimeZoneInput } from "../../time-zone.js";
import { isClearMarketing } from "../keyword-policy.js";
import { dueCertainty, mailClock } from "./due-clock.js";
import { type ExtractFactsOptions, extractFacts, type FactsMailInput } from "./facts-extractor.js";
import { receiptAsLocal } from "./facts-prompt.js";
import type { FactsV1 } from "./facts-schema.js";
import { judgeV3LivePolicyVersion } from "./flags.js";
import { marketingNeedsFacts, textSigns } from "./marketing-check.js";
import { type SortFailure, type VisitorModel, visitorCalls } from "./playground-own-key.js";
import { isPlaygroundSenderQuestionEnabled, senderQuestionFor } from "./playground-sender.js";
import {
  laneFromFactsV3,
  type PolicyDecision,
  type PolicyVersion,
  readsStatedClock,
} from "./policy.js";
import {
  type ApiReason,
  type PolicyReason,
  type ReasonParamValue,
  reason,
  withEvidenceLocation,
} from "./reasons.js";
import { NEW_SENDER } from "./relationship.js";

export const PLAYGROUND_FACTS_FLAG = "PLAYGROUND_FACTS_ENABLED";

export function isPlaygroundFactsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return dynamicFlag(env, PLAYGROUND_FACTS_FLAG);
}

/**
 * Most billable model calls one sort can make: 2 answers (one retry of a
 * malformed one) times 2 transport attempts each (facts-extractor.ts), with the
 * SDK's own retries off. The route reserves money for all of them.
 */
export const PLAYGROUND_FACTS_MAX_CALLS = 4;

/**
 * The same with the one extra question a policy from v3.3 on can add (the deadline,
 * kind or alert question, never two for one mail; a single attempt). The route reads the selected version once per sort, reserves
 * for this many calls and tells the sort which it reserved for, so the question
 * is never asked on a reserve that did not include it.
 */
export function playgroundFactsMaxCalls(deadlineQuestion: boolean): number {
  return PLAYGROUND_FACTS_MAX_CALLS + (deadlineQuestion ? 1 : 0);
}

/**
 * The whole sort ends here, running request included. It must stay below the
 * page's own limit (CLASSIFY_TIMEOUT_SECONDS, 40), so the visitor gets an answer.
 */
export const PLAYGROUND_FACTS_TIMEOUT_MS = 30_000;
/** No new attempt starts after this: it would hardly have time to finish. */
const RETRY_DEADLINE_MS = 20_000;

/** The deadline question is not waited for past this: the facts already paid for are shown. */
const REFINE_DEADLINE_MS = 27_000;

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
  /** A follow-up question (a deadline, what an alert says) got no readable answer: the lane rests on less. */
  incomplete?: true;
  /** Only when the lane depends on the sender (playground-sender.ts): the result if the visitor knows them. */
  ifSenderKnown?: { address: string; tier: PolicyDecision["lane"]; reasons: ApiReason[] };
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

export interface PlaygroundFactsResult {
  /** Null when no model gave a usable answer in time. */
  verdict: PlaygroundFactsVerdict | null;
  /** What the model calls cost; null when any call's token count is unknown. */
  costUsd: number | null;
  /** On a visitor's key, why there is no verdict (playground-own-key.ts). */
  failure?: SortFailure;
}

/** Resolves to null when the signal fires. */
function whenAborted(signal: AbortSignal): Promise<null> {
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(null), { once: true });
  });
}

/**
 * A reason with only as much of its deadline as the mail supports: `due` when
 * the sender wrote that hour, `dueDay` (YYYY-MM-DD) and `dueToday` when just the day is known,
 * neither for a time worked out from "minutes left". Its quote is then the
 * words that set the deadline.
 */
function withHonestDue(
  r: PolicyReason,
  facts: FactsV1,
  input: PlaygroundFactsInput,
  now: Date,
  timeZone: string,
): PolicyReason {
  const index = /^asks\[(\d+)\]$/.exec(r.fact ?? "")?.[1];
  const ask = index === undefined ? undefined : facts.asks[Number(index)];
  if (!ask || !r.params.due) return r;
  const clock = mailClock(now, receiptAsLocal(now, timeZone) ?? "");
  const text = { subject: input.subject, body: input.body ?? "" };
  const { due, ...params } = r.params;
  const shown: Record<string, ReasonParamValue> = params;
  const certainty = dueCertainty(ask, clock, text);
  if (certainty === "time") shown.due = due;
  if (certainty === "day") {
    shown.dueDay = localDateKey(new Date(String(due)), timeZone);
    shown.dueToday = shown.dueDay === localDateKey(now, timeZone);
  }
  return { ...r, evidence: ask.dueQuote ?? r.evidence, params: shown };
}

/** Budget refusals propagate. */
export async function judgePlaygroundFacts(
  input: PlaygroundFactsInput,
  options: Pick<ExtractFactsOptions, "complete"> & {
    now?: Date;
    signal?: AbortSignal;
    /** The route reserved for the v3.3 deadline question. Unset: not asked. */
    deadlineQuestion?: boolean;
    /** Sort on the visitor's own key and model instead of Klorn's. */
    visitor?: VisitorModel;
  } = {},
): Promise<PlaygroundFactsResult> {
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
  if (
    isClearMarketing({ labels: [], subject: input.subject }) &&
    !marketingNeedsFacts(base.policyVersion, input, null)
  ) {
    const kind = reason("kind", { fact: "kind", params: { kind: "promotion" } });
    return {
      verdict: {
        ...base,
        tier: "SILENT",
        reasons: [withEvidenceLocation(kind, input.subject)],
        source: "fast-path",
        model: null,
      },
      costUsd: 0,
    };
  }

  const signal = options.signal ?? AbortSignal.timeout(PLAYGROUND_FACTS_TIMEOUT_MS);
  const startedAt = Date.now();
  const complete =
    options.complete ?? (createCompletion as unknown as NonNullable<typeof options.complete>);
  const visitor = options.visitor ? visitorCalls(options.visitor, complete) : null;
  let callsWithoutUsage = 0;
  const extracting = extractFacts(mailInput(input, now, timeZone), {
    // Pinned like the v2 demo: the reserve is priced on this model.
    model: visitor?.options.model ?? JUDGE_MODEL,
    ...(visitor && {
      credentials: visitor.options.credentials,
      giveUpOn: visitor.options.giveUpOn,
    }),
    // Only on a reserve that covers it (the route decides, once per sort).
    refineDue: options.deadlineQuestion === true,
    refineUntil: startedAt + REFINE_DEADLINE_MS,
    // The visitor is waiting, so not behind the background queue.
    priority: "foreground",
    request: { maxRetries: 0, signal },
    abandoned: () => signal.aborted || Date.now() - startedAt > RETRY_DEADLINE_MS,
    complete: async (params, callOptions) => {
      callsWithoutUsage++;
      const answer = await (visitor?.options.complete ?? complete)(params, callOptions);
      if (answer.usage) callsWithoutUsage--;
      return answer;
    },
  });
  const extraction = await Promise.race([extracting, whenAborted(signal)]);
  if (!extraction?.facts) {
    const failure = visitor && { failure: visitor.failure(signal.aborted) };
    return { verdict: null, costUsd: null, ...failure };
  }
  const costUsd = callsWithoutUsage === 0 && extraction.usage ? extraction.usage.costUsd : null;

  const policyInput = {
    facts: extraction.facts,
    relationship: NEW_SENDER,
    automatedSender: extraction.signals.automatedSender,
    asksSomeoneElse: extraction.signals.asksSomeoneElse === true,
    alert: extraction.signals.alert ?? null,
    ...textSigns(input),
    // Pasted text has lost its links; the sender question asks about the address alone.
    htmlLinkHosts: "none" as const,
    senderAuthenticated: null,
    decidedAt: now,
    version: base.policyVersion,
  };
  const { facts } = extraction;
  const honestDue = readsStatedClock(base.policyVersion);
  const decision = laneFromFactsV3(policyInput);
  // "relationship" only restates the made-up new, or answered-for, sender.
  const shownReasons = (reasons: PolicyDecision["reasons"]) =>
    reasons
      .filter((r) => r.code !== "relationship")
      .map((r) => (honestDue ? withHonestDue(r, facts, input, now, timeZone) : r))
      .map((r) => withEvidenceLocation(r, input.subject));
  const question = isPlaygroundSenderQuestionEnabled()
    ? senderQuestionFor(input, policyInput, decision)
    : null;
  return {
    verdict: {
      ...base,
      tier: decision.lane,
      reasons: shownReasons(decision.reasons),
      source: "facts",
      model: extraction.model ?? visitor?.options.model ?? JUDGE_MODEL,
      ...(extraction.followUpUnanswered && { incomplete: true as const }),
      ...(question && {
        ifSenderKnown: { ...question, reasons: shownReasons(question.reasons) },
      }),
    },
    costUsd,
  };
}
