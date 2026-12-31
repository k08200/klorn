/**
 * Extra AI usage (EXTRA_USAGE_ENABLED): 10 USD once buys 5 USD of AI at list
 * cost. It is used only when the week's amount is used up, lasts until it is
 * used, and serves an account with a paid plan of its own; for an account that
 * went back to Free it waits.
 *
 * The balance is User.extraUsageCents. What it pays for is marked in the day's
 * ledger row (extraCents) and taken out of the week again, so a week that ran on
 * extra usage leaves mail sorting the room it always had. While there is a
 * balance the daily brake does not stop the account: that is what was paid for.
 *
 * Paddle only. A purchase is stored under its transaction id, in one
 * transaction with the balance: a repeated webhook gives nothing twice. The flag
 * closes the sale, never the use of what somebody already paid for.
 */

import { extraUsageOpenTo } from "../config.js";
import { prisma } from "../db.js";
import { captureError } from "../sentry.js";
import { createPaddleCheckout, isPaddleConfigured } from "./paddle.js";
import { planPriceId } from "./plan-prices.js";
import { PAID_PLANS } from "./stripe.js";

/** What one purchase gives, in US cents of AI at list cost. */
export const EXTRA_USAGE_GRANT_CENTS = 500;

/** Marks the purchase on Paddle's transaction, so that one at a wrong price is noticed. */
export const EXTRA_USAGE_KIND = "extra_usage";

/** Whether this account may buy it now. `plan` is the own plan: a trial or a seat buys none. */
export function extraUsageOnSaleTo(userId: string, plan: string): boolean {
  return (
    extraUsageOpenTo(userId) &&
    isPaddleConfigured() &&
    planPriceId("extra") !== null &&
    // effective-tier: own plan
    PAID_PLANS.has(plan)
  );
}

export async function extraUsageCheckoutUrl(user: { id: string; email: string }): Promise<string> {
  return createPaddleCheckout({
    userId: user.id,
    email: user.email,
    priceId: planPriceId("extra") ?? undefined,
    kind: EXTRA_USAGE_KIND,
  });
}

/** The balance that may be used: none without a paid plan of one's own. */
export function usableExtraCents(user: { plan: string; extraUsageCents?: number | null }): number {
  // effective-tier: own plan
  return PAID_PLANS.has(user.plan) ? Math.max(0, user.extraUsageCents ?? 0) : 0;
}

/**
 * Pays up to `cents` of today's use from the balance and says how much it was.
 * Two calls at once cannot take the same cent: the balance is only lowered while
 * it still holds what is taken.
 */
export async function takeExtraUsage(
  userId: string,
  dayKey: string,
  cents: number,
): Promise<number> {
  if (cents <= 0) return 0;
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { extraUsageCents: true },
    });
    const taken = Math.min(cents, user?.extraUsageCents ?? 0);
    if (taken <= 0) return 0;
    const { count } = await tx.user.updateMany({
      where: { id: userId, extraUsageCents: { gte: taken } },
      data: { extraUsageCents: { decrement: taken } },
    });
    if (count === 0) return 0;
    await tx.llmCostLedger.update({
      where: { userId_dayKey: { userId, dayKey } },
      data: { extraCents: { increment: taken } },
      select: { id: true },
    });
    return taken;
  });
}

interface PaidTransaction {
  id?: string;
  customer_id?: string;
  custom_data?: { userId?: string; kind?: string } | null;
  items?: Array<{ price?: { id?: string } | null; quantity?: number }> | null;
}

/** How many times the extra usage was bought in a transaction; 0 = it is about something else. */
function timesBought(data: PaidTransaction): number {
  const priceId = planPriceId("extra");
  if (!priceId) return 0;
  return (data.items ?? [])
    .filter((item) => item.price?.id === priceId)
    .reduce((sum, item) => sum + Math.max(1, Math.floor(item.quantity ?? 1)), 0);
}

function reportUncredited(why: string, data: PaidTransaction): void {
  captureError(new Error(`extra usage was paid for and not credited: ${why}`), {
    tags: { scope: "billing.extra-usage" },
    extra: { transactionId: data.id, customer: data.customer_id },
  });
}

async function buyerOf(data: PaidTransaction): Promise<{ id: string } | null> {
  const id = data.custom_data?.userId;
  const byId = id ? await prisma.user.findUnique({ where: { id }, select: { id: true } }) : null;
  if (byId || !data.customer_id) return byId;
  return prisma.user.findFirst({
    where: { paddleCustomerId: data.customer_id },
    select: { id: true },
  });
}

/**
 * Paddle's `transaction.completed`. Every subscription payment sends one too and
 * is none of this module's business. Money that cannot be credited is reported.
 */
export async function creditExtraUsage(data: PaidTransaction): Promise<void> {
  const times = timesBought(data);
  if (times === 0) {
    if (data.custom_data?.kind === EXTRA_USAGE_KIND) reportUncredited("unknown price", data);
    return;
  }
  const buyer = await buyerOf(data);
  if (!data.id || !buyer) return reportUncredited("unknown account", data);
  const grantedCents = times * EXTRA_USAGE_GRANT_CENTS;
  try {
    await prisma.$transaction([
      prisma.extraUsagePurchase.create({
        data: { transactionId: data.id, userId: buyer.id, grantedCents },
      }),
      prisma.user.update({
        where: { id: buyer.id },
        data: { extraUsageCents: { increment: grantedCents } },
        select: { id: true },
      }),
    ]);
  } catch (err) {
    // The same transaction again: it is credited already.
    if ((err as { code?: string })?.code !== "P2002") throw err;
  }
}
