import { apiFetch } from "./api";
import { isSafeBillingRedirect } from "./billing-redirect";
import { isAlreadySubscribedRefusal } from "./entitlement";

/**
 * Start the Pro checkout from anywhere in the app (the in-app Pro moments,
 * paid-launch B1/B3/B4): the same POST /api/billing/checkout /billing makes.
 * Paddle answers with our own /billing?_ptxn=… URL, where Paddle.js opens the
 * overlay. The URL comes from an API response, so it passes the open-redirect
 * guard first.
 */
export type CheckoutOutcome =
  /** This tab is navigating to the checkout. */
  | "navigating"
  /** The account already has a subscription (409 ALREADY_SUBSCRIBED). */
  | "alreadySubscribed"
  | "unsafe"
  | "failed";

export async function startProCheckout(): Promise<CheckoutOutcome> {
  let url: string | undefined;
  try {
    ({ url } = await apiFetch<{ url: string }>("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan: "PRO" }),
    }));
  } catch (err) {
    return isAlreadySubscribedRefusal(err) ? "alreadySubscribed" : "failed";
  }
  if (!url || !isSafeBillingRedirect(url, window.location.origin)) return "unsafe";
  window.location.href = url;
  return "navigating";
}
