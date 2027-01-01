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
import { endIfBrokenOff } from "../../handover/stop-signal.js";
import { parseLlmJson } from "../../llm/llm-json.js";
import { estimateModelCostUsd } from "../../llm/model-fallback.js";
import { type CompletionOptions, createCompletion, JUDGE_MODEL } from "../../llm/openai.js";
import { parseAddress, splitAddressList } from "../../mail/email-address.js";
import type { ProviderCredentials } from "../../providers/index.js";
import { alertStateFrom, buildAlertPrompt, opensAlertQuestion } from "./alert-refine.js";
import { type MailClock, mailClock, withStatedClocks } from "./due-clock.js";
import {
  applyDeadline,
  asksSomeoneElse,
  buildDeadlineCheckPrompt,
  DEADLINE_CHECK_SYSTEM,
  type DeadlineQuestion,
  deadlineFromAnswer,
  deadlineHaystack,
  deadlineQuestionFor,
} from "./due-refine.js";
import { type EvidenceCheck, evidenceStatesTimeWider, verifyFactsEvidence } from "./evidence.js";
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
import { asksAlert, asksDeadline, asksKind, readsStatedClock, readsWider } from "./policy.js";
import {
  deterministicPreFacts,
  MAX_RECIPIENT_HEADER_CHARS,
  type PreFactSignals,
  type PreFacts,
} from "./pre-facts.js";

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
  /** An extra question was due, and got no readable answer in time: the facts are as first read. */
  followUpUnanswered?: true;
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
  /** An error a second attempt cannot fix, besides the ones known here (a visitor's refused key). */
  giveUpOn?: (err: unknown) => boolean;
  /**
   * The v3.3 deadline question (due-refine.ts) for a person's mail that has
   * no due time. Unset: on exactly when JUDGE_V3_POLICY_VERSION selects v3.3.
   * Set only by callers that fix the version themselves (the benchmark). The
   * facts prompt is the same either way.
   */
  refineDue?: boolean;
  /**
   * The v3.4 kind questions (kind-refine.ts). Unset: on exactly when
   * JUDGE_V3_POLICY_VERSION selects v3.4 or later. A mail gets at most one extra call:
   * when its kind is asked, its deadline is not.
   */
  refineKind?: boolean;
  /** Sees the raw answer to that extra question. For the benchmark: it explains a lane. */
  onShortAnswer?: (raw: string) => void;
  /**
   * Epoch ms after which nobody can wait for that question any more: it is not
   * started, or its answer is not awaited, and the facts already paid for are
   * returned as they are. Unset: it is waited for.
   */
  refineUntil?: number;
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

/** The model answered nothing, but the call was paid for. */
class EmptyAnswerError extends Error {
  constructor(readonly usage: FactsUsage | null) {
    super("empty completion content");
  }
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
  const s = served as { provider: string; model: string; ownedByUser: boolean } | undefined;
  const model = s?.model ?? response.model ?? null;
  const byUserKey = s?.ownedByUser ?? false;
  const usage = usageOf(response.usage, model, byUserKey);
  if (!raw) throw new EmptyAnswerError(usage);
  return { raw, model, provider: s?.provider ?? null, byUserKey, usage };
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
      endIfBrokenOff();
      if (err instanceof Error && BUDGET_STOP_ERRORS.has(err.name)) throw err;
      failures.push(failureNote(attempt, err));
      if (err instanceof Error && NO_RETRY_ERRORS.has(err.name)) return null;
      if (options.giveUpOn?.(err)) return null;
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
  // `dueQuote` is written by code alone (applyDeadline), never taken from an answer.
  const asks = parsed.facts.asks.map(({ dueQuote: _, ...ask }) => ask);
  return { ...parsed, facts: { ...parsed.facts, asks } };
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
  unanswered?: true,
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
    ...(unanswered && { followUpUnanswered: unanswered }),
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

  // One place decides: selecting policy v3.3 or later always means the measured thing,
  // whichever path extracts (new mail, live judge, sampled shadow, playground).
  const version = judgeV3LivePolicyVersion();
  const verified = verifyFactsEvidence(
    parsed.facts,
    prompt.haystack,
    readsWider(version) ? evidenceStatesTimeWider : undefined,
  );
  const dated = enforceDateWindow(verified.facts, input.receivedAt);
  const clock = readsStatedClock(version) ? clockOf(input) : null;
  const merged = mergeWithPreFacts(withStatedClocks(dated.facts, clock, mailText(input)), pre);
  const issues = [...parsed.issues, ...dated.issues];
  const refine = options.refineDue ?? asksDeadline(version);
  if (!refine) return finish(merged, answer, pre, issues, verified.check);
  const automated = pre.signals.automatedSender || pre.signals.autoSubmitted;
  const context = { senderAuthenticated: input.senderAuthenticated, spam: pre.signals.spam };
  const alerts = asksAlert(version) && options.refineKind !== false;
  if (alerts && opensAlertQuestion(merged, context)) {
    const { said, usage, unanswered } = await askShort(
      merged,
      buildAlertPrompt(mailText(input)),
      options,
    );
    const alert = said && alertStateFrom(said);
    const signals = alert ? { ...pre.signals, alert } : pre.signals;
    const paid = { ...answer, usage: addUsage(answer.usage, usage) };
    return finish(merged, paid, { ...pre, signals }, issues, verified.check, unanswered);
  }
  const question =
    (options.refineKind ?? asksKind(version))
      ? openKindQuestion(merged, mailText(input), {
          automatedSender: automated,
          senderAuthenticated: input.senderAuthenticated,
          spam: pre.signals.spam,
        })
      : null;
  const refined = question
    ? await refineKind(merged, question, input, options)
    : await refineDue(merged, input, pre, options);
  const paid = { ...answer, usage: addUsage(answer.usage, refined.usage) };
  const signals = refined.asksSomeoneElse
    ? { ...pre.signals, asksSomeoneElse: true as const }
    : pre.signals;
  const { unanswered } = refined;
  return finish(refined.facts, paid, { ...pre, signals }, issues, verified.check, unanswered);
}

interface Refined {
  facts: FactsV1;
  usage: FactsUsage | null;
  asksSomeoneElse?: boolean;
  /** A question was asked, or was due, and gave nothing readable. */
  unanswered?: true;
  /** The parsed answer to a question that leaves the facts alone (askShort). */
  said?: Record<string, unknown> | null;
}

/**
 * v3.3 (due-refine.ts): one separate question for mail that could interrupt but
 * has no due time, or whose user is only copied. Never throws and never loses
 * the facts already paid for: a busy pacer, a spent budget, a failed, late or
 * unsure answer all leave the facts as they are. Returns the usage of every
 * answer received, readable or not, so the caller counts it.
 */
async function refineDue(
  facts: FactsV1,
  input: FactsMailInput,
  pre: PreFacts,
  options: ExtractFactsOptions,
): Promise<Refined> {
  const unchanged: Refined = { facts, usage: null };
  const { senderAuthenticated } = input;
  const question = deadlineQuestionFor(facts, input.receivedAt, {
    senderAuthenticated,
    spam: pre.signals.spam,
  });
  if (!question) return unchanged;
  return askSafely(facts, options, () => askDeadline(facts, input, question, options));
}

/**
 * Runs one extra question under the promises above: not started once nobody
 * waits, not awaited past `refineUntil`, and any failure leaves the facts.
 */
async function askSafely(
  facts: FactsV1,
  options: ExtractFactsOptions,
  ask: () => Promise<Refined>,
): Promise<Refined> {
  const unchanged: Refined = { facts, usage: null, unanswered: true };
  if (options.abandoned?.()) return unchanged;
  const msLeft = options.refineUntil === undefined ? null : options.refineUntil - Date.now();
  if (msLeft !== null && msLeft <= 0) return unchanged;
  const asking = ask().catch((err: unknown): Refined => {
    endIfBrokenOff();
    return {
      facts,
      unanswered: true,
      usage: err instanceof EmptyAnswerError ? err.usage : null,
    };
  });
  return msLeft === null ? asking : withinTime(asking, msLeft, unchanged);
}

/** `work`, or `late` once `ms` have passed. The work itself goes on, so its cost is still recorded. */
async function withinTime<T>(work: Promise<T>, ms: number, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(late), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The copied user as the headers show them: their Cc entry, else their address. */
function copiedUser(input: FactsMailInput): string {
  const mine = input.userAddresses.map((a) => a.trim().toLowerCase()).filter(Boolean);
  const entries = splitAddressList((input.cc ?? "").slice(0, MAX_RECIPIENT_HEADER_CHARS));
  const entry = entries.find((e) => mine.includes(parseAddress(e).toLowerCase()));
  return entry?.trim() ?? mine[0] ?? "";
}

/** The receipt in the offset the mail's times are read in: its Date header's, else the user's. */
function receivedLocalOf(input: FactsMailInput): string {
  return (
    canonicalMailDate(input.dateHeader, input.receivedAt) ??
    receiptAsLocal(input.receivedAt, validTimeZone(input.userTimeZone)) ??
    (Number.isNaN(input.receivedAt.getTime()) ? "" : input.receivedAt.toISOString())
  );
}

/**
 * The offset to read the mail's clock times in, or null. Many mail systems stamp
 * their Date header in UTC, which says nothing about the hour a person means.
 */
function clockOf(input: FactsMailInput): MailClock | null {
  const clock = mailClock(input.receivedAt, receivedLocalOf(input));
  if (clock?.offset !== "+00:00") return clock;
  const local = receiptAsLocal(input.receivedAt, validTimeZone(input.userTimeZone));
  return local === null || /(?:Z|\+00:00)$/.test(local) ? clock : null;
}

async function askDeadline(
  facts: FactsV1,
  input: FactsMailInput,
  question: DeadlineQuestion,
  options: ExtractFactsOptions,
): Promise<Refined> {
  const mail = mailText(input);
  const receivedLocal = receivedLocalOf(input);
  const recipient = facts.addressedTo === "me_cc" ? copiedUser(input) : null;
  const copied = recipient === null ? {} : { copied: { to: input.to ?? "", recipient } };
  const answer = await completeWith(
    {
      model: options.model ?? factsModel(),
      messages: [
        { role: "system", content: DEADLINE_CHECK_SYSTEM },
        { role: "user", content: buildDeadlineCheckPrompt({ ...mail, receivedLocal, ...copied }) },
      ],
      response_format: { type: "json_object" },
      temperature: 0,
      max_tokens: 200,
    },
    options,
  );
  const paid: Refined = { facts, usage: answer.usage };
  options.onShortAnswer?.(answer.raw);
  const parsed = parseShortAnswer(answer.raw);
  if (!parsed) return { ...paid, unanswered: true };
  const haystack = deadlineHaystack(mail);
  const wider = readsWider(judgeV3LivePolicyVersion());
  // The address without its domain: "lumibook.example" names a company, not the user.
  const ownNames = recipient === null ? [] : [recipient.replace(/@[^\s>]*/g, " ")];
  if (recipient !== null && asksSomeoneElse(parsed, haystack, ownNames, input.to ?? "", wider)) {
    return { ...paid, asksSomeoneElse: true };
  }
  const deadline =
    question === "deadline"
      ? deadlineFromAnswer(parsed, haystack, wider ? { receivedLocal } : undefined)
      : null;
  if (!deadline) return paid;
  const dated = applyDeadline(facts, input.receivedAt, deadline);
  const clock = readsStatedClock(judgeV3LivePolicyVersion()) ? clockOf(input) : null;
  return { ...paid, facts: withStatedClocks(dated, clock, mail) };
}

function parseShortAnswer(raw: string): Record<string, unknown> | null {
  if (raw.length > MAX_ANSWER_CHARS) return null;
  try {
    const parsed: unknown = parseLlmJson(raw);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** One short question whose answer goes beside the facts, under askSafely's promises. */
function askShort(facts: FactsV1, prompt: string, options: ExtractFactsOptions): Promise<Refined> {
  return askSafely(facts, options, async () => {
    const answer = await completeWith(
      {
        model: options.model ?? factsModel(),
        messages: [
          { role: "system", content: KIND_CHECK_SYSTEM },
          { role: "user", content: prompt },
        ],
        response_format: { type: "json_object" },
        temperature: 0,
        max_tokens: 100,
      },
      options,
    );
    options.onShortAnswer?.(answer.raw);
    const said = parseShortAnswer(answer.raw);
    return { facts, usage: answer.usage, said, ...(!said && { unanswered: true as const }) };
  });
}

function mailText(input: FactsMailInput) {
  return { from: input.from ?? "", subject: input.subject ?? "", body: input.body ?? "" };
}

/** v3.4 (kind-refine.ts), under the same promises as the deadline question. */
async function refineKind(
  facts: FactsV1,
  question: KindQuestion,
  input: FactsMailInput,
  options: ExtractFactsOptions,
): Promise<Refined> {
  const { said, ...rest } = await askShort(
    facts,
    buildKindPrompt(question, mailText(input)),
    options,
  );
  return { ...rest, facts: said ? applyKindAnswer(facts, question, said) : facts };
}
