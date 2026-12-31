/**
 * Who is on Free under the new plans, for work that runs without a request.
 * No query while PLANS_V2_ENABLED is closed to the user.
 */

import { plansV2OpenTo } from "../config.js";
import { prisma } from "../db.js";
import { effectivePlanOrOwn, effectivePlansOrOwn } from "../org/effective-tier.js";
import { onNewFree } from "./plan-policy.js";

export async function isOnNewFree(userId: string): Promise<boolean> {
  if (!plansV2OpenTo(userId)) return false;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true, role: true },
  });
  if (!user) return true;
  const plan = await effectivePlanOrOwn({ id: userId, plan: user.plan });
  return onNewFree({ userId, plan, role: user.role });
}

/** Of these users, the ones on Free under the new plans. */
export async function newFreeAmong(userIds: readonly string[]): Promise<Set<string>> {
  const open = userIds.filter((id) => plansV2OpenTo(id));
  if (open.length === 0) return new Set();
  const users = await prisma.user.findMany({
    where: { id: { in: open } },
    select: { id: true, plan: true, role: true },
  });
  const plans = await effectivePlansOrOwn(users);
  const free = users.filter((user) =>
    // effective-tier: resolved
    onNewFree({ userId: user.id, plan: plans.get(user.id) ?? user.plan, role: user.role }),
  );
  return new Set(free.map((user) => user.id));
}
