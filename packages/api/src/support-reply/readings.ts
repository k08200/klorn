/**
 * The questions to the model, on the same paths as every other background call: the user's own
 * credentials, the daily caps and the cost ledger (llm/openai.ts). One mail costs at most three
 * readings, each asked again once when its answer is broken, as in the benchmark.
 */

import { getUserLlmCredentials } from "../llm/llm-credentials.js";
import { parseLlmJson } from "../llm/llm-json.js";
import { createCompletion, JUDGE_MODEL } from "../llm/openai.js";
import { captureLlmFailure, logLlmFailure } from "../llm/report-llm-failure.js";
import type { Ask } from "./answer.js";
import { listsHold, type Reading, unwrap } from "./rules.js";

const MAX_TOKENS = 2500;
const TRIES = 2;
const LEDGER_FEATURE = "support-reply";

interface Schema {
  type?: string;
  enum?: readonly unknown[];
  anyOf?: readonly Schema[];
  items?: Schema;
  properties?: Record<string, Schema>;
}

/** Every value that is there has the type the format asks for. A key left out is no fault. */
export function fitsFormat(value: unknown, schema: Schema): boolean {
  if (value === undefined || value === null) return true;
  if (schema.anyOf) return schema.anyOf.some((one) => fitsFormat(value, one));
  if (schema.enum && !schema.enum.includes(value)) return false;
  switch (schema.type) {
    case "object":
      return (
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.entries(schema.properties ?? {}).every(([key, one]) =>
          fitsFormat((value as Record<string, unknown>)[key], one),
        )
      );
    case "array":
      // An empty entry would be read as one by the checks: it is a broken answer.
      return (
        Array.isArray(value) &&
        value.every((x) => x !== null && x !== undefined && fitsFormat(x, schema.items ?? {}))
      );
    case "string":
      return typeof value === "string" || typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    default:
      return schema.type !== "null";
  }
}

/** The reading, or null when it is broken. */
export function usableReading(raw: string, schema: Schema): Reading | null {
  let answer: Reading | null;
  try {
    answer = unwrap(parseLlmJson(raw));
  } catch {
    return null;
  }
  if (!answer || typeof answer !== "object" || !answer.kind) return null;
  const properties = schema.properties ?? {};
  // Without its "next" a reading of a kind says nothing about what the reply would start.
  if ("next" in properties && answer.kind !== "none" && !answer.next) return null;
  return listsHold(answer, properties) && fitsFormat(answer, schema) ? answer : null;
}

export function askModel(userId: string, ids: { emailId: string }): Ask {
  return async (step, system, user, format) => {
    const { schema } = format.json_schema;
    for (let i = 0; i < TRIES; i++) {
      let content: string;
      try {
        const response = await createCompletion(
          {
            model: JUDGE_MODEL,
            temperature: 0,
            max_tokens: MAX_TOKENS,
            response_format: format,
            messages: [
              { role: "system", content: system },
              // The same question gives the same broken answer: the second try asks for the form.
              {
                role: "user",
                content: i
                  ? `${user}\n\nAnswer with one complete JSON object, every key present.`
                  : user,
              },
            ],
          },
          {
            userId,
            credentials: await getUserLlmCredentials(userId),
            priority: "background",
            feature: LEDGER_FEATURE,
          },
        );
        content = response.choices[0]?.message?.content ?? "";
      } catch (err) {
        // No money left, or no provider: the owner gets the notice without a reply. Facts only.
        const label = "[SUPPORT-REPLY] reading failed";
        logLlmFailure(label, err, { ids: { userId, emailId: ids.emailId, step } });
        captureLlmFailure(label, err, {
          tags: { scope: "support-reply.reading" },
          extra: { userId, emailId: ids.emailId, step },
        });
        return null;
      }
      const answer = usableReading(content, schema as Schema);
      if (answer) return answer;
    }
    console.warn(`[SUPPORT-REPLY] no usable reading (${step}) for mail ${ids.emailId}`);
    return null;
  };
}
