/**
 * Does Paddle bill what Klorn says for Max, for extra usage, and for the former
 * Pro and Max prices that people may still pay? The same guard as the Pro price
 * (paddle-price-check.ts), read once at boot and on every price.updated /
 * price.created webhook. It logs and alerts on a mismatch; it never throws and
 * never blocks anything. Unset settings make it a no-op.
 */

import { captureError } from "../sentry.js";
import { noteMaxPrice } from "./max-price.js";
import {
  comparePriceObject,
  fetchPaddlePrice,
  formatCents,
  type PriceComparison,
  type PriceExpectation,
} from "./paddle-price-check.js";
import {
  expectationForPlanPrice,
  expectedMaxCents,
  OLD_MAX_PRICES_ENV,
  OLD_PRO_PRICE_CENTS,
  OLD_PRO_PRICES_ENV,
  oldMaxPriceIds,
  oldProPriceIds,
  PLAN_PRICES,
  planPriceId,
} from "./plan-prices.js";

/** Nobody buys a former price any more, so its trial says nothing; its amount is still billed. */
const OLD_PRO: PriceExpectation = {
  cents: OLD_PRO_PRICE_CENTS,
  label: `${formatCents(OLD_PRO_PRICE_CENTS)} a month`,
  interval: "month",
  trialDays: null,
  envName: OLD_PRO_PRICES_ENV,
};

const OLD_MAX: PriceExpectation = {
  cents: PLAN_PRICES.max.cents,
  label: `${formatCents(PLAN_PRICES.max.cents)} a month`,
  interval: "month",
  trialDays: null,
  envName: OLD_MAX_PRICES_ENV,
};
const FORMER: ReadonlySet<PriceExpectation> = new Set([OLD_PRO, OLD_MAX]);

interface ConfiguredPrice {
  priceId: string;
  expected: PriceExpectation;
}

/** Every configured price this file answers for. The Pro price in use has its own check. */
function configuredPrices(): ConfiguredPrice[] {
  const pro = planPriceId("pro");
  const prices: ConfiguredPrice[] = [];
  for (const kind of ["max", "extra"] as const) {
    const priceId = planPriceId(kind);
    if (priceId) prices.push({ priceId, expected: expectationForPlanPrice(kind) });
  }
  for (const priceId of oldProPriceIds()) {
    if (priceId !== pro) prices.push({ priceId, expected: OLD_PRO });
  }
  for (const priceId of oldMaxPriceIds()) {
    if (priceId !== planPriceId("max")) prices.push({ priceId, expected: OLD_MAX });
  }
  return prices;
}

/** Max has two amounts, one after the other: which one this price may charge today. */
function forToday(configured: ConfiguredPrice, price: unknown): ConfiguredPrice {
  if (configured.expected.envName !== PLAN_PRICES.max.envName) return configured;
  noteMaxPrice(price);
  const cents = expectedMaxCents(price, new Date());
  const label = `${formatCents(cents)} a month`;
  return { ...configured, expected: { ...configured.expected, cents, label } };
}

/** An archived price still bills the people who are on it. Only new sales need an active one. */
function compare(price: unknown, expected: PriceExpectation): PriceComparison {
  const live =
    FORMER.has(expected) && typeof price === "object" && price !== null
      ? { ...price, status: "active" }
      : price;
  return comparePriceObject(live, expected);
}

function report(result: PriceComparison, price: ConfiguredPrice, scope: string, what = ""): void {
  const subject = [`[PADDLE] ${price.expected.envName} ${price.priceId}`, what]
    .filter(Boolean)
    .join(" ");
  if (result.ok) {
    console.log(`${subject} matches ${price.expected.label}.`);
    return;
  }
  const summary = `${subject} does not match ${price.expected.label}: ${result.problems.join(" | ")}`;
  if (process.env.PADDLE_ENV === "sandbox") {
    console.log(`${summary} (sandbox, not an alert)`);
    return;
  }
  console.error(summary);
  captureError(new Error(summary), {
    tags: { scope },
    extra: { priceId: price.priceId, problems: result.problems },
  });
}

export interface PlanPriceCheck {
  envName: string;
  priceId: string;
  /** null when Paddle could not be read: "no answer", never "they agree". */
  result: PriceComparison | null;
}

/** Read each configured price once and report any disagreement. Never throws. */
export async function checkPlanPaddlePrices(
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<PlanPriceCheck[]> {
  if (!(process.env.PADDLE_API_KEY ?? "").trim()) return [];
  const checks: PlanPriceCheck[] = [];
  for (const configured of configuredPrices()) {
    const body = await fetchPaddlePrice(configured.priceId, opts.fetchImpl);
    const data = (body as { data?: unknown } | null)?.data;
    const price = body === null ? configured : forToday(configured, data);
    const result = body === null ? null : compare(data, price.expected);
    if (result) report(result, price, "billing.paddle.plan_price_mismatch");
    checks.push({ envName: price.expected.envName, priceId: price.priceId, result });
  }
  return checks;
}

/** Check a price webhook. Null when the event is not about one of these prices. */
export function checkPlanPaddlePriceEvent(opts: {
  eventType: string;
  data: unknown;
}): PriceComparison | null {
  if (opts.eventType !== "price.updated" && opts.eventType !== "price.created") return null;
  const eventPriceId = (opts.data as { id?: unknown } | null)?.id;
  const configured = configuredPrices().find((candidate) => candidate.priceId === eventPriceId);
  if (!configured) return null;
  const price = forToday(configured, opts.data);
  const result = compare(opts.data, price.expected);
  report(result, price, "billing.paddle.plan_price_edited_mismatch", "was edited and");
  return result;
}
