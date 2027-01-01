import type { DailyCostCapCode } from "./openai.js";

/** Every code once; the Record makes the compiler reject one that is missing. */
const CODES: Readonly<Record<DailyCostCapCode, true>> = {
  DAILY_COST_CAP: true,
  DAILY_COST_CAP_FREE: true,
  DAILY_COST_CAP_TRIAL: true,
  WEEKLY_COST_CAP: true,
  WEEKLY_COST_CAP_FREE: true,
  OWN_AI_LIMIT: true,
  WEEKLY_MODEL_TOO_BIG: true,
};

function isCostCapCode(value: unknown): value is DailyCostCapCode {
  return typeof value === "string" && Object.hasOwn(CODES, value);
}

/** HTTP status every surface answers when the daily cost cap refuses a call. */
export const COST_CAP_HTTP_STATUS = 429;

/**
 * The body every surface answers with when the daily cost cap refuses an LLM
 * call: the error's own user-facing message plus a stable code clients branch
 * on, so the cap is never mistaken for a transient "try again" failure.
 */
export interface CostCapRefusal {
  error: string;
  code: DailyCostCapCode;
}

/**
 * The refusal for `err` when it is a DailyCostCapExceededError, else null.
 * Matched by name, not instanceof — the codebase-wide convention, so a test
 * double of llm/openai.js still matches — and an error without a known code
 * reads as the generic cap. A type-only import keeps this module free of the
 * provider stack, so the global error handler can use it.
 */
export function costCapRefusal(err: unknown): CostCapRefusal | null {
  if (!(err instanceof Error) || err.name !== "DailyCostCapExceededError") return null;
  const code = (err as { code?: unknown }).code;
  return {
    error: err.message,
    code: isCostCapCode(code) ? code : "DAILY_COST_CAP",
  };
}
