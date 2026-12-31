import type { Locale } from "./i18n";
import { formatBillingDate } from "./subscription";

/**
 * Where to send the browser once a Paddle checkout completes, and how the
 * billing page confirms the purchase afterwards.
 *
 * The billing page used to call `window.location.reload()`. That reloads the
 * SAME url — and after a hosted checkout that url still carries the
 * `_ptxn=txn_...` param Paddle's default payment link put there. Paddle.js
 * re-detects the param on the fresh page, reopens the overlay for the
 * already-completed transaction, fires `checkout.completed` again, and reloads
 * again: an infinite loop the customer hits immediately after paying
 * (observed on a live sandbox purchase, 2026-08-13).
 *
 * Stripping `_ptxn` is what breaks the cycle, so the reload has to go through
 * here. Every other param and the hash are preserved — the caller may be deep
 * in a filtered view and should land back where it was.
 *
 * The return url also carries `checkout=done`. The Pro grant arrives by
 * webhook, which can land after the page reloads; without the marker the page
 * showed a FREE plan and the button that starts Pro again to someone who had
 * just paid. With it the page polls /api/billing/status and says what is
 * happening until the subscription shows up.
 */

/** Paddle's default-payment-link transaction param. */
const CHECKOUT_PARAM = "_ptxn";
/** Our marker: this page load is the return from a completed checkout. */
const RETURN_PARAM = "checkout";
const RETURN_VALUE = "done";

export function checkoutReturnUrl(currentUrl: string): string {
  let url: URL;
  try {
    url = new URL(currentUrl);
  } catch {
    // Not parseable — reloading an unknown url is worse than doing nothing
    // useful, so fall back to the billing page itself.
    return `/billing?${RETURN_PARAM}=${RETURN_VALUE}`;
  }
  url.searchParams.delete(CHECKOUT_PARAM);
  url.searchParams.set(RETURN_PARAM, RETURN_VALUE);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** True when this page load is the return from a completed checkout. */
export function isCheckoutReturn(params: { get(name: string): string | null }): boolean {
  return params.get(RETURN_PARAM) === RETURN_VALUE;
}

/**
 * The current url without the marker, once the page has read it: a reload or
 * a shared link must not restart the confirmation for someone who did not
 * just pay.
 */
export function withoutCheckoutMarker(currentUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(currentUrl);
  } catch {
    return null;
  }
  if (!url.searchParams.has(RETURN_PARAM)) return null;
  url.searchParams.delete(RETURN_PARAM);
  return `${url.pathname}${url.search}${url.hash}`;
}

interface CheckoutStatus {
  subscriptionStatus?: string | null;
  renewsAt?: string | null;
}

/** The webhook has applied the subscription: Pro is on. */
export function isProConfirmed(status: CheckoutStatus): boolean {
  return status.subscriptionStatus === "active" || status.subscriptionStatus === "trialing";
}

/**
 * The confirmation line once Pro is on, as a translation key + {date}:
 * "Pro is active · trial until {date}" during the trial (the date is the
 * first charge), "Pro is active · renews {date}" otherwise.
 */
export function checkoutConfirmationLine(
  status: CheckoutStatus,
  locale: Locale,
): { key: string; date?: string } {
  const date = formatBillingDate(status.renewsAt, locale);
  if (!date) return { key: "billing.checkout.active" };
  return status.subscriptionStatus === "trialing"
    ? { key: "billing.checkout.activeTrial", date }
    : { key: "billing.checkout.activeRenews", date };
}

/**
 * Waits between /api/billing/status reads after a checkout: quick at first,
 * when the webhook usually lands, then backing off. 29.5 s in all.
 */
export const CHECKOUT_POLL_DELAYS_MS: readonly number[] = [
  1000, 1500, 2000, 3000, 4000, 5000, 6000, 7000,
];

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Read the status until Pro is confirmed or the schedule runs out. A failed
 * read is one more try, not the end: the page is mid-confirmation and a
 * transient 502 must not drop the user back to the trial button.
 */
export async function pollCheckoutStatus<T extends CheckoutStatus>(
  fetchStatus: () => Promise<T>,
  opts: {
    sleep?: (ms: number) => Promise<void>;
    delays?: readonly number[];
    /** The page was left: stop without another read. */
    isCancelled?: () => boolean;
    /** Every answer as it arrives, so the page renders the latest state. */
    onStatus?: (status: T) => void;
  } = {},
): Promise<{ confirmed: boolean; status: T | null }> {
  const sleep = opts.sleep ?? realSleep;
  const delays = opts.delays ?? CHECKOUT_POLL_DELAYS_MS;
  let last: T | null = null;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (attempt > 0) await sleep(delays[attempt - 1]);
    if (opts.isCancelled?.()) break;
    try {
      last = await fetchStatus();
      if (!opts.isCancelled?.()) opts.onStatus?.(last);
      if (isProConfirmed(last)) return { confirmed: true, status: last };
    } catch {
      // Next attempt; the last good answer (if any) is kept.
    }
    if (opts.isCancelled?.()) break;
  }
  return { confirmed: false, status: last };
}
