import { apiFetch } from "./api";
import { goToBillingUrl } from "./billing-navigation";
import { isAlreadySubscribedRefusal, parseApiError } from "./entitlement";
import { PRO_PRICE_WEB_CENTS } from "./pricing";

/**
 * Start the Pro checkout from anywhere in the app (the in-app Pro moments,
 * paid-launch B1/B3/B4, /billing, the paywall, Settings): the one
 * POST /api/billing/checkout. Paddle answers with our own /billing?_ptxn=… URL,
 * where Paddle.js opens the overlay. The URL comes from an API response, so it
 * passes the open-redirect guard first; inside the Windows Tauri shell it opens
 * in the system browser (B8, goToBillingUrl).
 *
 * The request names the price this page shows, and nobody is sent to a checkout
 * whose answer does not name the same one. While the pages, the server and the
 * price at Paddle change one after the other, that is `notReady`: the buyer is
 * asked to try again in a few minutes and never meets another price.
 */
export type CheckoutOutcome =
  /** This tab is navigating to the checkout. */
  | "navigating"
  /** The system browser has the checkout; this window stays where it is. */
  | "external"
  /** The account already has a subscription (409 ALREADY_SUBSCRIBED). */
  | "alreadySubscribed"
  | "unsafe"
  /** The server answered, but not with this price: a change is under way, or a fault. */
  | "notReady"
  /** No answer, or the browser could not be opened. */
  | "failed";

export async function startProCheckout(): Promise<CheckoutOutcome> {
  let answer: { url?: string; priceCents?: number };
  try {
    answer = await apiFetch<{ url?: string; priceCents?: number }>("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan: "PRO", priceCents: PRO_PRICE_WEB_CENTS }),
    });
  } catch (err) {
    if (isAlreadySubscribedRefusal(err)) return "alreadySubscribed";
    return parseApiError(err) ? "notReady" : "failed";
  }
  if (answer.priceCents !== PRO_PRICE_WEB_CENTS) return "notReady";
  return goToBillingUrl(answer.url);
}
