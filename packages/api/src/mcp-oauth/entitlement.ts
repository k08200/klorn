/**
 * Whether a user may hold MCP OAuth tokens: the rule POST /api/mcp applies to
 * an API key (routes/mcp.ts). The token endpoint has no session, so
 * requireEntitled, which reads the session's userId, cannot check it.
 */

import { onNewFree, type PlanHolder } from "../billing/plan-policy.js";
import { isEntitled } from "../billing/stripe.js";
import { prisma } from "../db.js";
import { effectivePlan } from "../org/effective-tier.js";

type McpAccess = "none" | "read" | "full";

/**
 * What the plan opens over MCP. "read": Free under the new plans
 * (billing/plan-policy.ts), whatever the key or the connected app was granted.
 */
export function mcpAccessOf(holder: PlanHolder): McpAccess {
  // isEntitled allows everyone while the paywall is off.
  // effective-tier: resolved
  if (isEntitled(holder.plan, holder.role ?? undefined)) return "full";
  return onNewFree(holder) ? "read" : "none";
}

async function accessOf(userId: string): Promise<McpAccess> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true },
  });
  if (!user) return "none";
  // A Klorn Teams seat counts (org/effective-tier.ts).
  const plan = await effectivePlan({ id: userId, plan: user.plan });
  return mcpAccessOf({ userId, plan, role: user.role });
}

/** False for a user who no longer exists. */
export async function mayUseMcp(userId: string): Promise<boolean> {
  return (await accessOf(userId)) !== "none";
}

/** Writing over MCP is not part of this user's plan. */
export async function mcpReadOnlyFor(userId: string): Promise<boolean> {
  return (await accessOf(userId)) === "read";
}
