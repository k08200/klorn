/**
 * A Paddle subscription whose Klorn account no longer exists is cancelled at
 * once. Account deletion cancels the subscription it knows about
 * (cancel-on-account-deletion.ts), but a checkout that completes, or whose
 * events land, after the account row is gone (the user deletes the account
 * right after paying) has nothing left to map to, and Paddle would bill the
 * deleted account for good.
 *
 * Only when every one of these holds:
 *   - the event carries a well-formed custom_data.userId (set at checkout,
 *     paddle.ts createPaddleCheckout), so Klorn itself sold this subscription;
 *   - no User row has that id, and none holds the event's Paddle customer or
 *     the subscription id itself (a subscription moved to a live account);
 *   - the subscription still bills (status other than canceled);
 *   - it is not a team subscription (org/seat-billing.ts owns those).
 * An event without custom_data is only reported, as before: it may be a
 * subscription the founder created by hand in Paddle.
 *
 * Nothing is cancelled unless PADDLE_CANCEL_ORPHANS_ENABLED is on (config.ts):
 * a database that is not the live one (staging, a restore) holds no account
 * for real subscribers either. Off, nothing here runs, not even a read, and
 * the webhook reports the event as before ("off").
 *
 * Re-cancelling is harmless: one checkout sends several events (created,
 * activated, updated), and a cancel Paddle refuses is checked against Paddle's
 * own record, so a subscription that already ended counts as done.
 */

import { paddleCancelOrphansEnabled } from "../config.js";
import { prisma } from "../db.js";
import { subscriptionBills } from "../org/effective-tier.js";
import { isTeamSubscription } from "../org/seat-billing.js";
import { captureDbFailure, logDbFailure } from "../report-db-failure.js";
import { cancelPaddleSubscription, PaddleApiError } from "./paddle.js";
import { getPaddleTeamSubscription, type TeamSubscriptionData } from "./paddle-team.js";

// Klorn user ids are uuids (@default(uuid())), as in routes/webhook.ts.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Each Paddle call runs inside the webhook request, which Paddle waits on for
 * a few seconds only. A cancel and the read after a refusal together stay
 * within that; a cancel that got no answer is not followed by a read.
 */
const PADDLE_TIMEOUT_MS = 2_000;

/**
 * off: cancelling is switched off; nothing was read or called. skipped: not
 * an orphan, nothing called. cancelled: the subscription bills no
 * more. reported: Paddle refused in a way a redelivery would not change; a
 * human has to look. retry: Paddle could not be reached; the webhook should
 * ask for the event again.
 */
export type OrphanCancelResult = "skipped" | "off" | "cancelled" | "reported" | "retry";

export async function cancelOrphanSubscription(
  eventId: string,
  data: TeamSubscriptionData,
): Promise<OrphanCancelResult> {
  if (!paddleCancelOrphansEnabled()) return "off";
  const deletedUserId = await orphanOwner(data);
  const subscriptionId = data.id;
  if (!deletedUserId || !subscriptionId) return "skipped";
  try {
    await cancelPaddleSubscription(subscriptionId, {
      effectiveFrom: "immediately",
      timeoutMs: PADDLE_TIMEOUT_MS,
    });
    console.warn(
      `[PADDLE] cancelled subscription ${subscriptionId} of deleted account ${deletedUserId} (event ${eventId})`,
    );
    return "cancelled";
  } catch (err) {
    const status = err instanceof PaddleApiError ? err.status : null;
    // An HTTP refusal may be a subscription that already ended; no answer at
    // all (a timeout, the network) leaves no time for a second call.
    if (status !== null && (await endedAtPaddle(subscriptionId))) return "cancelled";
    const retry = worthRetrying(status);
    const label = "[PADDLE] Could not cancel the subscription of a deleted account";
    logDbFailure(label, err, {
      level: "error",
      ids: { eventId, subscriptionId, userId: deletedUserId },
    });
    captureDbFailure(label, err, {
      tags: { scope: "paddle.webhook.orphan-cancel" },
      extra: { eventId, subscriptionId, userId: deletedUserId, retry },
    });
    return retry ? "retry" : "reported";
  }
}

/** The deleted account's id when the event's subscription has no owner left; null otherwise. */
async function orphanOwner(data: TeamSubscriptionData): Promise<string | null> {
  const userId = data.custom_data?.userId;
  if (typeof userId !== "string" || !UUID_RE.test(userId)) return null;
  if (!data.id || !subscriptionBills(data.status)) return null;
  if (await isTeamSubscription(data)) return null;
  const account = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (account) return null;
  if (data.customer_id) {
    const customer = await prisma.user.findFirst({
      where: { paddleCustomerId: data.customer_id },
      select: { id: true },
    });
    if (customer) return null;
  }
  const holder = await prisma.user.findFirst({
    where: { paddleSubscriptionId: data.id },
    select: { id: true },
  });
  if (holder) return null;
  return userId;
}

/** Paddle's own record says the subscription bills no more. False when unreadable. */
async function endedAtPaddle(subscriptionId: string): Promise<boolean> {
  try {
    const live = await getPaddleTeamSubscription(subscriptionId, { timeoutMs: PADDLE_TIMEOUT_MS });
    return live.status === "canceled";
  } catch (err) {
    // No such subscription bills nobody. Any other failure: the cancel's own
    // failure is the one reported.
    return err instanceof PaddleApiError && err.status === 404;
  }
}

/** Refusals a later delivery may not get: a key fixed meanwhile, a lock released. */
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([401, 403, 409, 429]);

/**
 * A timeout or network failure (no HTTP status), a rejected or under-scoped
 * API key (401, 403: fixed, the next delivery succeeds), a conflict such as a
 * pending change (409), a rate limit or a Paddle-side error may pass on a
 * later delivery; any other refusal will not.
 */
function worthRetrying(paddleStatus: number | null): boolean {
  return paddleStatus === null || RETRYABLE_STATUSES.has(paddleStatus) || paddleStatus >= 500;
}
