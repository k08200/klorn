/**
 * Public, login-free playground for the firewall. It returns whatever lane
 * `judgeEmail` assigns, so with TIER_V2_ENABLED on (default since 2026-08-18)
 * that includes MEETING and INFO — the web client must handle all five.
 *
 * Why this exists: every real onboarding path (OAuth, Workspace admin policy)
 * gates a visitor out before they ever see the classifier. The playground
 * removes that wall for the *experience* step — paste an email, bring your own
 * Anthropic/OpenAI/Gemini key, see the tier the real `judgeEmail` would assign. It
 * is a top-of-funnel demo, NOT a measurement of per-user recall (the visitor
 * self-selects the input, so it cannot test what the firewall would miss).
 *
 * Security posture (public endpoint on a public repo):
 *  - No auth, strict JSON schema (`additionalProperties: false`).
 *  - Per-IP rate limit (each call is one paid LLM inference on the visitor's
 *    own key, but we still cap to blunt scripted abuse of the route itself).
 *  - The visitor's API key is used in-memory for one request and is NEVER
 *    persisted, logged, or attached to Sentry. Email content is never logged.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { usdToFractionalCents } from "../billing/cents.js";
import {
  DEMO_DAILY_BUDGET_CENTS,
  fourStatesForAll,
  PLAYGROUND_NO_KEY_DEMO_ENABLED,
} from "../config.js";
import { judgeEmail } from "../judge/poc-judge.js";
import { TIERS } from "../judge/tiers.js";
import { judgeV3LivePolicyVersion } from "../judge/v3/flags.js";
import {
  isPlaygroundFactsEnabled,
  judgePlaygroundFacts,
  PLAYGROUND_FACTS_MAX_CALLS,
  playgroundFactsMaxCalls,
} from "../judge/v3/playground-facts.js";
import type { SortFailure, VisitorModel } from "../judge/v3/playground-own-key.js";
import { asksDeadline } from "../judge/v3/policy.js";
import { JUDGE_MODEL } from "../llm/openai.js";
import { logLlmFailure } from "../llm/report-llm-failure.js";
import { readPlaygroundState } from "../mail-state/playground.js";
import type { ProviderCredentials } from "../providers/index.js";
import { clientAddressBucket } from "../security/client-address.js";
import { redactCredentials } from "../security/credential-redaction.js";
import { SHIPPED_LANGUAGES } from "../shipped-languages.js";
import { countPlaygroundTry, playgroundOutcome } from "./playground-daily-count.js";
import {
  _resetDemoBudget,
  loadDemoBudget,
  returnDemoBudget,
  takeDemoBudget,
} from "./playground-demo-budget.js";
import {
  createDemoClientLedger,
  DEMO_CLIENT_LEDGER_MAX_ENTRIES,
} from "./playground-demo-ledger.js";

// Strip CR/LF/control chars from any user-supplied value before it reaches a
// log line, so a crafted model/source field can't forge or split log entries.
function sanitizeForLog(value: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control chars is the point
  return value.replace(/[\x00-\x1F\x7F]/g, " ").slice(0, 200);
}

/**
 * Model ids are echoed into logs and forwarded to a provider, so they are
 * shape-checked, not just length-capped: vendor/model[:variant] with dots and
 * dashes (`claude-haiku-5-5`, `gpt-5-mini`, `gemini-2.5-flash`). No spaces,
 * no query strings, no `..` anywhere, and a letter or digit first.
 */
export const PLAYGROUND_MODEL_ID_PATTERN =
  "^(?!.*\\.\\.)[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9._-]+)?(:[A-Za-z0-9._-]+)?$";

const PLAYGROUND_PROVIDERS = ["anthropic", "openai", "gemini"] as const;

/**
 * The native Anthropic and Gemini adapters answer a pin from another vendor
 * with their own default model (toAnthropicModelId / buildGemini), so the
 * visitor would be shown a model that never ran. Those two providers only
 * accept their own family; the web client applies the same rule.
 */
function modelFitsProvider(
  provider: (typeof PLAYGROUND_PROVIDERS)[number],
  model: string,
): boolean {
  if (provider === "anthropic") return /^(anthropic\/)?claude-/i.test(model);
  if (provider === "gemini") return /^(google\/)?gemini/i.test(model);
  return true;
}

/**
 * Exported as a test seam: the web client mirrors `apiKey.minLength` in its own
 * guard (web/src/app/playground/classify-wire.ts API_KEY_MIN_LENGTH), and a
 * test pins the two together so they cannot drift apart.
 */
export const classifyBodySchema = {
  type: "object",
  additionalProperties: false,
  // apiKey is optional at the schema level: without it the request is routed
  // to the server-paid demo path, which is OFF by default
  // (PLAYGROUND_NO_KEY_DEMO_ENABLED) and answers 401 key_required when dark.
  required: ["from", "subject"],
  properties: {
    from: { type: "string", minLength: 1, maxLength: 320 },
    subject: { type: "string", minLength: 1, maxLength: 998 },
    snippet: { type: "string", maxLength: 4000 },
    provider: { type: "string", enum: [...PLAYGROUND_PROVIDERS] },
    apiKey: { type: "string", minLength: 8, maxLength: 400 },
    // The visitor uses their own key and pays for whatever model they pick.
    // `playgroundOnly` walls this off from the server's keys, so a visitor's
    // model choice never costs Klorn anything.
    model: { type: "string", minLength: 1, maxLength: 120, pattern: PLAYGROUND_MODEL_ID_PATTERN },
    // The browser's IANA zone, so "by 5pm" means the visitor's 5pm. Read only
    // by the facts path, which falls back to UTC (and says so) for a bad one.
    timeZone: { type: "string", maxLength: 200 },
    // The language of the reason, under the four states only.
    language: { type: "string", enum: [...SHIPPED_LANGUAGES] },
  },
} as const;

const STATES = ["mine", "waiting", "see", "done"] as const;

const feedbackBodySchema = {
  type: "object",
  additionalProperties: false,
  // One of the two pairs: a lane, or a state (FOUR_STATES_ENABLED).
  anyOf: [
    { required: ["predictedTier", "correctTier"] },
    { required: ["predictedState", "correctState"] },
  ],
  properties: {
    // Content is accepted but only its length is recorded — never the text.
    subject: { type: "string", maxLength: 998 },
    predictedTier: { type: "string", enum: [...TIERS] },
    correctTier: { type: "string", enum: [...TIERS] },
    predictedState: { type: "string", enum: [...STATES] },
    correctState: { type: "string", enum: [...STATES] },
    model: { type: "string", maxLength: 120 },
    source: { type: "string", maxLength: 40 },
  },
} as const;

// Defense-in-depth: redact anything shaped like a provider key before it
// reaches a log line or the visitor's screen, in case a provider SDK echoes the
// credential inside an error message. The patterns are shared now
// (security/credential-redaction.ts) — the local copy here could not match
// OpenAI's `sk-proj-…` keys at all, because its [A-Za-z0-9] class stopped at
// the hyphen after the prefix.
function scrubKeys(text: string): string {
  return redactCredentials(text);
}

type PlaygroundProvider = (typeof PLAYGROUND_PROVIDERS)[number];

interface ClassifyBody {
  from: string;
  subject: string;
  snippet?: string;
  provider?: PlaygroundProvider;
  apiKey?: string;
  model?: string;
  timeZone?: string;
  language?: string;
}

interface FeedbackBody {
  subject?: string;
  predictedTier?: string;
  correctTier?: string;
  predictedState?: string;
  correctState?: string;
  model?: string;
  source?: string;
}

// ── Key-free demo mode (server-paid, triple defense) ─────────────────────
//
// A request WITHOUT an apiKey runs one classification on the server's own env
// keys so a visitor sees value before connecting anything. Server money is at
// stake on a zero-auth route, so three independent walls guard it:
//   1. Per-client rate limit (3/min AND 10/UTC-day, in-memory), keyed on the
//      client's demo bucket — an IPv6 client by its /64, the prefix it is
//      allocated, so rotating addresses inside one does not buy fresh slots.
//   2. Global daily demo budget, pre-charged per call in fractional cents and
//      kept across restarts (playground-demo-budget.ts).
//   3. Model pinned to the server default (JUDGE_MODEL), passed EXPLICITLY:
//      poc-judge reads a defined override as a caller-pinned model, which is
//      what stops the escalation dial (JUDGE_ESCALATION_MODEL) from adding a
//      second call this path's one-call pre-charge never budgeted for.
//      Visitor-supplied provider/model fields are ignored. Input length caps
//      and the judge's strict classify-only JSON prompt are shared with BYOK.
// The whole path sits behind PLAYGROUND_NO_KEY_DEMO_ENABLED (OFF by default):
// dark ⇒ key-free requests get 401 key_required, BYOK is untouched.

const DEMO_IP_PER_MINUTE = 3;
const DEMO_IP_PER_DAY = 10;
// One Claude Haiku 5.5 classification (the judge pin): eval/README.md measured
// ~1,340 input + ~153 output tokens ≈ $0.0002 at the $0.10/$0.50 per-MTok list
// rate; the playground's 4,000-char snippet cap (~1,000 more input tokens)
// adds ≤ $0.0001. Rounded up to $0.0004 — over-estimating only makes the
// budget stricter. Pre-charged against the daily budget BEFORE the provider
// call so the budget fails closed.
const DEMO_CLASSIFY_EST_USD = 0.0004;
const DEMO_CLASSIFY_COST_FRACTIONAL_CENTS = usdToFractionalCents(DEMO_CLASSIFY_EST_USD);
// One facts call at its worst (PLAYGROUND_FACTS_ENABLED), same list rate: ~3,100
// prompt and schema tokens, up to ~6,000 for a 4,000-char mail in Korean or
// Chinese, and the full 1,500-token output cap ≈ $0.0017. A normal sort is one
// call at ~$0.0003. All four possible calls are reserved up front, so retries can
// never pass the budget, and settleDemoBudget gives the unused part back.
const DEMO_FACTS_CALL_EST_USD = 0.0017;
const DEMO_FACTS_COST_FRACTIONAL_CENTS = usdToFractionalCents(
  DEMO_FACTS_CALL_EST_USD * PLAYGROUND_FACTS_MAX_CALLS,
);
/** The reserve of one facts sort: one more call while policy v3.3 is selected. */
function demoFactsReserve(deadlineQuestion: boolean): number {
  return deadlineQuestion
    ? usdToFractionalCents(DEMO_FACTS_CALL_EST_USD * playgroundFactsMaxCalls(true))
    : DEMO_FACTS_COST_FRACTIONAL_CENTS;
}
// One state reading at its worst (mail-state/prompt.ts): ~4,500 tokens of standard, written to
// the cache at $0.125, ~6,000 of a 4,000-char Korean or Chinese mail, and the full
// 1,500-token answer ≈ $0.0019. One call, never repeated.
const DEMO_STATE_COST_FRACTIONAL_CENTS = usdToFractionalCents(0.002);
// Wall 1's ledger, bounded (playground-demo-ledger.ts): previous-day entries
// expire, and at the cap the least recently seen 1% are dropped. The cap
// (50,000, ~10.6 MB measured) is 40x the 1,250 calls a day the default budget
// pays for, so without a flood of unique addresses no client is ever dropped
// within its day and the 3/min, 10/day counts above hold exactly. Under such a
// flood a dropped client can only regain slots, and wall 2 still caps the spend.
const demoIpUsage = createDemoClientLedger({
  perMinute: DEMO_IP_PER_MINUTE,
  perDay: DEMO_IP_PER_DAY,
  maxEntries: DEMO_CLIENT_LEDGER_MAX_ENTRIES,
});
/** Test seam: clears the in-memory demo rate/budget ledgers between tests. */
export function _resetPlaygroundDemoState(): void {
  demoIpUsage.clear();
  _resetDemoBudget();
}

/** Defense 1 — take one per-client slot; false when the minute or day cap is hit. */
function takeDemoIpSlot(bucket: string): boolean {
  return demoIpUsage.take(bucket, new Date());
}

/**
 * Replaces a facts sort's reserve with what it really cost. An unknown cost
 * keeps the full reserve.
 */
function settleDemoBudget(dayKey: string, costUsd: number | null, reserved: number): void {
  if (costUsd !== null) returnDemoBudget(dayKey, reserved - usdToFractionalCents(costUsd));
}

const factsInput = (body: ClassifyBody) => ({
  from: body.from.trim(),
  subject: body.subject.trim(),
  body: body.snippet?.trim() || null,
  timeZone: body.timeZone,
});

/** The demo on facts and policy v3. No facts → 502, never a v2 or keyword guess. */
async function replyWithFacts(
  reply: FastifyReply,
  body: ClassifyBody,
  chargedDay: string,
  deadlineQuestion: boolean,
) {
  const input = factsInput(body);
  const { verdict, costUsd } = deadlineQuestion
    ? await judgePlaygroundFacts(input, { deadlineQuestion: true })
    : await judgePlaygroundFacts(input);
  settleDemoBudget(chargedDay, costUsd, demoFactsReserve(deadlineQuestion));
  if (verdict) return reply.code(200).send(verdict);
  console.warn("[PLAYGROUND_DEMO] facts step gave no usable answer");
  return reply.code(502).send({
    error: "The demo model didn't run — try again in a minute, or use your own API key.",
    byokAvailable: true,
  });
}

/** The demo on the four states. No answer → 502, never a guess. */
async function replyWithState(reply: FastifyReply, body: ClassifyBody) {
  const { verdict, failure } = await readPlaygroundState(factsInput(body), {
    language: body.language,
  });
  if (verdict) return reply.code(200).send(verdict);
  if (failure?.kind === "provider") {
    logLlmFailure("[PLAYGROUND_DEMO] state reading failed", failure.error);
  }
  return reply.code(502).send({
    error: "The demo model didn't run — try again in a minute, or use your own API key.",
    byokAvailable: true,
  });
}

async function handleNoKeyDemo(request: FastifyRequest, reply: FastifyReply, body: ClassifyBody) {
  if (!PLAYGROUND_NO_KEY_DEMO_ENABLED) {
    // Feature dark (the default): behave as the old key-required playground.
    return reply.code(401).send({ error: "key_required" });
  }
  // Before the visitor's slot is taken: this refusal is not their doing.
  if (!(await loadDemoBudget())) {
    // Not "used up", which would be untrue: the page says to try again shortly.
    return reply.code(503).send({ error: "demo_unavailable", byokAvailable: true });
  }
  if (!takeDemoIpSlot(clientAddressBucket(request))) {
    return reply.code(429).send({ error: "demo_rate_limited", byokAvailable: true });
  }
  const states = fourStatesForAll();
  const useFacts = !states && isPlaygroundFactsEnabled();
  // Read once per sort: the reserve and the sort must agree on the extra call.
  const deadlineQuestion = useFacts && asksDeadline(judgeV3LivePolicyVersion());
  // Defense 2 — pre-charge one sort against what the day has spent, restarts included.
  const chargedDay = takeDemoBudget(
    states
      ? DEMO_STATE_COST_FRACTIONAL_CENTS
      : useFacts
        ? demoFactsReserve(deadlineQuestion)
        : DEMO_CLASSIFY_COST_FRACTIONAL_CENTS,
    DEMO_DAILY_BUDGET_CENTS,
  );
  if (!chargedDay) {
    return reply.code(429).send({ error: "demo_budget_exhausted", byokAvailable: true });
  }

  try {
    if (states) return await replyWithState(reply, body);
    if (useFacts) return await replyWithFacts(reply, body, chargedDay, deadlineQuestion);

    const result = await judgeEmail(
      {
        from: body.from.trim(),
        subject: body.subject.trim(),
        snippet: body.snippet?.trim() || null,
        labels: [],
      },
      undefined, // no userId — same as BYOK, the per-user ledger is bypassed
      undefined,
      undefined, // no credentials — the server's env chain pays (global cost caps still apply)
      JUDGE_MODEL, // Defense 3: pinned, and pinning is what suppresses escalation
    );

    if (result.source === "keyword-fallback") {
      // Server-side outage/quota problem, not the visitor's fault — never show
      // a keyword guess as Klorn's verdict; nudge toward BYOK instead.
      // The judge already logged the failure's facts ([JUDGE] LLM feature
      // extraction ... failed); the upstream message is not repeated here.
      console.warn("[PLAYGROUND_DEMO] llm did not run");
      return reply.code(502).send({
        error: "The demo model didn't run — try again in a minute, or use your own API key.",
        byokAvailable: true,
      });
    }

    return reply.code(200).send({
      tier: result.tier,
      reason: result.reason,
      features: result.features,
      source: result.source,
      decidedBy: result.decidedBy,
      /*
       * The model this call actually ran on.
       *
       * The result card names a model, and until this field existed the page
       * printed its own build-time constant instead — so the one surface a
       * stranger sees first asserted a model nobody had checked against the
       * running server. Two things make that assertion wrong without touching
       * this repo: a Render dashboard value overrides the blueprint's
       * JUDGE_MODEL, and resolveJudgeModel substitutes the recommended pin
       * when the configured one fails our committed gate. JUDGE_MODEL is the
       * resolved value (llm/openai.ts), and it is the same constant passed as
       * the override above, so the card can report what ran rather than what
       * the web build assumed.
       */
      model: JUDGE_MODEL,
    });
  } catch (err) {
    logLlmFailure("[PLAYGROUND_DEMO] classify failed", err);
    return reply.code(502).send({
      error: "Demo classification failed — try again shortly, or use your own API key.",
      byokAvailable: true,
    });
  }
}

/** Why a visitor's own-key sort gave no lane, as the page is told. Never the old judge's guess. */
function ownKeyFailure(failure: SortFailure | undefined, model: string) {
  if (failure?.kind === "unreadable") {
    return { status: 502, body: { error: "model_unreadable", model } };
  }
  if (failure?.kind === "provider") {
    const { error } = failure;
    logLlmFailure("[PLAYGROUND] own-key sort failed", error);
    // The provider's own words, key-scrubbed: a 401 means the key, a 404 the model.
    const detail = scrubKeys(error instanceof Error ? error.message : "").slice(0, 300);
    return { status: 502, body: { error: "model_failed", ...(detail && { detail }) } };
  }
  return { status: 504, body: { error: "model_timeout" } };
}

/**
 * Own-key facts sorts at the same moment: each may hold a connection for 30
 * seconds and make five calls. Per client so that one visitor cannot fill it.
 */
const OWN_KEY_SORTS_AT_ONCE = 20;
const OWN_KEY_SORTS_PER_CLIENT = 2;
const ownKeySorts = new Map<string, number>();

/** A place for one own-key sort, or null when there is none; call it to give the place back. */
function takeOwnKeyPlace(client: string): (() => void) | null {
  const mine = ownKeySorts.get(client) ?? 0;
  let all = 0;
  for (const n of ownKeySorts.values()) all += n;
  if (mine >= OWN_KEY_SORTS_PER_CLIENT || all >= OWN_KEY_SORTS_AT_ONCE) return null;
  ownKeySorts.set(client, mine + 1);
  return () => {
    const left = (ownKeySorts.get(client) ?? 1) - 1;
    if (left > 0) ownKeySorts.set(client, left);
    else ownKeySorts.delete(client);
  };
}

/** The visitor's key and model through the same reading, or the same facts, policy and question as the key-free sort. */
async function replyWithOwnKeyFacts(
  reply: FastifyReply,
  body: ClassifyBody,
  visitor: VisitorModel,
) {
  const { verdict, failure } = fourStatesForAll()
    ? await readPlaygroundState(factsInput(body), { language: body.language, visitor })
    : await judgePlaygroundFacts(factsInput(body), {
        deadlineQuestion: asksDeadline(judgeV3LivePolicyVersion()),
        visitor,
      });
  if (verdict) return reply.code(200).send(verdict);
  const { status, body: answer } = ownKeyFailure(failure, visitor.model);
  return reply.code(status).send(answer);
}

export function playgroundRoutes(app: FastifyInstance) {
  app.post(
    "/classify",
    {
      schema: { body: classifyBodySchema },
      config: { rateLimit: { max: 8, timeWindow: "1 minute" } },
      // Numbers per day only (playground-daily-count.ts).
      preSerialization: async (request, reply, payload) => {
        const outcome = playgroundOutcome(reply.statusCode, payload);
        const ownKey = Boolean((request.body as ClassifyBody | undefined)?.apiKey);
        if (outcome) countPlaygroundTry(ownKey ? "ownKey" : "free", outcome);
        return payload;
      },
    },
    async (request, reply) => {
      const body = request.body as ClassifyBody;
      if (!body.apiKey) {
        // Key-free → server-paid demo path (or 401 key_required while dark).
        return handleNoKeyDemo(request, reply, body);
      }
      const provider: PlaygroundProvider = body.provider ?? "anthropic";
      if (body.model && !modelFitsProvider(provider, body.model)) {
        return reply.code(400).send({ error: "model_provider_mismatch" });
      }

      // Build credentials from the request body and pass straight through to
      // the classifier. No userId → the per-user cost ledger is bypassed; the
      // global cost gate AND the cross-request cooldown are skipped entirely
      // (playgroundOnly), so the quotaScope is just a constant label here — it
      // never participates in cooldown bucketing, so there is nothing to key on
      // the credential (and nothing to hash).
      const credentials: ProviderCredentials = {
        anthropicApiKey: provider === "anthropic" ? body.apiKey : null,
        openAiApiKey: provider === "openai" ? body.apiKey : null,
        geminiApiKey: provider === "gemini" ? body.apiKey : null,
        quotaScope: "playground",
        // Fail closed: never fall through to the server's env keys.
        playgroundOnly: true,
      };

      // Capture the real upstream failure reason (e.g. "401 invalid x-api-key",
      // "model not found") so the visitor sees what to fix instead
      // of a generic message. Keys are scrubbed before it leaves the server.
      let llmError: string | undefined;

      try {
        if (fourStatesForAll() || isPlaygroundFactsEnabled()) {
          const model = body.model ?? JUDGE_MODEL;
          const leave = takeOwnKeyPlace(clientAddressBucket(request));
          if (!leave) return reply.code(429).send({ error: "own_key_busy" });
          try {
            return await replyWithOwnKeyFacts(reply, body, { provider, model, credentials });
          } finally {
            leave();
          }
        }
        const result = await judgeEmail(
          {
            from: body.from.trim(),
            subject: body.subject.trim(),
            snippet: body.snippet?.trim() || null,
            labels: [],
          },
          undefined,
          undefined,
          credentials,
          body.model,
          (message) => {
            llmError = scrubKeys(message);
          },
        );

        // `keyword-fallback` means the LLM never ran (the provider call threw
        // and judgeEmail silently degraded). In a demo, showing that keyword
        // guess as if it were Klorn's real verdict is misleading — surface it
        // as a failure so the visitor fixes their key/model instead of trusting
        // a fake tier. `fast-path` (deterministic marketing → SILENT) is a real
        // verdict and is returned normally.
        if (result.source === "keyword-fallback") {
          return reply.code(502).send({
            error:
              "The model didn't run — usually an invalid API key, an unavailable model, or no credit on that model. Check your key and try a different model.",
            // The verbatim upstream error (key-scrubbed, bounded) so the
            // visitor can self-diagnose: a 401 means the key, a 404 the model.
            detail: llmError?.slice(0, 300),
          });
        }

        return reply.code(200).send({
          tier: result.tier,
          reason: result.reason,
          features: result.features,
          source: result.source,
          // Which rule placed it — the result card marks that score as
          // "decided the lane" from this, so the explanation can't drift
          // from tier-policy.ts.
          decidedBy: result.decidedBy,
        });
      } catch (err) {
        // Log the failure's facts (class, status, code, size) but NEVER the
        // message, body or key: the message can carry a user-supplied model id
        // or key-shaped token. captureError is intentionally not called with
        // any request context here.
        logLlmFailure("[PLAYGROUND] classify failed", err);
        return reply.code(502).send({
          error: "Classification failed. Check your API key and model, then retry.",
        });
      }
    },
  );

  app.post(
    "/feedback",
    {
      schema: { body: feedbackBodySchema },
      config: { rateLimit: { max: 20, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      const body = request.body as FeedbackBody;
      // The disagreement signal — the only override-like data the playground
      // can produce. Structured-logged (no DB migration yet); persisting to a
      // table is a fast-follow. Email content is reduced to a length so no PII
      // lands in the log pipeline. predicted/correct are enum-validated; model
      // and source are free strings, so strip control chars to block log forging.
      const fbModel = sanitizeForLog(body.model ?? "?");
      const fbSource = sanitizeForLog(body.source ?? "?");
      console.log(
        `[PLAYGROUND_FEEDBACK] predicted=${body.predictedState ?? body.predictedTier} ` +
          `correct=${body.correctState ?? body.correctTier} ` +
          `model=${fbModel} source=${fbSource} subjectLen=${body.subject?.length ?? 0}`,
      );
      return reply.code(200).send({ ok: true });
    },
  );
}
