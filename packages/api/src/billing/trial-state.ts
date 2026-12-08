/**
 * The personal subscription as the trial lifecycle sees it (paid-launch B5).
 *
 * Paddle's `next_billed_at` on a trialing subscription IS the trial end: Paddle
 * moves the trial by changing that date ("Change the next billing date against
 * a trialing subscription to extend or cut short the trial period",
 * https://developer.paddle.com/build/trials/update-trials). The webhook stores
 * it as `subscriptionRenewsAt`. While a cancel is scheduled Paddle nulls
 * `next_billed_at`, and the date access ends is `subscriptionCancelAt`
 * (routes/webhook.ts) — so a trial with a pending cancel still has an end.
 *
 * No new column: the two dates the webhook already keeps carry the trial end.
 */

/** The User columns this module reads. */
export interface SubscriptionFields {
  subscriptionStatus: string | null;
  subscriptionRenewsAt: Date | null;
  subscriptionCancelAt: Date | null;
}

/** `/api/auth/me` → `subscription`. */
export interface SubscriptionSummary {
  /** Paddle's status as stored (trialing, active, past_due, paused, canceled). */
  status: string;
  /** ISO end of the free trial while trialing; null otherwise. */
  trialEndsAt: string | null;
  /** Paddle bills at the next date: a renewal date is set and no cancel is scheduled. */
  willRenew: boolean;
}

/** When the free trial ends, or null when the subscription is not trialing. */
export function trialEndOf(sub: SubscriptionFields): Date | null {
  if (sub.subscriptionStatus !== "trialing") return null;
  return sub.subscriptionRenewsAt ?? sub.subscriptionCancelAt ?? null;
}

/** The `/me` view of the personal subscription; null when there has never been one. */
export function subscriptionSummary(sub: SubscriptionFields): SubscriptionSummary | null {
  if (!sub.subscriptionStatus) return null;
  const trialEnd = trialEndOf(sub);
  return {
    status: sub.subscriptionStatus,
    trialEndsAt: trialEnd ? trialEnd.toISOString() : null,
    willRenew: Boolean(sub.subscriptionRenewsAt) && !sub.subscriptionCancelAt,
  };
}
