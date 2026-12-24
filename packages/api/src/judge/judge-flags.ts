/**
 * Judge behaviour flags are cohort-capable like the repo's other rollout flags
 * (config.ts flagMode): off, on for everyone, or `cohort` = only the users in
 * ROLLOUT_COHORT_USER_IDS. A call that knows no user (the offline eval, a
 * playground call) is in no cohort. Read per call, so a flip needs no redeploy.
 */

import { featureOpenTo, flagMode } from "../config.js";

export function judgeFlagOpenTo(envName: string, userId?: string | null): boolean {
  const mode = flagMode(envName);
  if (mode === "on") return true;
  if (mode === "off" || !userId) return false;
  return featureOpenTo(userId, [envName]);
}
