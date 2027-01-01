/**
 * What Max costs. It is sold at a launch price; from 1 April 2027 (US Pacific)
 * new buyers pay the regular one, and whoever bought before keeps theirs. The
 * change is a setting: PADDLE_MAX_PRICE_ID takes the regular price's id, and the
 * launch one moves to PADDLE_MAX_PRICE_IDS_OLD.
 *
 * So the pages do not claim an amount of their own: they show what the price in
 * the setting charges, read from Paddle here. The launch words and the
 * struck-through regular price stand beside it only while both are true.
 */

import { plansV2OpenTo } from "../config.js";
import { isPaddleConfigured } from "./paddle.js";
import { fetchPaddlePrice } from "./paddle-price-check.js";
import { planPriceId } from "./plan-prices.js";
import { PLANS, stripe } from "./stripe.js";

const KEEP_MS = 60 * 60 * 1000;
/** After no answer, so that an unreachable Paddle does not slow every page down. */
const RETRY_MS = 5 * 60 * 1000;

let last: { priceId: string; cents: number | null; readAt: number } | null = null;

/** The amount of a monthly price in US dollars, in cents; null for anything else. */
export function monthlyUsdCents(price: unknown): number | null {
  const { unit_price: unit, billing_cycle: cycle } = (price ?? {}) as {
    unit_price?: { amount?: unknown; currency_code?: unknown };
    billing_cycle?: { interval?: unknown; frequency?: unknown } | null;
  };
  const cents = Number(unit?.amount);
  if (unit?.currency_code !== "USD" || cycle?.interval !== "month") return null;
  return Number(cycle.frequency) === 1 && Number.isInteger(cents) && cents > 0 ? cents : null;
}

/** Keep an amount that the boot check or a price webhook has just seen. */
export function noteMaxPrice(price: unknown, now = Date.now()): void {
  const priceId = planPriceId("max");
  if (!priceId || (price as { id?: unknown } | null)?.id !== priceId) return;
  last = { priceId, cents: monthlyUsdCents(price), readAt: now };
}

/** What a new Max buyer pays a month, in cents; null when there is no price or no answer. */
export async function maxPriceCents(opts: { fresh?: boolean } = {}): Promise<number | null> {
  const priceId = planPriceId("max");
  if (!priceId || !(process.env.PADDLE_API_KEY ?? "").trim()) return null;
  if (last?.priceId === priceId && !opts.fresh) {
    const age = Date.now() - last.readAt;
    if (age < (last.cents === null ? RETRY_MS : KEEP_MS)) return last.cents;
  }
  const body = (await fetchPaddlePrice(priceId)) as { data?: unknown } | null;
  const cents = body === null ? null : monthlyUsdCents(body.data);
  // An outage keeps the amount that was read last.
  if (cents !== null || last?.priceId !== priceId) last = { priceId, cents, readAt: Date.now() };
  else last = { ...last, readAt: Date.now() };
  return last.cents;
}

/** Max can be bought: the new plans are open to the user and it has a price at the provider. */
export function maxOnSaleTo(userId: string): boolean {
  if (!plansV2OpenTo(userId)) return false;
  return isPaddleConfigured() ? planPriceId("max") !== null : Boolean(stripe && PLANS.MAX.priceId);
}
