/**
 * LLM usage ledger — ground-truth token accounting.
 *
 * The cost gates (cost-guard.ts) PRE-BILL an estimated cost before every
 * call; until now the ACTUAL usage returned by providers was never recorded
 * anywhere, so real cost per call/user/day was unknowable and the estimates
 * could drift arbitrarily far from reality.
 *
 * This module writes one LlmUsageLog row per successful provider call. The
 * chokepoints are createCompletion / createVisionCompletion in openai.ts,
 * which pass the provider+model that ACTUALLY served the request after
 * failover (the loop may swap both), the real token counts, and the
 * pre-bill estimate so drift is measurable.
 *
 * Writes are fire-and-forget: a ledger failure must never fail or slow the
 * user-facing call. Cost-gate semantics are untouched — estimates still
 * gate; this table never gates anything.
 */

import { LLM_USAGE_LOG_DISABLED, llmUnitEconomicsEnabled } from "../config.js";
import { estimateModelCostUsd, promptCacheUsageOf } from "../llm/model-fallback.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
// NOTE: db.js (Prisma) is imported LAZILY inside the async functions below.
// openai.ts imports this module statically, and a static db.js import here
// would run Prisma's .env autoload BEFORE providers/index.js initializes —
// injecting real API keys into unit tests and flipping them from offline to
// live-LLM on any machine with a local .env. cents.ts exists for the same
// reason (usdToCents without the cost-guard → db.js chain).
import { type BillingPlan, billingPlanForUser } from "./billing-plan.js";
import { usdToFractionalCents } from "./cents.js";

export type LlmCallSource = "foreground" | "background";

/** Shape of the `usage` block on OpenAI-compatible non-streaming responses. */
export interface ProviderUsage {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  /**
   * Cache-hit detail (OpenAI automatic prompt caching, Gemini implicit
   * caching via the gemini-native mapping, Anthropic cache reads via the
   * anthropic-native mapping). Absent = the provider doesn't cache or
   * doesn't say — recorded as 0, never estimated.
   */
  prompt_tokens_details?: {
    cached_tokens?: number | null;
    /**
     * Prompt tokens written to the cache (Anthropic reports these separately
     * and bills them above base input; the anthropic-native mapping fills it).
     */
    cache_write_tokens?: number | null;
    /** Of cache_write_tokens, those written with the 1-hour TTL (2x input). */
    cache_write_1h_tokens?: number | null;
  } | null;
}

export interface RecordLlmUsageInput {
  /** null = system-initiated call (no user accounting) */
  userId: string | null;
  /** Provider that actually served the request (post-failover) */
  provider: string;
  /** Model that actually served the request (post-failover) */
  model: string;
  source: LlmCallSource;
  /** What the pre-bill gate charged for this call, in USD cents */
  estimatedCostCents: number;
  /**
   * Raw usage from the provider response. Pass null/undefined when the
   * provider returned none (e.g. streaming) — the row is still recorded
   * with usageMissing=true so coverage gaps stay visible.
   */
  usage: ProviderUsage | null | undefined;
  /** Module that made the call (llm/llm-caller.ts); null/absent = unknown. */
  feature?: string | null;
  /** Served on the user's own provider key (BYOK): not Klorn's spend. */
  ownedByUser?: boolean;
}

/**
 * A feature label is a module path ("mail/email-summarize"). Anything else is
 * dropped to null so free text can never reach the column or the report keys.
 */
const FEATURE_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,79}$/;

function cleanFeature(feature: string | null | undefined): string | null {
  return feature && FEATURE_PATTERN.test(feature) && !feature.includes("..") ? feature : null;
}

/** Micro-cents per US dollar (1¢ = 10,000 micro-cents, the GlobalCostLedger unit). */
const MICRO_CENTS_PER_USD = 1_000_000;

/**
 * What a call actually cost, from its token counts, in micro-cents. Cache
 * reads and writes are priced at their own rates. 0 when usage is missing.
 */
function actualCostMicroCents(model: string, usage: ProviderUsage | null): number {
  if (!usage) return 0;
  const usd = estimateModelCostUsd(
    model,
    usage.prompt_tokens ?? 0,
    usage.completion_tokens ?? 0,
    promptCacheUsageOf(usage),
  );
  return Math.max(0, Math.round(usd * MICRO_CENTS_PER_USD));
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SUMMARY_DAYS = 7;

/**
 * Nominal token counts for the pre-bill floor. The old pre-bill called
 * estimateModelCostUsd(model, 0, 0), which is token-linear and therefore
 * ALWAYS 0¢ — the daily caps never accumulated through the gate at all
 * (found while building this ledger). A typical classification/chat call
 * runs ~2k prompt / ~0.5k completion tokens; pre-billing that floor makes
 * a runaway loop of paid-model calls trip the cap, and the post-call
 * true-up (trueUpCostLedgers) settles the difference against actuals.
 */
const PREBILL_NOMINAL_PROMPT_TOKENS = 2000;
const PREBILL_NOMINAL_COMPLETION_TOKENS = 500;

/**
 * Pre-bill estimate for `model` — the single source of truth used both by
 * enforceCostGates() in openai.ts (what the gate charges) and by the ledger
 * row (what we record), so the two can never diverge.
 *
 * Returns FRACTIONAL cents (0.01¢ precision): a flash classification
 * pre-bills its true ~0.19¢, not a 1¢ floor that would trip the $10 global
 * ceiling at ~1,000 classifications/day. Model-aware pricing means a
 * sonnet-class call pre-bills >= 1¢ on its own.
 */
export function estimatePrebillCents(model: string): number {
  return usdToFractionalCents(
    estimateModelCostUsd(model, PREBILL_NOMINAL_PROMPT_TOKENS, PREBILL_NOMINAL_COMPLETION_TOKENS),
  );
}

/** UTF-8 bytes per token: about three, in English and in Korean alike. */
const BYTES_PER_TOKEN = 3;
/** An attached picture or page, whatever its size in base64. */
const TOKENS_PER_ATTACHMENT = 5000;

/**
 * The most a call can cost, before it is made: its whole text, and every output
 * token it may use. For a dear model one request can be a tenth of a week, so
 * openai.ts holds this against what is left of the week instead of finding out
 * afterwards.
 */
export function estimateCallCents(
  model: string,
  call: { text: string; maxOutputTokens: number },
): number {
  let attachments = 0;
  const text = call.text.replace(/data:[a-z0-9.+/-]+;[^"\\]*/gi, () => {
    attachments += 1;
    return "";
  });
  const prompt = Math.ceil(Buffer.byteLength(text) / BYTES_PER_TOKEN);
  return usdToFractionalCents(
    estimateModelCostUsd(model, prompt + attachments * TOKENS_PER_ATTACHMENT, call.maxOutputTokens),
  );
}

/**
 * Post-call settlement: once a response carries real token counts, charge
 * the cost ledgers the difference between the actual model cost and what
 * the gate pre-billed. Only positive deltas are charged — the ledgers are
 * a protective cap, so when the pre-bill overshot we deliberately keep the
 * conservative (higher) figure rather than refunding.
 *
 * BYOK: when `servedByUserKey` is set, the call ran on the user's OWN provider
 * key — Klorn spent nothing, so neither the per-user cap nor the shared global
 * ceiling is charged. The gate already skipped the pre-bill for these (so
 * `prebilledCents` is 0); a genuine env-key fallthrough has servedByUserKey
 * false and is charged the full actual cost here.
 *
 * Never throws; failures are captured and swallowed (same contract as
 * recordLlmUsage).
 */
export async function trueUpCostLedgers(input: {
  userId: string | null;
  model: string;
  prebilledCents: number;
  usage: ProviderUsage | null | undefined;
  servedByUserKey?: boolean;
}): Promise<void> {
  try {
    // Served on the user's own key → Klorn's ledgers stay untouched.
    if (input.servedByUserKey) return;
    const promptTokens = input.usage?.prompt_tokens ?? null;
    const completionTokens = input.usage?.completion_tokens ?? null;
    if (promptTokens == null && completionTokens == null) return;

    const actualCents = usdToFractionalCents(
      estimateModelCostUsd(
        input.model,
        promptTokens ?? 0,
        completionTokens ?? 0,
        promptCacheUsageOf(input.usage),
      ),
    );
    // Both sides are fractional cents now — no 1¢ floor on either, so the
    // delta settles at 0.01¢ precision.
    const deltaCents = actualCents - Math.max(0, input.prebilledCents);
    if (deltaCents <= 0) return;

    const { recordCostUsage, recordGlobalCostUsage } = await import("./cost-guard.js");
    if (input.userId) {
      // Await so the atomic delta lands (and this try/catch owns any failure).
      // The call already completed, so an over-cap true-up can't be gated here
      // (you can't un-spend); surface it for observability — the next pre-bill's
      // checkCostGate is what actually blocks further calls.
      const usage = await recordCostUsage(input.userId, deltaCents, input.model);
      if (usage?.overCap) {
        console.warn(
          `[llm-usage] true-up pushed user ${input.userId} past the daily cost cap (now ${usage.totalCents}¢)`,
        );
      }
    }
    await recordGlobalCostUsage(deltaCents);
  } catch (err) {
    // Fire-and-forget settlement: a failure here silently drops a real charge
    // (env-fallthrough cost that should land on the cap/ceiling), so signal it
    // — captureDbFailure alone is invisible without a Sentry DSN.
    logDbFailure("[llm-usage] cost true-up failed (model in Sentry extra)", err);
    // `llmModel`, not `model`: the failure's own `model` fact (the Prisma model) would overwrite it.
    captureDbFailure("[llm-usage] cost true-up failed (model in Sentry extra)", err, {
      tags: { component: "llm-usage" },
      extra: { llmModel: input.model, phase: "true-up" },
    });
  }
}

/**
 * The caller's billing plan for the unit-economics report, only while
 * LLM_UNIT_ECONOMICS_ENABLED is on (off: no extra read, the column stays null).
 * A failed lookup records null rather than losing the usage row.
 */
async function billingPlanAtCall(userId: string | null): Promise<BillingPlan | null> {
  if (!userId || !llmUnitEconomicsEnabled()) return null;
  try {
    return await billingPlanForUser(userId);
  } catch (err) {
    logDbFailure("[llm-usage] billing plan lookup failed; row recorded without a plan", err);
    return null;
  }
}

/**
 * Record one successful LLM call to the ground-truth ledger.
 *
 * NEVER throws and never blocks the caller meaningfully — callers invoke it
 * as `void recordLlmUsage(...)`. Failures are captured to Sentry and
 * swallowed.
 */
export async function recordLlmUsage(input: RecordLlmUsageInput): Promise<void> {
  if (LLM_USAGE_LOG_DISABLED) return;
  try {
    const usage = input.usage ?? null;
    const usageMissing =
      usage === null ||
      (usage.prompt_tokens == null &&
        usage.completion_tokens == null &&
        usage.total_tokens == null);
    const promptTokens = usage?.prompt_tokens ?? 0;
    const cachedPromptTokens = usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const completionTokens = usage?.completion_tokens ?? 0;
    const totalTokens = usage?.total_tokens ?? promptTokens + completionTokens;

    const billingPlan = await billingPlanAtCall(input.userId);
    const { prisma } = await import("../db.js");
    await prisma.llmUsageLog.create({
      data: {
        userId: input.userId,
        provider: input.provider,
        model: input.model,
        source: input.source,
        estimatedCostCents: Math.max(0, Math.round(input.estimatedCostCents)),
        costMicroCents: actualCostMicroCents(input.model, usage),
        feature: cleanFeature(input.feature),
        ownedByUser: input.ownedByUser === true,
        billingPlan,
        promptTokens,
        cachedPromptTokens,
        completionTokens,
        totalTokens,
        usageMissing,
      },
    });
  } catch (err) {
    // Ground-truth usage ledger write failed — signal before the silent
    // captureDbFailure so a broken ledger is visible without a Sentry DSN.
    logDbFailure("[llm-usage] usage-ledger write failed (provider/model in Sentry extra)", err);
    // `llmModel`, not `model`: the failure's own `model` fact (the Prisma model) would overwrite it.
    captureDbFailure(
      "[llm-usage] usage-ledger write failed (provider/model in Sentry extra)",
      err,
      {
        tags: { component: "llm-usage" },
        extra: { provider: input.provider, llmModel: input.model, source: input.source },
      },
    );
  }
}

export interface UsageSummaryBucket {
  calls: number;
  promptTokens: number;
  cachedPromptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostCents: number;
}

export interface UsageSummary {
  sinceDays: number;
  since: string;
  userId: string | null;
  /** cacheHitRate = cachedPromptTokens / promptTokens (0 when no prompts). */
  totals: UsageSummaryBucket & { usageMissingCalls: number; cacheHitRate: number };
  byModel: Array<UsageSummaryBucket & { provider: string; model: string }>;
}

const USAGE_SUMS = {
  promptTokens: true,
  cachedPromptTokens: true,
  completionTokens: true,
  totalTokens: true,
  estimatedCostCents: true,
} as const;

/**
 * Founder-facing read API: totals + per-model breakdown over the last
 * `sinceDays` days, optionally scoped to one user. Pure Prisma aggregation —
 * no in-memory scans.
 */
export async function getUsageSummary(
  userId?: string,
  sinceDays: number = DEFAULT_SUMMARY_DAYS,
): Promise<UsageSummary> {
  const days = Number.isFinite(sinceDays) && sinceDays > 0 ? sinceDays : DEFAULT_SUMMARY_DAYS;
  const since = new Date(Date.now() - days * DAY_MS);
  const where = {
    createdAt: { gte: since },
    ...(userId ? { userId } : {}),
  };

  const { prisma } = await import("../db.js");
  const [totals, byModel, usageMissingCalls] = await Promise.all([
    prisma.llmUsageLog.aggregate({
      where,
      _count: { _all: true },
      _sum: USAGE_SUMS,
    }),
    prisma.llmUsageLog.groupBy({
      by: ["provider", "model"],
      where,
      _count: { _all: true },
      _sum: USAGE_SUMS,
      orderBy: { _sum: { totalTokens: "desc" } },
    }),
    prisma.llmUsageLog.count({ where: { ...where, usageMissing: true } }),
  ]);

  const promptTokens = totals._sum.promptTokens ?? 0;
  const cachedPromptTokens = totals._sum.cachedPromptTokens ?? 0;

  return {
    sinceDays: days,
    since: since.toISOString(),
    userId: userId ?? null,
    totals: {
      calls: totals._count._all,
      promptTokens,
      cachedPromptTokens,
      completionTokens: totals._sum.completionTokens ?? 0,
      totalTokens: totals._sum.totalTokens ?? 0,
      estimatedCostCents: totals._sum.estimatedCostCents ?? 0,
      usageMissingCalls,
      cacheHitRate: promptTokens === 0 ? 0 : Number((cachedPromptTokens / promptTokens).toFixed(4)),
    },
    byModel: byModel.map((row) => ({
      provider: row.provider,
      model: row.model,
      calls: row._count._all,
      promptTokens: row._sum.promptTokens ?? 0,
      cachedPromptTokens: row._sum.cachedPromptTokens ?? 0,
      completionTokens: row._sum.completionTokens ?? 0,
      totalTokens: row._sum.totalTokens ?? 0,
      estimatedCostCents: row._sum.estimatedCostCents ?? 0,
    })),
  };
}
