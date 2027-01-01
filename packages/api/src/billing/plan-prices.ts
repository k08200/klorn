/**
 * The prices of the plans, as the founder decided them on 31 Dec 2026
 * (docs/design/pricing-tiers.md): Pro 19.99 USD a month, Max 49.99 USD a month,
 * extra usage 10 USD once. The amounts a Paddle price must have, in one place:
 * scripts/paddle-prices.ts makes them, the boot check and the price webhook
 * (paddle-price-check.ts, paddle-plan-price-check.ts) hold Paddle to them.
 *
 * No price carries a trial. The free days are Klorn's own, without a card, so
 * whoever comes to a checkout pays from that day on.
 */

import type { PriceExpectation } from "./paddle-price-check.js";

export type PlanPriceKind = "pro" | "max" | "extra";

export interface PlanPrice {
  /** Written into the price's custom_data, so that a second run finds it. Never reuse one. */
  key: string;
  /** What the buyer reads at the checkout and on the receipt. */
  name: string;
  /** For the Paddle dashboard only. */
  description: string;
  cents: number;
  interval: "month" | "once";
  envName: string;
}

export const PLAN_PRICES: Record<PlanPriceKind, PlanPrice> = {
  pro: {
    key: "pro_monthly_1999",
    name: "Klorn Pro",
    description: "Klorn Pro, 19.99 USD a month, no trial on the price",
    cents: 1999,
    interval: "month",
    envName: "PADDLE_PRO_PRICE_ID",
  },
  max: {
    key: "max_monthly_4999",
    name: "Klorn Max",
    description: "Klorn Max, 49.99 USD a month, no trial on the price",
    cents: 4999,
    interval: "month",
    envName: "PADDLE_MAX_PRICE_ID",
  },
  extra: {
    key: "extra_usage_1000",
    name: "Klorn extra usage",
    description: "Klorn extra usage, 10.00 USD once",
    cents: 1000,
    interval: "once",
    envName: "PADDLE_EXTRA_USAGE_PRICE_ID",
  },
};

export const PLAN_PRICE_KINDS: readonly PlanPriceKind[] = ["pro", "max", "extra"];

/** The former Pro prices, by comma: subscriptions sold on them stay Pro. */
export const OLD_PRO_PRICES_ENV = "PADDLE_PRO_PRICE_IDS_OLD";

/** What Pro cost before, on every price in PADDLE_PRO_PRICE_IDS_OLD. */
export const OLD_PRO_PRICE_CENTS = 2999;
/** The same as a mail says it. Only the former price ever had a trial, so a trial that ends is charged this. */
export const OLD_PRO_PRICE = "$29.99";

export function planPriceId(kind: PlanPriceKind): string | null {
  return (process.env[PLAN_PRICES[kind].envName] ?? "").trim() || null;
}

export function oldProPriceIds(): string[] {
  const ids = (process.env[OLD_PRO_PRICES_ENV] ?? "").split(",").map((id) => id.trim());
  return [...new Set(ids.filter(Boolean))];
}

export function expectationForPlanPrice(kind: PlanPriceKind): PriceExpectation {
  const { cents, interval, envName } = PLAN_PRICES[kind];
  const often = interval === "once" ? "once" : `a ${interval}`;
  return { cents, label: `$${(cents / 100).toFixed(2)} ${often}`, interval, trialDays: 0, envName };
}
