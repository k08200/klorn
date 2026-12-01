/**
 * Whether a user may hold MCP OAuth tokens: the rule POST /api/mcp applies to
 * an API key (routes/mcp.ts). The token endpoint has no session, so
 * requireEntitled, which reads the session's userId, cannot check it.
 */

import { isEntitled } from "../billing/stripe.js";
import { prisma } from "../db.js";
import { effectivePlan } from "../org/effective-tier.js";

/** False for a user who no longer exists. */
export async function mayUseMcp(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true },
  });
  if (!user) return false;
  // A Klorn Teams seat counts (org/effective-tier.ts). isEntitled allows
  // everyone while the paywall is off.
  const plan = await effectivePlan({ id: userId, plan: user.plan });
  return isEntitled(plan, user.role ?? undefined);
}
