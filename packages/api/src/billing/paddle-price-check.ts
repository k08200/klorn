/**
 * Does Paddle actually charge what the site advertises?
 *
 * Nothing else in this repo can answer that. `packages/web/src/lib/pricing.ts`
 * makes our own surfaces agree with each other, and
 * `.github/scripts/check-price-consistency.mjs` makes the static pages agree
 * with that constant — but the number that bills a real person lives on a
 * Paddle price object, outside the repo, editable from a dashboard.
 *
 * That gap is where both incidents happened:
 *
 *   2026-08-12 — the app advertised $7.99 while Paddle charged $8.99.
 *   2026-10-15 — the Paddle price was edited to $29.99 while every page still
 *   said $8.99. Customers were billed MORE than they were quoted, and we
 *   found out because the founder mentioned it.
 *
 * So this runs at boot, fetches the configured price, and says so when the two
 * disagree. It warns and returns — it never throws and never blocks startup.
 * A billing provider being briefly unreachable must not take the API down, and
 * the precedent here is the judge model gate: degrade, not amputate.
 */

import { logDbFailure } from "../report-db-failure.js";
import { captureError } from "../sentry.js";
import { expectationForPlanPrice, PLAN_PRICES } from "./plan-prices.js";

/** Minor units per major unit. Paddle returns amounts as integer cents. */
const CENTS_PER_DOLLAR = 100;

/** Every price surface promises this; the trial lives on the price object. */
const EXPECTED_TRIAL_DAYS = 7;

/** Paddle is not on the request path here; do not wait on it for long. */
const FETCH_TIMEOUT_MS = 10_000;

/**
 * Dollars in an advertised price string.
 *
 * Accepts both "$30" and the European "30 $" (trailing sign, decimal comma).
 * A dollar-first parser skips the latter in silence — which is how the de and
 * fr landings (retired 2026-11-17) came to disagree with their own price card
 * before 2026-10-14.
 */
export function parseAdvertisedAmount(price: string): number {
  const digits = String(price ?? "")
    .replace(/[^0-9.,]/g, "")
    .replace(",", ".");
  const parsed = Number(digits);
  if (!digits || !Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Unreadable advertised price: ${JSON.stringify(price)}`);
  }
  return parsed;
}

/** Minor units as a dollar string — 2950 is "$29.50", never "$29.5". */
export function formatCents(cents: number): string {
  return `$${(cents / CENTS_PER_DOLLAR).toFixed(2)}`;
}

export interface PriceComparison {
  ok: boolean;
  /** Every disagreement found, not just the first. */
  problems: string[];
}

/** What a price surface promises about one Paddle price object. */
export interface PriceExpectation {
  /** The amount quoted, in USD minor units. */
  cents: number;
  /** The amount as the surface writes it, for messages ("$29.99"). */
  label: string;
  /** How often it bills: "per month", "per year", or "once" for a one-time purchase. */
  interval: "month" | "year" | "once";
  /** The trial every surface promises, in days; 0 when the price must have none; null: not checked. */
  trialDays: number | null;
  /** The env var that wires this price, named when it is archived. */
  envName: string;
  /** Quantities checkout and seat changes send; the price must allow all of them. Unset: not checked. */
  quantity?: { min: number; max: number };
  /** Say nothing about a tax mode that leaves the choice to the account. */
  quiet?: boolean;
}

/**
 * Compare a Paddle price object against the advertised string.
 *
 * Pure, so the interesting cases are testable without a network or a key. The
 * `price` argument is deliberately `unknown`: it comes from a third party, and
 * a response shape we do not recognise must read as "cannot confirm", never as
 * "agrees".
 */
export function comparePaddlePrice(opts: { advertised: string; price: unknown }): PriceComparison {
  let advertisedAmount: number;
  try {
    advertisedAmount = parseAdvertisedAmount(opts.advertised);
  } catch (err) {
    return { ok: false, problems: [(err as Error).message] };
  }
  // Compared in integer cents. The advertised string is the one with a decimal
  // point, so it is the one converted; comparing dollars would make 29.99 a
  // float on both sides for no reason.
  return comparePriceObject(opts.price, {
    cents: Math.round(advertisedAmount * CENTS_PER_DOLLAR),
    label: opts.advertised,
    interval: "month",
    trialDays: EXPECTED_TRIAL_DAYS,
    envName: "PADDLE_PRO_PRICE_ID",
  });
}

/**
 * The configured Pro price against what may be sold as Pro right now: what the
 * pages say, or the reduced price that replaces it (plan-prices.ts).
 *
 * The switch from the old price to the new one has two halves that cannot land
 * in the same second, the setting on the server and the pages. While the pages
 * still quote the old amount both prices are right, because the new one never
 * bills above the quote; `note` says that the pages are to follow. Once the
 * pages quote the new amount, the old price is a mismatch like any other.
 */
export function compareProPaddlePrice(opts: {
  advertised: string;
  price: unknown;
}): PriceComparison & { note?: string } {
  const amount = Number((opts.price as PaddlePriceShape | null)?.unit_price?.amount);
  const next = PLAN_PRICES.pro;
  let advertisedCents: number;
  try {
    advertisedCents = Math.round(parseAdvertisedAmount(opts.advertised) * CENTS_PER_DOLLAR);
  } catch {
    return comparePaddlePrice(opts);
  }
  if (amount !== next.cents || advertisedCents < next.cents) return comparePaddlePrice(opts);
  const result = comparePriceObject(opts.price, expectationForPlanPrice("pro"));
  if (!result.ok || advertisedCents === next.cents) return result;
  return {
    ...result,
    note:
      `it is the new ${formatCents(next.cents)} price, without a trial, while the pages ` +
      `still say ${opts.advertised} and promise ${EXPECTED_TRIAL_DAYS} free days: publish the new pages now`,
  };
}

type PaddlePriceShape = {
  status?: unknown;
  tax_mode?: unknown;
  unit_price?: { amount?: unknown; currency_code?: unknown };
  billing_cycle?: { interval?: unknown; frequency?: unknown } | null;
  trial_period?: { interval?: unknown; frequency?: unknown } | null;
  quantity?: { minimum?: unknown; maximum?: unknown } | null;
};

/** Which quantities: a price allows 1–100 by default, and a seat count outside its range fails at Paddle. */
function quantityProblems(price: PaddlePriceShape, expected: PriceExpectation): string[] {
  if (!expected.quantity) return [];
  const min = Number(price.quantity?.minimum);
  const max = Number(price.quantity?.maximum);
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return ["Paddle price has no quantity range — cannot confirm every seat count can be bought"];
  }
  if (min <= expected.quantity.min && max >= expected.quantity.max) return [];
  return [
    `Paddle price allows quantities ${min}–${max}, but seats can be ${expected.quantity.min}–` +
      `${expected.quantity.max}: a seat count outside Paddle's range fails at checkout or on a seat change`,
  ];
}

/** What it charges: whole minor units, equal to the quoted amount. */
function amountProblems(price: PaddlePriceShape, expected: PriceExpectation): string[] {
  const rawAmount = price.unit_price?.amount;
  if (typeof rawAmount !== "string" && typeof rawAmount !== "number") {
    return ["Paddle price has no unit_price.amount — cannot confirm what is charged"];
  }
  const cents = Number(rawAmount);
  if (!Number.isFinite(cents) || !Number.isInteger(cents)) {
    return [`Paddle unit_price.amount is not whole minor units: ${String(rawAmount)}`];
  }
  if (cents === expected.cents) return [];
  const direction = cents > expected.cents ? "charges more than" : "charges less than";
  return [
    `Paddle ${direction} the site advertises: billing ${formatCents(cents)} ` +
      `against an advertised ${expected.label}.` +
      (cents > expected.cents
        ? " Customers are being billed above the price they were quoted."
        : ""),
  ];
}

/** How often: every surface names one cycle. */
function cycleProblems(price: PaddlePriceShape, expected: PriceExpectation): string[] {
  // $29.99 on a yearly cycle, or a null cycle (one-time charge), matches on
  // amount and is still the wrong product.
  const cycle = price.billing_cycle;
  if (expected.interval === "once") {
    if (!cycle) return [];
    return [
      `Paddle bills every ${String(cycle.frequency)} ${String(cycle.interval)}(s), ` +
        "but this is sold as a one-time purchase",
    ];
  }
  if (!cycle) {
    return [
      `Paddle price has no billing_cycle — it is a one-time charge, but every surface says per ${expected.interval}`,
    ];
  }
  if (cycle.interval !== expected.interval || Number(cycle.frequency) !== 1) {
    return [
      `Paddle bills every ${String(cycle.frequency)} ${String(cycle.interval)}(s), ` +
        `but every surface says per ${expected.interval}`,
    ];
  }
  return [];
}

/** With what trial, when one is promised. */
function trialProblems(price: PaddlePriceShape, expected: PriceExpectation): string[] {
  if (expected.trialDays === null) return [];
  // createPaddleCheckout sends only price_id and quantity, so a price without
  // a trial bills immediately while the pages promise seven free days.
  const trial = price.trial_period;
  if (expected.trialDays === 0) {
    if (!trial) return [];
    return [
      `Paddle price has a trial of ${String(trial.frequency)} ${String(trial.interval)}(s), ` +
        "but this price must have none: the free days are Klorn's own, before any checkout",
    ];
  }
  if (!trial) {
    return [
      `Paddle price has no trial_period, but every price surface promises a ` +
        `${expected.trialDays}-day trial — the first charge lands immediately`,
    ];
  }
  // A one-week trial IS seven days; alarming on it would be noise.
  const days =
    trial.interval === "day"
      ? Number(trial.frequency)
      : trial.interval === "week"
        ? Number(trial.frequency) * 7
        : Number.NaN;
  if (days === expected.trialDays) return [];
  return [
    `Paddle trial is ${String(trial.frequency)} ${String(trial.interval)}(s), ` +
      `but the pages promise ${expected.trialDays} days`,
  ];
}

/**
 * Compare a Paddle price object against what a surface promises. Pure; the
 * Pro price (comparePaddlePrice) and the team seat prices
 * (paddle-team-price-check.ts) both go through it.
 */
export function comparePriceObject(raw: unknown, expected: PriceExpectation): PriceComparison {
  if (typeof raw !== "object" || raw === null) {
    return {
      ok: false,
      problems: [
        `Paddle price response was ${typeof raw}, not an object — cannot confirm what is charged`,
      ],
    };
  }
  const price = raw as PaddlePriceShape;
  const problems: string[] = [...amountProblems(price, expected)];

  // --- in what currency ----------------------------------------------------
  const currency = price.unit_price?.currency_code;
  if (currency !== "USD") {
    problems.push(`Paddle price is in ${String(currency)}, but every surface quotes US dollars`);
  }

  problems.push(...cycleProblems(price, expected));

  // --- plus tax, or including it -------------------------------------------
  // tax_mode "external" means the customer pays the quoted price PLUS tax, so
  // the amount above is not what lands on the card. The pages quote one number.
  //
  // "account_setting" is the Paddle default and defers to the account-level
  // choice, which this object cannot tell us — so it could BE exclusive, and
  // the case above would slip through. It is logged rather than raised: the
  // default value would alarm on most correctly-configured accounts, and a
  // check that fires on the normal case gets ignored, which is how the sandbox
  // branch above is argued too. Verifying the account default is a one-off
  // founder step recorded in the PR, not something to re-alarm on every boot.
  if (price.tax_mode === "external") {
    problems.push(
      'Paddle tax_mode is "external" — tax is added on top of the quoted price, ' +
        "so the customer pays more than any page says",
    );
  } else if (price.tax_mode === "account_setting" && !expected.quiet) {
    console.log(
      "[PADDLE] price tax_mode is account_setting — inclusive vs exclusive is set " +
        "on the account and cannot be confirmed from the price object",
    );
  }

  problems.push(...trialProblems(price, expected));
  problems.push(...quantityProblems(price, expected));

  // --- and is it even live -------------------------------------------------
  if (price.status !== "active") {
    problems.push(
      `Paddle price status is "${String(price.status)}" — an archived or ` +
        `inactive price is still wired to ${expected.envName}`,
    );
  }

  return { ok: problems.length === 0, problems };
}

/**
 * GET /prices/{id}: the response body, or null when it could not be read
 * (logged; a 4xx is also reported, a 5xx or network error is not). Never throws.
 */
export async function fetchPaddlePrice(
  priceId: string,
  fetchImpl?: typeof fetch,
): Promise<unknown | null> {
  const base =
    process.env.PADDLE_ENV === "sandbox"
      ? "https://sandbox-api.paddle.com"
      : "https://api.paddle.com";
  const doFetch = fetchImpl ?? fetch;
  try {
    const res = await doFetch(`${base}/prices/${encodeURIComponent(priceId)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${process.env.PADDLE_API_KEY}` },
      // Without this an unresponsive Paddle leaves the promise pending for the
      // process lifetime. It is void-ed at boot, so nothing would ever notice.
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) {
      // Never echo the key; Paddle's body carries request ids worth having.
      const detail = await res.text().catch(() => "");
      const line = `[PADDLE] could not read price ${priceId}: ${res.status} ${detail.slice(0, 200)}`;
      console.warn(line);
      // 4xx is us, not them: a key without the Price:Read permission disables
      // this guard permanently and silently. 5xx and network errors are
      // transient and must not page anyone.
      if (res.status >= 400 && res.status < 500) {
        captureError(new Error(line), {
          tags: { scope: "billing.paddle.price_unreadable" },
          extra: { priceId, status: res.status },
        });
      }
      return null;
    }
    return await res.json();
  } catch (err) {
    logDbFailure("[PADDLE] price check could not reach Paddle", err);
    return null;
  }
}

/**
 * Fetch the configured price and report any disagreement. Never throws.
 *
 * Returns the comparison when one was made, or null when there was nothing to
 * check (Paddle not configured) or the fetch failed — the caller treats both
 * as "no answer", which is different from "they agree".
 */
export async function checkPaddlePriceMatchesAdvertised(opts: {
  advertised: string;
  fetchImpl?: typeof fetch;
}): Promise<PriceComparison | null> {
  const apiKey = process.env.PADDLE_API_KEY;
  const priceId = process.env.PADDLE_PRO_PRICE_ID;
  if (!apiKey || !priceId) return null;

  // A sandbox price is a different object with its own amount; comparing it to
  // the production constant would alarm forever and train everyone to ignore
  // this check, which is worse than not having it.
  const sandbox = process.env.PADDLE_ENV === "sandbox";
  const body = await fetchPaddlePrice(priceId, opts.fetchImpl);
  if (body === null) return null;

  if (sandbox) {
    const result = compareProPaddlePrice({
      advertised: opts.advertised,
      price: (body as { data?: unknown })?.data,
    });
    console.log(
      result.ok
        ? `[PADDLE] sandbox price ${priceId} matches ${opts.advertised}.`
        : `[PADDLE] sandbox price ${priceId} differs from ${opts.advertised} (not an alert in sandbox): ${result.problems.join(" | ")}`,
    );
    return result;
  }

  const price = (body as { data?: unknown })?.data;
  const result = compareProPaddlePrice({ advertised: opts.advertised, price });

  if (!result.ok) {
    const summary = `[PADDLE] advertised price and Paddle price disagree: ${result.problems.join(" | ")}`;
    console.error(summary);
    captureError(new Error(summary), {
      tags: { scope: "billing.paddle.price_mismatch" },
      extra: { priceId, advertised: opts.advertised, problems: result.problems },
    });
  } else if (result.note) {
    console.warn(`[PADDLE] price ${priceId} is accepted, but ${result.note}.`);
  } else {
    console.log(`[PADDLE] price ${priceId} matches the advertised ${opts.advertised}.`);
  }

  return result;
}

/**
 * Report a price webhook that disagrees with the advertised price.
 *
 * This is the path that actually matters. Both incidents were **dashboard
 * edits with no deploy** — 2026-08-12 and 2026-10-15 — so a boot-time check
 * would not have fired for either of them until the next unrelated restart.
 * Paddle emits `price.updated` / `price.created` when someone edits a price,
 * and the event carries the price object inline, so this needs no API call,
 * no key permission and no network.
 *
 * Returns null when the event is not about the price we bill on.
 */
export function checkPaddlePriceEvent(opts: {
  eventType: string;
  data: unknown;
  advertised: string;
}): PriceComparison | null {
  if (opts.eventType !== "price.updated" && opts.eventType !== "price.created") {
    return null;
  }
  const priceId = process.env.PADDLE_PRO_PRICE_ID;
  const eventPriceId = (opts.data as { id?: unknown } | null)?.id;
  // Other prices may exist (sandbox fixtures, old archived ones). Only the one
  // checkout actually uses can put us in breach of what the pages say.
  if (!priceId || eventPriceId !== priceId) return null;

  const result = compareProPaddlePrice({ advertised: opts.advertised, price: opts.data });
  if (!result.ok) {
    const summary =
      `[PADDLE] price ${priceId} was edited and no longer matches the advertised ` +
      `${opts.advertised}: ${result.problems.join(" | ")}`;
    console.error(summary);
    captureError(new Error(summary), {
      tags: { scope: "billing.paddle.price_edited_mismatch" },
      extra: { priceId, advertised: opts.advertised, problems: result.problems },
    });
  } else if (result.note) {
    console.warn(`[PADDLE] price ${priceId} was edited and is accepted, but ${result.note}.`);
  } else {
    console.log(`[PADDLE] price ${priceId} was edited and still matches ${opts.advertised}.`);
  }
  return result;
}
