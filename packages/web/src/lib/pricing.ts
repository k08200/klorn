/**
 * The displayed Pro price, in one place.
 *
 * It used to be a string literal in three components, each carrying a comment
 * telling the next reader to keep the others in sync. They drifted anyway: on
 * 2026-08-12 the app advertised $7.99 while the Paddle price, the Terms page
 * and both landings all said $8.99 — an advertised price that did not match
 * what the customer would actually be charged.
 *
 * Anything user-facing that quotes a price imports from here.
 */

/**
 * Web checkout, billed through Paddle.
 *
 * Raised from $8.99 to $29.99 on 2026-10-14 (founder): the category sits at $30
 * (Fyxer, Superhuman, Shortwave) and the old number read as a toy. Lowered to
 * $19.99 with the plans of 31 December 2026 (founder).
 *
 * Anyone already subscribed at $8.99 keeps that price until Paddle is told
 * otherwise, and raising an existing subscriber's price needs its own notice.
 * Check Paddle for live subscriptions before assuming there are none — a live
 * transaction was verified on 2026-08-22.
 *
 * This string must match the amount on the Paddle price behind
 * PADDLE_PRO_PRICE_ID. They are not wired together: Paddle owns the amount,
 * this owns what the page claims, and on 2026-08-12 they disagreed in
 * production for long enough to advertise a price nobody was charged.
 */
export const PRO_PRICE_WEB = "$19.99";

/**
 * In-app purchase on iOS/Android. Higher because the store takes a cut.
 *
 * NOT derived from the web price: store pricing is tier-based, so this has to
 * match the tier actually configured in App Store Connect / Play Console.
 *
 * Moved $9.99 → $34.99 with the web raise on 2026-10-14. At $9.99 the native
 * paywall was quoting a third of the web price, which is not a discount, it is
 * two different public prices for one product. $34.99 is a real Apple price
 * point above the web price of that day; IAP is dark until a RevenueCat key exists (see
 * iapAvailable()), so nothing can be bought at this number yet — but the tier
 * must be created in App Store Connect / Play Console BEFORE it goes live, or
 * the store charges whatever its own tier says and this string is a lie.
 */
export const PRO_PRICE_NATIVE = "$34.99";

/**
 * The plans of 31 December 2026 (PLANS_V2_ENABLED), a month, on the web. Shown
 * only where the API says the new plans are open to the user, so the app changes
 * at the moment the server does. api billing/plan-prices.ts holds Paddle to the
 * same amounts (web-plans-v2.test.ts compares the two).
 */
export const NEW_PRO_PRICE_WEB = "$19.99";
/** Extra AI usage, once (api billing/plan-prices.ts "extra"). */
export const EXTRA_USAGE_PRICE = "$10";

/**
 * The struck-through price beside Pro: what Pro really cost from 14 October 2026
 * until the change, and never any other amount. FORMER_PRO_PRICE_UNTIL is the last day it is shown, in UTC; after it
 * the plan shows its price alone. website/pro-price.js carries the same two
 * values for the public pages (check-price-consistency.mjs compares them).
 */
export const FORMER_PRO_PRICE = "$29.99";
export const FORMER_PRO_PRICE_UNTIL = "2027-03-31";

export function formerProPrice(now: Date): string | null {
  const end = Date.parse(`${FORMER_PRO_PRICE_UNTIL}T23:59:59.999Z`);
  return now.getTime() <= end ? FORMER_PRO_PRICE : null;
}

/**
 * Max a month: sold at the launch price, beside the regular one struck through,
 * until 1 April 2027, midnight US Pacific. From then on new buyers pay the
 * regular price. It was never charged before, so no text may call it a former
 * price. The same three values stand in website/pro-price.js and in the API
 * (billing/plan-prices.ts); no screen shows the date.
 */
export const MAX_PRICE_WEB = "$49.99";
export const MAX_REGULAR_PRICE = "$59.99";
export const MAX_LAUNCH_ENDS_AT = "2027-04-01T07:00:00Z";

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export interface MaxPrice {
  price: string;
  cents: number;
  /** The regular price to strike through beside it, with the launch words; null = none. */
  regular: string | null;
}

/**
 * What the Max card shows. `chargedCents` is what the price at the provider
 * charges (status maxPriceCents) and always wins. Unknown, it is the launch
 * price until the end and the regular one after it, never less than is charged.
 */
export function maxPrice(chargedCents: number | null | undefined, now: Date): MaxPrice {
  const launch = now.getTime() < Date.parse(MAX_LAUNCH_ENDS_AT);
  const assumed = launch ? MAX_PRICE_WEB : MAX_REGULAR_PRICE;
  const price = chargedCents ? dollars(chargedCents) : assumed;
  return {
    price,
    cents: Math.round(Number(price.slice(1)) * 100),
    regular: launch && price === MAX_PRICE_WEB ? MAX_REGULAR_PRICE : null,
  };
}

/** The price to show for the surface the user is on. */
export function proPrice(native: boolean, newPlans = false): string {
  if (native) return PRO_PRICE_NATIVE;
  return newPlans ? NEW_PRO_PRICE_WEB : PRO_PRICE_WEB;
}
