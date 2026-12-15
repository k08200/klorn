/**
 * Account deletion stops the user's own Paddle subscription first
 * (user-deletion.ts). Once the account row is gone nothing in Klorn names the
 * subscription, so Paddle would keep charging a card for an account that no
 * longer exists. The cancel runs before anything that cannot be undone: when
 * it fails, nothing is deleted and the route answers 502 with
 * SUBSCRIPTION_CANCEL_FAILED, so the user can try again.
 *
 * The cancel takes effect at once, not at the period end as on the billing
 * page: the account is gone, Paddle refuses a period-end cancel on a paused
 * subscription, and keeps collecting a past_due one's overdue payment until
 * the period ends. A refused cancel is checked against Paddle's own record, so
 * a subscription that already bills no more (an earlier cancel, or a deletion
 * that failed later and is being retried) does not block the deletion.
 */

import { prisma } from "../db.js";
import { subscriptionBills } from "../org/effective-tier.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { cancelPaddleSubscription, PaddleApiError } from "./paddle.js";
import { getPaddleTeamSubscription } from "./paddle-team.js";

/** Each Paddle call may take this long, so a hung Paddle cannot hold the request. */
const PADDLE_TIMEOUT_MS = 10_000;

/** The code both deletion routes send when the subscription could not be cancelled. */
export const SUBSCRIPTION_CANCEL_FAILED = "SUBSCRIPTION_CANCEL_FAILED";

const USER_MESSAGE =
  "Your subscription could not be cancelled, so your account was not deleted. Try again later.";

/** The subscription still renews, so the account was kept. Carries nothing from Paddle. */
export class SubscriptionCancelError extends Error {
  readonly responseBody = { error: USER_MESSAGE, code: SUBSCRIPTION_CANCEL_FAILED } as const;

  constructor() {
    super("account deletion stopped: the subscription could not be cancelled");
    this.name = "SubscriptionCancelError";
  }
}

export async function cancelSubscriptionBeforeAccountDeletion(userId: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { paddleSubscriptionId: true, subscriptionStatus: true },
  });
  const subscriptionId = user?.paddleSubscriptionId;
  if (!subscriptionId || !subscriptionBills(user.subscriptionStatus)) return;
  try {
    await cancelPaddleSubscription(subscriptionId, {
      effectiveFrom: "immediately",
      timeoutMs: PADDLE_TIMEOUT_MS,
    });
    return;
  } catch (err) {
    if (await billsNoMore(subscriptionId, userId)) return;
    const label = "[USER-DELETION] Could not cancel the subscription; the account was kept";
    logDbFailure(label, err, { level: "error", ids: { userId } });
    captureDbFailure(label, err, { tags: { scope: "account-deletion.subscription", userId } });
    throw new SubscriptionCancelError();
  }
}

/**
 * Paddle's own record says the subscription will not charge again. False when
 * unreadable. getPaddleTeamSubscription is a plain GET /subscriptions/{id}, so
 * it reads a personal subscription as well as a team one.
 */
async function billsNoMore(subscriptionId: string, userId: string): Promise<boolean> {
  try {
    const live = await getPaddleTeamSubscription(subscriptionId, { timeoutMs: PADDLE_TIMEOUT_MS });
    if (live.status === "canceled") return true;
    // A period-end cancel stops renewals, but Paddle keeps collecting a
    // past_due subscription's overdue payment until it takes effect.
    return live.scheduledChange === "cancel" && live.status !== "past_due";
  } catch (err) {
    // Other failures: the cancel's own failure is the one reported.
    if (!(err instanceof PaddleApiError && err.status === 404)) return false;
    // Paddle has no such subscription (a sandbox leftover, say): it bills
    // nobody, and refusing would block this account's deletion for good.
    captureDbFailure(
      "[USER-DELETION] The stored subscription is not in Paddle; deleting anyway",
      err,
      {
        tags: { scope: "account-deletion.subscription-missing", userId },
      },
    );
    return true;
  }
}
