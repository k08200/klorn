/**
 * The playground's facts sort on a visitor's own key and model. Same extractor,
 * policy and question as the key-free sort; only who pays, and what a provider
 * needs to be asked for JSON, differ. The key is in `credentials` for the calls
 * of one request and is neither stored nor logged here.
 */

import type { ProviderCredentials } from "../../providers/index.js";
import type { ExtractFactsOptions } from "./facts-extractor.js";
import { FACTS_V1_JSON_SCHEMA } from "./facts-json-schema.js";

type Complete = NonNullable<ExtractFactsOptions["complete"]>;
type Params = Parameters<Complete>[0];

export interface VisitorModel {
  provider: "anthropic" | "openai" | "gemini";
  model: string;
  /** Must carry `playgroundOnly`, so the server's own keys are never used. */
  credentials: ProviderCredentials;
}

/**
 * Why a sort gave no lane:
 *  - provider: no call was answered (a wrong key, no such model, no credit);
 *  - unreadable: the model answered, but refused or did not give the facts;
 *  - timeout: nothing came in time.
 */
export type SortFailure =
  | { kind: "provider"; error: unknown }
  | { kind: "unreadable" }
  | { kind: "timeout" };

/**
 * Room for the hidden reasoning that counts toward the output limit on OpenAI's
 * and Google's models. Without it a follow-up question with its 200 tokens can
 * come back empty.
 */
const REASONING_TOKENS = 3000;

/** The same request in the form this provider's models accept. */
export function paramsFor(provider: VisitorModel["provider"], params: Params): Params {
  if (provider === "openai") {
    // `max_tokens` is deprecated and refused by the reasoning models, which
    // also take no temperature.
    const { max_tokens, temperature: _temperature, ...rest } = params;
    return { ...rest, max_completion_tokens: (max_tokens ?? 0) + REASONING_TOKENS };
  }
  if (provider === "gemini") {
    const roomy = { ...params, max_tokens: (params.max_tokens ?? 0) + REASONING_TOKENS };
    if (params.response_format?.type !== "json_schema") return roomy;
    // The Gemini adapter sends the messages only, so the schema goes in as text.
    const schema = `JSON schema of the answer:\n${JSON.stringify(FACTS_V1_JSON_SCHEMA)}`;
    return { ...roomy, messages: [{ role: "system", content: schema }, ...params.messages] };
  }
  return params;
}

/** A refusal by status (wrong key, no credit, too many requests) stays one: do not pay for a retry. */
function isFinal(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === "number" && status >= 400 && status < 500;
}

/** Wraps the model call for a visitor and remembers what a failure was. */
export function visitorCalls(visitor: VisitorModel, complete: Complete) {
  let answered = false;
  let error: unknown;
  const options = {
    model: visitor.model,
    credentials: visitor.credentials,
    giveUpOn: isFinal,
    complete: (async (params, callOptions) => {
      try {
        const answer = await complete(paramsFor(visitor.provider, params), callOptions);
        answered = true;
        return answer;
      } catch (err) {
        error = err;
        throw err;
      }
    }) satisfies Complete,
  };
  const failure = (timedOut: boolean): SortFailure => {
    if (answered) return { kind: "unreadable" };
    return timedOut || error === undefined ? { kind: "timeout" } : { kind: "provider", error };
  };
  return { options, failure };
}
