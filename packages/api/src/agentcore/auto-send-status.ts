/**
 * Whether automatic replies can be sent for this user at all, for the settings
 * screen to state (epic #1844, PR2). Display only: never a gate. In the order
 * of what they stop:
 *   - plan, org: everything, the user's own reply rules included (the
 *     scheduler's "email_auto_reply" checks; org/ceilings.ts, which the guards
 *     and the send floor enforce);
 *   - paused: auto mode only, for everyone (the two flags the scheduler checks
 *     before its auto-mode sweep; auto-send-status.test.ts pins them).
 * The user's own mode is not here: the screen already shows it. A failed
 * organization lookup throws, as it does at the gate: never a guess.
 */

import { planHasFeature } from "../billing/stripe.js";
import { prisma } from "../db.js";
import { autoModeSendEnabled, tierV2Enabled } from "../ops/feature-flags.js";
import { orgCeilingsFor } from "../org/ceilings.js";
import { effectivePlanOrOwn } from "../org/effective-tier.js";

export type AutoSendStatus = "on" | "paused" | "plan" | "org";

export async function autoSendStatus(userId: string): Promise<AutoSendStatus> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true },
  });
  if (!user) return "plan";
  // effective-tier: resolved, as the scheduler resolves it
  const plan = await effectivePlanOrOwn({ id: userId, plan: user.plan });
  if (!planHasFeature(plan, "email_auto_reply", user.role)) return "plan";
  if ((await orgCeilingsFor(userId)).autoReplyDisabled) return "org";
  return tierV2Enabled() && autoModeSendEnabled() ? "on" : "paused";
}
