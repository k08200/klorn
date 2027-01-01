/**
 * Which plan somebody paid for, by the price or store product on the event, and
 * what a billing event may do to User.plan. The three webhooks (Paddle, Stripe,
 * RevenueCat) ask here, so that none of them can answer differently.
 *
 * With PLANS_V2_ENABLED there are two plans to buy, and the rule is: an event
 * about a price Klorn does not know changes no plan, up or down, and is
 * reported. While the flag is closed to the user there is only Pro to buy, so an
 * unknown price on a store or Stripe event still means Pro, and is reported.
 */

import { plansV2OpenTo } from "../config.js";
import { higherTier, normalizeTier } from "../org/effective-tier.js";
import { captureError } from "../sentry.js";
import { oldMaxPriceIds, oldProPriceIds, planPriceId } from "./plan-prices.js";
import { PAID_PLANS, PLANS } from "./stripe.js";

export type SoldPlan = "PRO" | "MAX" | "TEAM";
export type BillingProvider = "paddle" | "stripe" | "revenuecat";

function idsIn(name: string, fallback: string): string[] {
  const ids = (process.env[name] ?? "").split(",").map((id) => id.trim());
  const set = ids.filter(Boolean);
  return set.length > 0 ? set : [fallback];
}

/** The plan a Paddle price sells, or null. Extra usage is no plan. */
export function planOfPaddlePrice(priceId: string | null | undefined): SoldPlan | null {
  if (!priceId) return null;
  if (priceId === planPriceId("max") || oldMaxPriceIds().includes(priceId)) return "MAX";
  if (priceId === planPriceId("pro") || oldProPriceIds().includes(priceId)) return "PRO";
  return null;
}

export function planOfStripePrice(priceId: string | null | undefined): SoldPlan | null {
  if (!priceId) return null;
  for (const plan of ["TEAM", "MAX", "PRO"] as const) {
    if (priceId === PLANS[plan].priceId) return plan;
  }
  return null;
}

/**
 * The plan an App Store or Play product sells. Google's ids carry the base plan
 * after a colon ("klorn_pro_monthly:monthly"), which says nothing about the plan.
 */
export function planOfStoreProduct(productId: string | null | undefined): SoldPlan | null {
  const product = (productId ?? "").split(":")[0].trim();
  if (!product) return null;
  if (idsIn("REVENUECAT_MAX_PRODUCT_IDS", "klorn_max_monthly").includes(product)) return "MAX";
  if (idsIn("REVENUECAT_PRO_PRODUCT_IDS", "klorn_pro_monthly").includes(product)) return "PRO";
  return null;
}

/** The highest plan among a subscription's items, or null when none is known. */
export function planOfPaddleItems(
  items: ReadonlyArray<{ price?: { id?: string } | null }> | null | undefined,
): SoldPlan | null {
  const plans = (items ?? []).map((item) => planOfPaddlePrice(item.price?.id));
  return plans.reduce(
    (best, plan) => (plan && best ? (higherTier(best, plan) as SoldPlan) : (plan ?? best)),
    null,
  );
}

function reportUnknown(provider: BillingProvider, userId: string, price: string | null): void {
  captureError(new Error("billing event for a price Klorn does not know"), {
    tags: { scope: `billing.unknown-price.${provider}` },
    extra: { userId, price: price ?? "none on the event" },
  });
}

/**
 * Whether a Paddle subscription event is about something Klorn sells as a plan.
 * An event about any other price changes nothing at all and is reported. A
 * subscription the account already holds always counts, whatever its price: it
 * was taken once, and a forgotten PADDLE_PRO_PRICE_IDS_OLD must not take the plan
 * from somebody who pays.
 */
export function soldAsPlan(
  holder: { id: string; paddleSubscriptionId: string | null },
  event: { id?: string; items?: ReadonlyArray<{ price?: { id?: string } | null }> | null },
): boolean {
  if (event.id && holder.paddleSubscriptionId === event.id) return true;
  if (planOfPaddleItems(event.items)) return true;
  reportUnknown("paddle", holder.id, event.items?.[0]?.price?.id ?? null);
  return false;
}

/** The billing fields an event is judged against. */
export interface PayerRow {
  id: string;
  plan: string;
  paddleSubscriptionId?: string | null;
  subscriptionStatus?: string | null;
}

function paysThroughPaddle(user: PayerRow): boolean {
  return (
    Boolean(user.paddleSubscriptionId) &&
    (user.subscriptionStatus === "active" || user.subscriptionStatus === "trialing")
  );
}

/**
 * The plan to write for an event that says "this is paid", or null to leave the
 * plan as it is.
 */
export function planToGrant(opts: {
  provider: BillingProvider;
  user: PayerRow;
  sold: SoldPlan | null;
  /** The id on the event, for the report of an unknown one. */
  price: string | null;
  /** An older event delivered late: it must not undo a change between Pro and Max. */
  stale?: boolean;
}): SoldPlan | null {
  const { provider, user, sold } = opts;
  const newPlans = plansV2OpenTo(user.id);
  // Before the new plans only a subscription the account holds gets here unknown
  // from Paddle (soldAsPlan), and it stays Pro: nothing to report.
  if (!sold && (newPlans || provider !== "paddle")) reportUnknown(provider, user.id, opts.price);
  if (!newPlans) return sold ?? "PRO";
  // The plan that was bought, never an entitlement. effective-tier: not a gate
  if (!sold || (opts.stale && PAID_PLANS.has(user.plan))) return null;
  // Two providers for one account: a renewal in the app store must not lower
  // the Max that Paddle bills for.
  if (provider !== "paddle" && paysThroughPaddle(user)) {
    // effective-tier: not a gate
    return higherTier(sold, normalizeTier(user.plan)) === sold ? sold : null;
  }
  return sold;
}

/**
 * Whether an event that says "this is no longer paid" ends the account's plan.
 * With the flag open it must be about what the account has now: a comped Pro has
 * no subscription, and the end of an old one says nothing about a newer one.
 */
export function endsPlan(
  user: PayerRow,
  ended:
    | { provider: "paddle"; subscriptionId: string | null | undefined }
    | { provider: "stripe" }
    | { provider: "revenuecat"; product: string | null },
): boolean {
  if (!plansV2OpenTo(user.id)) return true;
  if (ended.provider === "paddle") {
    return Boolean(ended.subscriptionId) && user.paddleSubscriptionId === ended.subscriptionId;
  }
  if (paysThroughPaddle(user)) return false;
  if (ended.provider === "stripe") return true;
  const sold = planOfStoreProduct(ended.product);
  if (!sold) reportUnknown("revenuecat", user.id, ended.product);
  // effective-tier: not a gate
  return sold !== null && sold === user.plan;
}
