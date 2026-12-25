/**
 * LANE_BESIDE_V2: work out policy v3's lane beside v2's for real mail, and count
 * where the two differ. Nothing is shown in the lanes and nothing rings. OFF by
 * default, and never for everyone: whatever turns it on, only the users in
 * ROLLOUT_COHORT_USER_IDS are compared. Read per call.
 *
 * It rides on the facts V3_FACTS_ALL_MAIL reads and makes no model call of its
 * own: a user that flag does not cover is not compared.
 *
 * Kept free of the comparison's module graph: the scheduler imports this.
 */

import { flagMode, rolloutCohortUserIds } from "../../config.js";

export const LANE_BESIDE_FLAG = "LANE_BESIDE_V2";

/** Whether the comparison exists for anyone: the route's dark gate. */
export const besideLive = (): boolean => flagMode(LANE_BESIDE_FLAG) !== "off";

export function besideOpenTo(userId: string): boolean {
  return besideLive() && rolloutCohortUserIds().has(userId);
}

/** The scheduler's per-user turn: yesterday's counts, once a day. Never rejects. */
export async function maybeLogBesideDay(userId: string): Promise<void> {
  if (!besideOpenTo(userId)) return;
  try {
    const { logBesideDay } = await import("./beside.js");
    await logBesideDay(userId);
  } catch (err) {
    console.warn(
      "[judge-v3] beside: daily counts failed:",
      err instanceof Error ? err.name : "unknown",
    );
  }
}
