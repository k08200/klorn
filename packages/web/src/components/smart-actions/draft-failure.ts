import { apiErrorField } from "../../lib/entitlement";

/**
 * The i18n key for a draft the day's AI did not reach any more (the API's 429
 * with a cap code); null for every other failure. It goes on tomorrow, so
 * nobody is told to try again in a moment.
 */
export function draftTomorrowKey(err: unknown): string | null {
  return apiErrorField(err, "code")?.startsWith("DAILY_COST_CAP")
    ? "smartActions.draftTomorrow"
    : null;
}
