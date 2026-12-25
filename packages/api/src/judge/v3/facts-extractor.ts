/**
 * Facts v1 extractor (docs/design/attention-engine-v3.md §3(1), phase P2).
 *
 * deterministic pre-facts → one LLM call (strict JSON schema; a forced tool on
 * native Anthropic) → parseFactsV1 → evidence check → date window → merge
 * (certain pre-facts win). With no usable answer the result has facts=null
 * and source "none": the keyword fallback belongs to the policy layer
 * (P3 keywordFactsV1), which merges it with the certain pre-facts. A
 * budget refusal (daily cost cap, daily call cap) propagates so the caller can
 * stop: the call is background priority and never draws on the judge reserve.
 *
 * The result says whether the item must be escalated (doc §4): a dropped
 * evidence quote or due date, `ambiguous`, a malformed answer, or no answer.
 */

import type { ChatCompletionCreateParamsNonStreaming } from "openai/resources/chat/completions";
import { parseLlmJson } from "../../llm/llm-json.js";
import { estimateModelCostUsd } from "../../llm/model-fallback.js";
import { type CompletionOptions, createCompletion, JUDGE_MODEL } from "../../llm/openai.js";
import type { ProviderCredentials } from "../../providers/index.js";
import {
  applyDeadline,
  buildDeadlineCheckPrompt,
  DEADLINE_CHECK_SYSTEM,
  deadlineFromAnswer,
  deadlineHaystack,
  mayAskDeadline,
} from "./due-refine.js";
import { type EvidenceCheck, verifyFactsEvidence } from "./evidence.js";
import { FACTS_TOOL_NAME, FACTS_V1_JSON_SCHEMA } from "./facts-json-schema.js";
import { enforceDateWindow, mergeWithPreFacts } from "./facts-merge.js";
import {
  buildFactsPrompt,
  canonicalMailDate,
  type FactsPrompt,
  type FactsPromptInput,
  receiptAsLocal,
  validTimeZone,
} from "./facts-prompt.js";
import { type FactsV1, parseFactsV1 } from "./facts-schema.js";
import { judgeV3LivePolicyVersion } from "./flags.js";
import {
  applyKindAnswer,
  buildKindPrompt,
  KIND_CHECK_SYSTEM,
  type KindQuestion,
  openKindQuestion,
} from "./kind-refine.js";
import { asksDeadline, asksKind } from "./policy.js";
import { deterministicPreFacts, type PreFactSignals, type PreFacts } from "./pre-facts.js";

export type FactsMailInput = FactsPromptInput;

export type EscalateReason = "llm_failed" | "parse_issues" | "evidence_failed" | "ambiguous";

export interface FactsExtraction {
  /** Merged facts v1, or null when no model gave a usable answer. */
  facts: FactsV1 | null;
  /** "none": no LLM facts; policy falls back to keywords + certain pre-facts. */
  source: "llm" | "none";
  /** Deterministic pre-facts (the certain fields win in `facts`). */
  preFacts: Partial<FactsV1>;
  /** Header-derived detector results; no mail text. */
  signals: PreFactSignals;
  /** Model that served the answer (null for "none"). */
  model: string | null;
  /** Provider that served it, from createCompletion's onServed (null if unknown). */
  provider: string | null;
  /** The user's own (BYOK) key served the call. */
  servedByUserKey: boolean;
  /** Tokens and estimated USD cost of the answers behind `facts`: both calls
   * when a malformed answer was retried (0 when the user's key served). Null
   * when there are no facts, even if a malformed answer was paid for: the cost
   * ledger, which records every call, is the full count. For the shadow's
   * cost-per-day metric. */
  usage: FactsUsage | null;
  /** Validator issues and failure notes; no mail text. */
  issues: string[];
  evidenceCheck: EvidenceCheck;
  escalate: boolean;
  escalateReasons: EscalateReason[];
  /** Fields fixed by deterministic pre-facts. */
  certain: PreFacts["certain"];
}

export interface FactsUsage {
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

interface UsageBlock {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  prompt_tokens_details?: {
    cached_tokens?: number | null;
    cache_write_tokens?: number | null;
    cache_write_1h_tokens?: number | null;
  } | null;
}

type Complete = (
  params: ChatCompletionCreateParamsNonStreaming,
  options: CompletionOptions,
) => Promise<{
  model?: string;
  choices: Array<{ message?: { content?: string | null } }>;
  usage?: UsageBlock | null;
}>;

export interface ExtractFactsOptions {
  userId?: string;
  credentials?: ProviderCredentials;
  model?: string;
  /** Injected for tests; defaults to createCompletion. */
  complete?: Complete;
  /** Skip instead of waiting for a pacer/RPM slot (the shadow); throws PacerBusyError. */
  noWait?: boolean;
  /** Draw on the judge's reserved budget: only when the facts call IS the judge (live path). */
  reserved?: boolean;
  /** Default "background". "foreground" only when a person is waiting for this answer. */
  priority?: "foreground" | "background";
  /** Per-request limits, passed to createCompletion. */
  request?: CompletionOptions["request"];
  /** Checked before a retry: true once nobody waits for the answer (live path past its deadline). */
  abandoned?: () => boolean;
  /**
   * The v3.3 deadline question (due-refine.ts) for a person's mail that has
   * no due time. Unset: on exactly when JUDGE_V3_POLICY_VERSION selects v3.3.
   * Set only by callers that fix the version themselves (the benchmark). The
   * facts prompt is the same either way.
   */
  refineDue?: boolean;
  /**
   * The v3.4 kind questions (kind-refine.ts). Unset: on exactly when
   * JUDGE_V3_POLICY_VERSION selects v3.4. A mail gets at most one extra call:
   * when its kind is asked, its deadline is not.
   */
  refineKind?: boolean;
}

/** Transport attempts per answer. */
const FACTS_LLM_ATTEMPTS = 2;
/**
 * Extra answers asked for after a malformed one (not JSON, or not a fact set).
 * Temperature 0 does not make the break always repeat: Haiku's forced-tool
 * output sometimes leaks a tool tag or stops after `asks`, and the same request
 * sent again usually parses (eval 2026-11-11). A well-formed answer is never
 * retried.
 */
const MALFORMED_ANSWER_RETRIES = 1;
/** Output budget: a full fact set is a few hundred tokens; leave headroom. */
const FACTS_MAX_TOKENS = 1500;
/** A longer answer is degenerate (and parseLlmJson is slow on huge whitespace runs). */
export const MAX_ANSWER_CHARS = 20_000;
const MAX_FAILURE_NOTE_CHARS = 160;

/** Errors that mean "stop now", not "try again": budget refusals and a busy pacer under noWait. */
const BUDGET_STOP_ERRORS = new Set([
  "DailyCostCapExceededError",
  "UserRateLimitedError",
  "PacerBusyError",
]);
/** Errors a second attempt cannot fix: the provider chain already failed over. */
const NO_RETRY_ERRORS = new Set(["AllProvidersExhaustedError"]);

export function factsModel(): string {
  return process.env.JUDGE_V3_FACTS_MODEL?.trim() || JUDGE_MODEL;
}

/** Error name and HTTP status only: provider messages can echo request text. */
function failureNote(attempt: number, err: unknown): string {
  const name = err instanceof Error ? err.name : "Error";
  const status = (err as { status?: unknown } | null)?.status;
  const suffix = typeof status === "number" ? ` ${status}` : "";
  return `attempt ${attempt}: ${name}${suffix}`.slice(0, MAX_FAILURE_NOTE_CHARS);
}

interface ModelAnswer {
  raw: string;
  model: string | null;
  provider: string | null;
  byUserKey: boolean;
  usage: FactsUsage | null;
}

function usageOf(block: UsageBlock | null | undefined, model: string | null, byUserKey: boolean) {
  if (!block) return null;
  const promptTokens = block.prompt_tokens ?? 0;
  const completionTokens = block.completion_tokens ?? 0;
  const details = block.prompt_tokens_details ?? {};
  const costUsd =
    byUserKey || !model
      ? 0
      : estimateModelCostUsd(model, promptTokens, completionTokens, {
          readTokens: details.cached_tokens ?? 0,
          writeTokens: details.cache_write_tokens ?? 0,
          write1hTokens: details.cache_write_1h_tokens ?? 0,
        });
  return { promptTokens, completionTokens, costUsd };
}

function requestParams(prompt: FactsPrompt, model: string): ChatCompletionCreateParamsNonStreaming {
  return {
    model,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: FACTS_TOOL_NAME,
        schema: FACTS_V1_JSON_SCHEMA as unknown as Record<string, unknown>,
        strict: true,
      },
    },
    temperature: 0,
    max_tokens: FACTS_MAX_TOKENS,
  };
}

async function callModel(prompt: FactsPrompt, options: ExtractFactsOptions): Promise<ModelAnswer> {
  return completeWith(requestParams(prompt, options.model ?? factsModel()), options);
}

/** One model call under the caller's options (priority, limits, budget, key). */
async function completeWith(
  params: ChatCompletionCreateParamsNonStreaming,
  options: ExtractFactsOptions,
): Promise<ModelAnswer> {
  const complete = options.complete ?? (createCompletion as unknown as Complete);
  let served: { provider: string; model: string; ownedByUser: boolean } | undefined;
  const response = await complete(params, {
    // Background, never the judge reserve: it stops at (cap - reserve) so
    // new-mail v2 judging keeps its slice. Background even without a userId,
    // so it goes through the pacer unless the caller says a person is waiting.
    priority: options.priority ?? "background",
    ...(options.request ? { request: options.request } : {}),
    ...(options.userId ? { userId: options.userId } : {}),
    // Passed through, never claimed here: only the live path (live-facts.ts)
    // may ask for the judge's reserve.
    ...(options.userId && options.reserved ? { reserved: options.reserved } : {}),
    ...(options.credentials ? { credentials: options.credentials } : {}),
    ...(options.noWait ? { noWait: true } : {}),
    onServed: (s) => {
      served = s;
    },
  });
  const raw = response.choices[0]?.message?.content;
  if (!raw) throw new Error("empty completion content");
  const s = served as { provider: string; model: string; ownedByUser: boolean } | undefined;
  const model = s?.model ?? response.model ?? null;
  const byUserKey = s?.ownedByUser ?? false;
  return {
    raw,
    model,
    provider: s?.provider ?? null,
    byUserKey,
    usage: usageOf(response.usage, model, byUserKey),
  };
}

/** One answer, or null after the transport attempts. Budget stops propagate. */
async function fetchAnswer(
  prompt: FactsPrompt,
  options: ExtractFactsOptions,
  failures: string[],
): Promise<ModelAnswer | null> {
  for (let attempt = 1; attempt <= FACTS_LLM_ATTEMPTS; attempt++) {
    // No second (reserved) call for an answer nobody is waiting for.
    if (attempt > 1 && options.abandoned?.()) return null;
    try {
      return await callModel(prompt, options);
    } catch (err) {
      if (err instanceof Error && BUDGET_STOP_ERRORS.has(err.name)) throw err;
      failures.push(failureNote(attempt, err));
      if (err instanceof Error && NO_RETRY_ERRORS.has(err.name)) return null;
    }
  }
  return null;
}

function parseAnswer(raw: string, failures: string[]): ReturnType<typeof parseFactsV1> | null {
  if (raw.length > MAX_ANSWER_CHARS) {
    failures.push(`answer too long (${raw.length} chars)`);
    return null;
  }
  let json: unknown;
  try {
    json = parseLlmJson(raw);
  } catch {
    failures.push("answer is not JSON");
    return null;
  }
  const parsed = parseFactsV1(json);
  if (!parsed.facts) {
    failures.push(parsed.issues.join("; ").slice(0, MAX_FAILURE_NOTE_CHARS));
    return null;
  }
  return parsed;
}

function addUsage(a: FactsUsage | null, b: FactsUsage | null): FactsUsage | null {
  if (!a || !b) return a ?? b;
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    costUsd: a.costUsd + b.costUsd,
  };
}

interface ParsedAnswer {
  answer: ModelAnswer;
  parsed: ReturnType<typeof parseFactsV1> & { facts: FactsV1 };
}

/**
 * A parsed fact set, or null. A malformed answer is asked for again
 * (MALFORMED_ANSWER_RETRIES) with the same request; `usage` then covers every
 * answer received, like the cost ledger, which records each call.
 */
async function fetchParsedAnswer(
  prompt: FactsPrompt,
  options: ExtractFactsOptions,
  failures: string[],
): Promise<ParsedAnswer | null> {
  let usage: FactsUsage | null = null;
  for (let retry = 0; retry <= MALFORMED_ANSWER_RETRIES; retry++) {
    if (retry > 0 && options.abandoned?.()) return null;
    const answer = await fetchAnswer(prompt, options, failures);
    if (!answer) return null;
    usage = addUsage(usage, answer.usage);
    const parsed = parseAnswer(answer.raw, failures);
    if (parsed?.facts)
      return { answer: { ...answer, usage }, parsed: { ...parsed, facts: parsed.facts } };
  }
  return null;
}

function noFacts(pre: PreFacts, issues: string[]): FactsExtraction {
  return {
    facts: null,
    source: "none",
    preFacts: pre.facts,
    signals: pre.signals,
    model: null,
    provider: null,
    servedByUserKey: false,
    usage: null,
    issues,
    evidenceCheck: { checked: 0, dropped: [] },
    escalate: true,
    escalateReasons: ["llm_failed"],
    certain: pre.certain,
  };
}

function finish(
  facts: FactsV1,
  answer: ModelAnswer,
  pre: PreFacts,
  issues: string[],
  check: EvidenceCheck,
): FactsExtraction {
  const escalateReasons: EscalateReason[] = [];
  if (issues.length > 0) escalateReasons.push("parse_issues");
  if (check.dropped.length > 0) escalateReasons.push("evidence_failed");
  if (facts.ambiguous) escalateReasons.push("ambiguous");
  return {
    facts,
    source: "llm",
    preFacts: pre.facts,
    signals: pre.signals,
    model: answer.model,
    provider: answer.provider,
    servedByUserKey: answer.byUserKey,
    usage: answer.usage,
    issues,
    evidenceCheck: check,
    escalate: escalateReasons.length > 0,
    escalateReasons,
    certain: pre.certain,
  };
}

export async function extractFacts(
  input: FactsMailInput,
  options: ExtractFactsOptions = {},
): Promise<FactsExtraction> {
  const pre = deterministicPreFacts(input);
  const prompt = buildFactsPrompt(input, pre);
  const failures: string[] = [];
  const result = await fetchParsedAnswer(prompt, options, failures);
  if (!result) return noFacts(pre, failures);
  const { answer, parsed } = result;

  const verified = verifyFactsEvidence(parsed.facts, prompt.haystack);
  const dated = enforceDateWindow(verified.facts, input.receivedAt);
  const merged = mergeWithPreFacts(dated.facts, pre);
  const issues = [...parsed.issues, ...dated.issues];
  // One place decides: selecting policy v3.3 always means the measured thing,
  // whichever path extracts (new mail, live judge, sampled shadow, playground).
  const version = judgeV3LivePolicyVersion();
  const refine = options.refineDue ?? asksDeadline(version);
  if (!refine) return finish(merged, answer, pre, issues, verified.check);
  const automated = pre.signals.automatedSender || pre.signals.autoSubmitted;
  const question =
    (options.refineKind ?? asksKind(version))
      ? openKindQuestion(merged, mailText(input), automated)
      : null;
  const refined = question
    ? await refineKind(merged, question, input, options)
    : await refineDue(merged, input, options);
  const paid = { ...answer, usage: addUsage(answer.usage, refined.usage) };
  return finish(refined.facts, paid, pre, issues, verified.check);
}

/**
 * v3.3 (due-refine.ts): one separate question for mail that has no due time
 * and could interrupt. Never throws and never loses the facts already paid
 * for: a busy pacer, a spent budget, a failed or unsure answer all leave the
 * facts as they are. Returns the usage of the extra call so the caller counts
 * it.
 */
async function refineDue(
  facts: FactsV1,
  input: FactsMailInput,
  options: ExtractFactsOptions,
): Promise<{ facts: FactsV1; usage: FactsUsage | null }> {
  const unchanged = { facts, usage: null };
  if (!mayAskDeadline(facts, input.receivedAt, input.senderAuthenticated)) return unchanged;
  if (options.abandoned?.()) return unchanged;
  const mail = mailText(input);
  const tz = validTimeZone(input.userTimeZone);
  const receivedLocal =
    canonicalMailDate(input.dateHeader, input.receivedAt) ??
    receiptAsLocal(input.receivedAt, tz) ??
    input.receivedAt.toISOString();
  try {
    const answer = await completeWith(
      {
        model: options.model ?? factsModel(),
        messages: [
          { role: "system", content: DEADLINE_CHECK_SYSTEM },
          { role: "user", content: buildDeadlineCheckPrompt({ ...mail, receivedLocal }) },
        ],
        response_format: { type: "json_object" },
        temperature: 0,
        max_tokens: 200,
      },
      options,
    );
    if (answer.raw.length > MAX_ANSWER_CHARS) return { facts, usage: answer.usage };
    const deadline = deadlineFromAnswer(
      parseLlmJson(answer.raw) as { minutes?: unknown; evidence?: unknown },
      deadlineHaystack(mail),
    );
    return {
      facts: deadline ? applyDeadline(facts, input.receivedAt, deadline) : facts,
      usage: answer.usage,
    };
  } catch {
    return unchanged;
  }
}

function mailText(input: FactsMailInput) {
  return { from: input.from ?? "", subject: input.subject ?? "", body: input.body ?? "" };
}

/** v3.4 (kind-refine.ts). Same promises as refineDue: never throws, never loses the facts. */
async function refineKind(
  facts: FactsV1,
  question: KindQuestion,
  input: FactsMailInput,
  options: ExtractFactsOptions,
): Promise<{ facts: FactsV1; usage: FactsUsage | null }> {
  if (options.abandoned?.()) return { facts, usage: null };
  let usage: FactsUsage | null = null;
  try {
    const answer = await completeWith(
      {
        model: options.model ?? factsModel(),
        messages: [
          { role: "system", content: KIND_CHECK_SYSTEM },
          { role: "user", content: buildKindPrompt(question, mailText(input)) },
        ],
        response_format: { type: "json_object" },
        temperature: 0,
        max_tokens: 100,
      },
      options,
    );
    // Kept outside the parse, so an unreadable answer is still paid for.
    usage = answer.usage;
    if (answer.raw.length > MAX_ANSWER_CHARS) return { facts, usage };
    const parsed = parseLlmJson(answer.raw) as { kind?: unknown; sure?: unknown };
    return { facts: applyKindAnswer(facts, question, parsed ?? {}), usage };
  } catch {
    return { facts, usage };
  }
}
