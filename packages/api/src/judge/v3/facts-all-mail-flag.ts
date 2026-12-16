/**
 * V3_FACTS_ALL_MAIL: run the v3 facts extraction (AttentionFacts) on every new
 * mail of the users it covers, instead of the sampled JUDGE_V3_SHADOW. OFF by
 * default; "cohort" limits it to ROLLOUT_COHORT_USER_IDS, "on"/"true" opens it
 * to everyone. Read per call, so a flip needs no redeploy.
 *
 * Extraction only: lanes stay with the v2 judge. It does not widen
 * JUDGE_V3_POLICY, which keeps reading JUDGE_V3_SHADOW alone (flags.ts).
 *
 * Kept free of the extractor's module graph: the ingest path imports this on
 * every mail, and the runner (facts-all-mail.ts) loads only when the flag is on.
 */

import { type FlagMode, featureOpenTo, flagMode } from "../../config.js";

export const V3_FACTS_ALL_MAIL_FLAG = "V3_FACTS_ALL_MAIL";

export function v3FactsAllMailMode(): FlagMode {
  return flagMode(V3_FACTS_ALL_MAIL_FLAG);
}

export function isV3FactsAllMailEnabled(userId: string): boolean {
  return featureOpenTo(userId, [V3_FACTS_ALL_MAIL_FLAG]);
}

/**
 * The scheduler's per-user catch-up (facts-all-mail.ts sweep): judged mail of
 * the last V3_FACTS_MAX_AGE_HOURS with no facts row is queued again. Throttled
 * per user inside; loads the runner only when the flag covers the user. Never
 * rejects.
 */
export async function startFactsAllMailSweep(userId: string): Promise<void> {
  if (!isV3FactsAllMailEnabled(userId)) return;
  try {
    const { sweepFactsAllMail } = await import("./facts-all-mail.js");
    await sweepFactsAllMail(userId);
  } catch (err) {
    console.warn(
      "[judge-v3] facts-all-mail sweep failed:",
      err instanceof Error ? err.name : "unknown",
    );
  }
}
