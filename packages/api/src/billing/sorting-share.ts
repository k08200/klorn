/**
 * The part of an AI limit that only mail sorting may use, so that chat and the
 * other work stop before sorting has to.
 *
 * SORTING_SHARE_PERCENT says it as a share of the account's own limit, which
 * suits every limit: the same 20 leaves a Free account 2¢ a day and a paid one
 * 20¢. Set, it takes the place of JUDGE_BUDGET_RESERVE_CENTS, a fixed amount
 * that is half of a Free account's day and a sliver of a large one. Both are
 * off by default. Leaf module: cost-guard.ts, quota-limiter.ts and the queues
 * that hold back for sorting all read it here.
 */

import { JUDGE_BUDGET_RESERVE_CENTS, SORTING_SHARE_PERCENT } from "../config.js";

/** Never more than half: past that the other work looks broken, not limited. */
const MAX_SHARE = 0.5;

/** True when any part of a limit is kept for sorting. */
export function sortingShareOn(): boolean {
  return SORTING_SHARE_PERCENT > 0 || JUDGE_BUDGET_RESERVE_CENTS > 0;
}

/**
 * What only sorting may use of `limitCents`. `days` is how many days the limit
 * runs for: the fixed amount is a daily one.
 */
export function sortingShareCents(limitCents: number, days = 1): number {
  if (limitCents <= 0 || !sortingShareOn()) return 0;
  const most = Math.floor(limitCents * MAX_SHARE);
  if (SORTING_SHARE_PERCENT <= 0) return Math.min(JUDGE_BUDGET_RESERVE_CENTS * days, most);
  // A share that rounds to nothing would switch the protection off unseen.
  const share = Math.max(1, Math.floor((limitCents * SORTING_SHARE_PERCENT) / 100));
  return Math.min(share, most);
}
