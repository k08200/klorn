/**
 * The billing plan an LLM call is charged to in the unit-economics report
 * (LlmUsageLog.billingPlan, billing/llm-unit-economics.ts).
 *
 * User.plan alone cannot answer "what does a paying Pro user cost": the Paddle
 * webhook writes plan PRO for a trialing subscription too (routes/webhook.ts),
 * and admins are entitled whatever their plan. Both would count as Pro and
 * skew the margin, so they get their own labels. A Klorn Teams seat is not
 * read here (TEAMS_ENABLED is closed): a seat holder shows under their own plan.
 *
 * The plan is snapshotted at call time, so a user who upgrades mid-window does
 * not move their Free days into Pro. The lookup sits on the fire-and-forget
 * ledger write, never on the call path, and is cached briefly so a burst of
 * calls from one user is one read.
 */

export const BILLING_PLANS = [
  "FREE",
  "PRO",
  "PRO_TRIAL",
  "MAX",
  "TEAM",
  "ENTERPRISE",
  "ADMIN",
] as const;
export type BillingPlan = (typeof BILLING_PLANS)[number];

export interface BillingPlanFields {
  plan: string;
  role: string | null;
  subscriptionStatus: string | null;
  /** The trial of Pro without a card runs (pro-trial.ts). */
  onTrial?: boolean;
}

/** Pure: the report label for a user's billing fields. Unknown plans read as FREE. */
export function billingPlanOf(user: BillingPlanFields): BillingPlan {
  if (user.role === "ADMIN") return "ADMIN";
  if (user.plan === "PRO") return user.subscriptionStatus === "trialing" ? "PRO_TRIAL" : "PRO";
  if (user.plan === "MAX" || user.plan === "TEAM" || user.plan === "ENTERPRISE") return user.plan;
  return user.onTrial ? "PRO_TRIAL" : "FREE";
}

/** A plan change shows in new rows within this long. */
const CACHE_TTL_MS = 60_000;
/** Bounded: past this many users the oldest entries go first. */
const CACHE_MAX_ENTRIES = 5_000;

const cache = new Map<string, { plan: BillingPlan; at: number }>();

/** Test hook: forget every cached plan. */
export function resetBillingPlanCache(): void {
  cache.clear();
}

/**
 * The user's billing plan now, or null when the user is gone. Throws on a
 * database failure; the caller (recordLlmUsage) owns the catch.
 */
export async function billingPlanForUser(
  userId: string,
  now: number = Date.now(),
): Promise<BillingPlan | null> {
  const hit = cache.get(userId);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.plan;
  // Lazy db import: llm-usage.ts is imported by openai.ts, and a static db.js
  // import would run Prisma's .env autoload before the providers initialize
  // (the reason cents.ts exists).
  const { prisma } = await import("../db.js");
  const { runningTrialEnd } = await import("./pro-trial.js");
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true, subscriptionStatus: true, proTrialEndsAt: true },
  });
  if (!user) return null;
  const plan = billingPlanOf({
    // effective-tier: not a gate — a cost report label, never an entitlement.
    plan: String(user.plan),
    role: user.role ? String(user.role) : null,
    subscriptionStatus: user.subscriptionStatus,
    onTrial: runningTrialEnd({ ...user, id: userId }, new Date(now)) !== null,
  });
  cache.delete(userId);
  if (cache.size >= CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(userId, { plan, at: now });
  return plan;
}
