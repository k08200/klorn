import { apiFetch } from "./api";
import { goToBillingUrl } from "./billing-navigation";
import { isAlreadySubscribedRefusal } from "./entitlement";

/**
 * Start the Pro checkout from anywhere in the app (the in-app Pro moments,
 * paid-launch B1/B3/B4, /billing, the paywall, Settings): the one
 * POST /api/billing/checkout. Paddle answers with our own /billing?_ptxn=… URL,
 * where Paddle.js opens the overlay. The URL comes from an API response, so it
 * passes the open-redirect guard first; inside the Windows Tauri shell it opens
 * in the system browser and `onReturn` runs when the user comes back (B8).
 */
export type CheckoutOutcome =
  /** This tab is navigating to the checkout. */
  | "navigating"
  /** The system browser has the checkout; this window stays where it is. */
  | "external"
  /** The account already has a subscription (409 ALREADY_SUBSCRIBED). */
  | "alreadySubscribed"
  | "unsafe"
  | "failed";

export async function startProCheckout(
  opts: { onReturn?: () => void } = {},
): Promise<CheckoutOutcome> {
  let url: string | undefined;
  try {
    ({ url } = await apiFetch<{ url: string }>("/api/billing/checkout", {
      method: "POST",
      body: JSON.stringify({ plan: "PRO" }),
    }));
  } catch (err) {
    return isAlreadySubscribedRefusal(err) ? "alreadySubscribed" : "failed";
  }
  return goToBillingUrl(url, opts);
}
