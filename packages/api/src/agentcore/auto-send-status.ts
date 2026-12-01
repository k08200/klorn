/**
 * Whether auto mode can send for this user at all, for the settings screen to
 * state (epic #1844, PR2). The same conditions the scheduler checks before its
 * auto-mode sweep (automation-scheduler.ts; auto-send-status.test.ts pins
 * them), except the user's own mode, which the screen already shows.
 * Display only: never a gate.
 */

import { planHasFeature } from "../billing/stripe.js";
import { prisma } from "../db.js";
import { autoModeSendEnabled, tierV2Enabled } from "../ops/feature-flags.js";
import { effectivePlanOrOwn } from "../org/effective-tier.js";

/** paused: switched off for everyone. plan: not in this user's plan. */
export type AutoSendStatus = "on" | "paused" | "plan";

export async function autoSendStatus(userId: string): Promise<AutoSendStatus> {
  if (!tierV2Enabled() || !autoModeSendEnabled()) return "paused";
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true },
  });
  if (!user) return "plan";
  const plan = await effectivePlanOrOwn({ id: userId, plan: user.plan });
  return planHasFeature(plan, "email_auto_reply", user.role) ? "on" : "plan";
}
