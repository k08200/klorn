import { apiFetch } from "./api";
import { goToBillingUrl } from "./billing-navigation";
import { apiErrorField, isAlreadySubscribedRefusal } from "./entitlement";

/**
 * Start the checkout of Pro (or Max) from anywhere in the app (the in-app Pro moments,
 * paid-launch B1/B3/B4, /billing, the paywall, Settings): the one
 * POST /api/billing/checkout. Paddle answers with our own /billing?_ptxn=… URL,
 * where Paddle.js opens the overlay. The URL comes from an API response, so it
 * passes the open-redirect guard first; inside the Windows Tauri shell it opens
 * in the system browser (B8, goToBillingUrl).
 */
export type CheckoutOutcome =
  /** This tab is navigating to the checkout. */
  | "navigating"
  /** The system browser has the checkout; this window stays where it is. */
  | "external"
  /** The account already has a subscription (409 ALREADY_SUBSCRIBED). */
  | "alreadySubscribed"
  /** Max costs another amount than the page showed (409 PRICE_CHANGED). */
  | "priceChanged"
  | "unsafe"
  | "failed";

/** `shownCents`: the price the page showed, so that no other one can be charged. */
export function startProCheckout(
  plan: "PRO" | "MAX" = "PRO",
  shownCents?: number,
): Promise<CheckoutOutcome> {
  return startCheckout("/api/billing/checkout", shownCents ? { plan, shownCents } : { plan });
}

/** Extra AI usage, once (api billing/extra-usage.ts). */
export function startExtraUsageCheckout(): Promise<CheckoutOutcome> {
  return startCheckout("/api/billing/extra-usage", {});
}

async function startCheckout(
  path: string,
  body: Record<string, string | number>,
): Promise<CheckoutOutcome> {
  let url: string | undefined;
  try {
    ({ url } = await apiFetch<{ url: string }>(path, {
      method: "POST",
      body: JSON.stringify(body),
    }));
  } catch (err) {
    if (apiErrorField(err, "code") === "PRICE_CHANGED") return "priceChanged";
    return isAlreadySubscribedRefusal(err) ? "alreadySubscribed" : "failed";
  }
  return goToBillingUrl(url);
}
