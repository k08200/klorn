/**
 * The free days of Pro (PRO_TRIAL_DAYS) every account gets once, without a card (PRO_TRIAL_ENABLED).
 *
 * Like a Klorn Teams seat it is derived, never written to User.plan, which the
 * billing providers write: User.proTrialEndsAt is the only record, so the trial
 * ends by itself, with nothing to take back. The plan resolvers
 * (org/effective-tier.ts, org/seat-cache.ts) and the cost limit read it here;
 * pro-trial-start.ts starts it.
 *
 * null = this account never had one. TRIAL_USED = used up without having run
 * (a paying account, or an address that had its trial on another account).
 */

import { proTrialOpenTo } from "../config.js";
import { prisma } from "../db.js";

export const TRIAL_USED = new Date(0);

interface TrialFields {
  id: string;
  plan: string;
  proTrialEndsAt?: Date | null;
}

/** When the running trial ends; null when none runs or the own plan is a paid one. */
export function runningTrialEnd(user: TrialFields, now = new Date()): Date | null {
  if (user.plan !== "FREE" || !proTrialOpenTo(user.id)) return null;
  const end = user.proTrialEndsAt;
  return end && end > now ? end : null;
}

/** The own plan, or PRO while the trial runs. No query on a paid plan or while the flag is closed. */
export async function planWithTrial(
  user: { id: string; plan: string },
  now = new Date(),
): Promise<string> {
  if (user.plan !== "FREE" || !proTrialOpenTo(user.id)) return user.plan;
  const row = await prisma.user.findUnique({
    where: { id: user.id },
    select: { proTrialEndsAt: true },
  });
  return runningTrialEnd({ ...user, proTrialEndsAt: row?.proTrialEndsAt }, now) ? "PRO" : user.plan;
}

/** planWithTrial for many users: the ids whose trial runs. At most one query. */
export async function onTrialAmong(
  users: readonly { id: string; plan: string }[],
  now = new Date(),
): Promise<string[]> {
  const ids = users.filter((u) => u.plan === "FREE" && proTrialOpenTo(u.id)).map((u) => u.id);
  if (ids.length === 0) return [];
  const rows = await prisma.user.findMany({
    where: { id: { in: ids }, proTrialEndsAt: { gt: now } },
    select: { id: true },
  });
  return rows.map((row) => row.id);
}
