/**
 * Whether a Paddle subscription event is about a price that is sold as Pro: the
 * current one or a former one (plan-prices.ts). Every subscription that is not a
 * team's used to become Pro whatever it was for; now an unknown price changes
 * nothing and is reported.
 *
 * A subscription the account already holds stays Pro whatever its price: it was
 * taken as Pro once, and a forgotten PADDLE_PRO_PRICE_IDS_OLD must not take the
 * plan from somebody who pays.
 */

import { captureError } from "../sentry.js";
import { oldProPriceIds, planPriceId } from "./plan-prices.js";

export interface SoldItem {
  price?: { id?: string } | null;
}

export function isProPrice(priceId: string | null | undefined): boolean {
  return (
    Boolean(priceId) && (priceId === planPriceId("pro") || oldProPriceIds().includes(priceId ?? ""))
  );
}

export function soldAsPro(
  holder: { id: string; paddleSubscriptionId: string | null },
  event: { id?: string; items?: readonly SoldItem[] | null },
): boolean {
  if (event.id && holder.paddleSubscriptionId === event.id) return true;
  const prices = (event.items ?? []).map((item) => item.price?.id ?? null);
  if (prices.some(isProPrice)) return true;
  captureError(new Error("paddle subscription for a price Klorn does not sell as Pro"), {
    tags: { scope: "billing.unknown-price.paddle" },
    extra: { userId: holder.id, subscription: event.id ?? null, prices },
  });
  return false;
}
