/**
 * DUE_DIGEST (deadline plan, founder decision 4, 2026-12-16): what the user
 * owes lands in the Commitment ledger with its deadline, one phone alert a day
 * lists what is due within 24 hours or overdue, and Today shows the same list
 * as a "Due soon" group with "Already handled".
 *
 * OFF by default (repo doctrine). "cohort" opens it only to
 * ROLLOUT_COHORT_USER_IDS, "true" (or "on") to everyone. Read per call, so a
 * flip needs no redeploy. While it is off for a user nothing in the feature
 * runs a query for them, and its routes answer the default 404.
 *
 * Kept free of the feature's module graph: the ingest and send paths import
 * this on every mail.
 */

import { featureOpenTo, flagMode } from "../config.js";

export const DUE_DIGEST_FLAG = "DUE_DIGEST";
export const DUE_DIGEST_FLAGS = [DUE_DIGEST_FLAG] as const;

/** Whether the feature exists for anyone ("cohort" or on): the routes' dark gate. */
export function dueDigestLive(): boolean {
  return flagMode(DUE_DIGEST_FLAG) !== "off";
}

/** Whether the feature is on for this user ("true", or "cohort" with the user in it). */
export function dueDigestOpenTo(userId: string): boolean {
  return featureOpenTo(userId, DUE_DIGEST_FLAGS);
}
