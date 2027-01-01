import crypto from "node:crypto";
import { timingSafeEqualStr } from "../timing-safe-equal.js";
import { ADVERTISED_PRO_PRICE_WEB } from "./advertised-price.js";
import {
  comparePriceObject,
  compareProPaddlePrice,
  type PriceComparison,
} from "./paddle-price-check.js";
import {
  expectationForPlanPrice,
  expectedMaxCents,
  type PlanPriceKind,
  planPriceId,
} from "./plan-prices.js";

/**
 * Paddle Billing (merchant-of-record) — the web payment provider.
 *
 * Paddle is the legal seller, so no local business registration is needed.
 * Everything here is env-driven and absent-safe: with no PADDLE_* env set,
 * isPaddleConfigured() is false and every surface stays inert, mirroring
 * how stripe.ts behaves without STRIPE_SECRET_KEY. Required env at launch:
 *   PADDLE_API_KEY        server-side API key (Paddle → Developer tools)
 *   PADDLE_PRO_PRICE_ID   the $19.99/mo price (pri_…), without a trial on it
 *   PADDLE_WEBHOOK_SECRET notification endpoint secret (webhook signature)
 *   PADDLE_ENV            "sandbox" for the sandbox account; unset = live
 */

// Paddle signs webhooks with ts + HMAC; reject anything older than this to
// bound replay of a captured payload (Paddle's own guidance is 5 seconds for
// real-time needs; we allow generous clock skew since dedup also guards us).
const SIGNATURE_MAX_AGE_SECONDS = 300;

export function isPaddleConfigured(): boolean {
  return Boolean(process.env.PADDLE_API_KEY && process.env.PADDLE_PRO_PRICE_ID);
}

function apiBase(): string {
  return process.env.PADDLE_ENV === "sandbox"
    ? "https://sandbox-api.paddle.com"
    : "https://api.paddle.com";
}

/**
 * Verify a Paddle-Signature header ("ts=<unix>;h1=<hex>") against the raw
 * request body: h1 = HMAC-SHA256(secret, `${ts}:${rawBody}`). Constant-time
 * compare — this header is the only gate on a route that grants PRO.
 */
export function verifyPaddleSignature(
  rawBody: string,
  header: string | undefined,
  secret: string,
  nowMs: number = Date.now(),
): boolean {
  if (!header) return false;
  const parts = new Map<string, string>();
  for (const piece of header.split(";")) {
    const eq = piece.indexOf("=");
    if (eq > 0) parts.set(piece.slice(0, eq).trim(), piece.slice(eq + 1).trim());
  }
  const ts = Number(parts.get("ts"));
  const h1 = parts.get("h1");
  if (!Number.isFinite(ts) || !h1) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - ts) > SIGNATURE_MAX_AGE_SECONDS) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${ts}:${rawBody}`).digest("hex");
  return timingSafeEqualStr(h1, expected);
}

/**
 * A refused Paddle API call: the HTTP status and Paddle's error code
 * (`{"error":{"code":…}}`, null when the body is not that envelope), so a
 * caller can tell an expected refusal from a fault. The message is the one
 * paddleFetch has always thrown.
 */
export class PaddleApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "PaddleApiError";
  }
}

function paddleErrorCode(body: string): string | null {
  try {
    const code = (JSON.parse(body) as { error?: { code?: unknown } } | null)?.error?.code;
    return typeof code === "string" ? code : null;
  } catch {
    return null;
  }
}

/** True when `err` is Paddle refusing the call with this error code. */
export function isPaddleErrorCode(err: unknown, code: string): boolean {
  return err instanceof PaddleApiError && err.code === code;
}

/**
 * One Paddle API call. `body` is sent as JSON except on GET. `timeoutMs` bounds
 * a call made while a database lock is held (org/seat-management.ts); without
 * it the call waits as long as fetch does, as it always has.
 */
export async function paddleFetch(
  path: string,
  body: unknown,
  method: "POST" | "PATCH" | "GET" = "POST",
  opts: { timeoutMs?: number } = {},
): Promise<unknown> {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.PADDLE_API_KEY}`,
      "Content-Type": "application/json",
    },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
    ...(opts.timeoutMs ? { signal: AbortSignal.timeout(opts.timeoutMs) } : {}),
  });
  if (!res.ok) {
    // Body may carry request ids useful for support; it never contains our key.
    const detail = await res.text().catch(() => "");
    throw new PaddleApiError(
      res.status,
      paddleErrorCode(detail),
      `Paddle API ${path} failed: ${res.status} ${detail.slice(0, 300)}`,
    );
  }
  return res.json();
}

/** The price to be charged is not the one the pages advertise. */
export class CheckoutPriceMismatch extends Error {
  constructor(problems: readonly string[]) {
    super(`the price at Paddle is not what the pages say: ${problems.join(" | ")}`);
    this.name = "CheckoutPriceMismatch";
  }
}

function compareSoldPrice(sell: PlanPriceKind, price: unknown): PriceComparison {
  if (sell === "pro") {
    return compareProPaddlePrice({ advertised: ADVERTISED_PRO_PRICE_WEB, price });
  }
  const expected = expectationForPlanPrice(sell);
  if (sell === "extra") return comparePriceObject(price, expected);
  return comparePriceObject(price, { ...expected, cents: expectedMaxCents(price, new Date()) });
}

/**
 * Create a hosted-checkout transaction (Pro, Max or extra usage) and return
 * the checkout URL (same contract as the Stripe path: POST /api/billing/
 * checkout → { url }). Requires the "default payment link" domain to be
 * configured in Paddle → Checkout settings, otherwise Paddle omits the URL —
 * we fail loud so the founder sees the misconfiguration at test time.
 * custom_data.userId is what the webhook uses to map the subscription back
 * to the Klorn account, so it must always be set here.
 *
 * The transaction names the price it will charge. One that is not what the pages
 * say is never handed to the buyer: it throws CheckoutPriceMismatch.
 */
export async function createPaddleCheckout(opts: {
  userId: string;
  email: string;
  /** What to sell; Pro unless something else is asked for. */
  sell?: PlanPriceKind;
  /** What the transaction is for, when it is no subscription (extra-usage.ts). */
  kind?: string;
}): Promise<string> {
  const sell = opts.sell ?? "pro";
  const data = (await paddleFetch("/transactions", {
    items: [{ price_id: planPriceId(sell), quantity: 1 }],
    custom_data: { userId: opts.userId, ...(opts.kind ? { kind: opts.kind } : {}) },
  })) as {
    data?: { items?: Array<{ price?: unknown }>; checkout?: { url?: string | null } };
  };
  const price = compareSoldPrice(sell, data?.data?.items?.[0]?.price);
  if (!price.ok) throw new CheckoutPriceMismatch(price.problems);
  const url = data?.data?.checkout?.url;
  if (!url) {
    throw new Error(
      "Paddle transaction created but no checkout url returned — set the default payment link in Paddle checkout settings",
    );
  }
  return url;
}

/**
 * Schedule the subscription to end at the period boundary and return the date
 * access stops (scheduled_change.effective_at). "next_billing_period" by
 * default: the refund policy promises access until the end of the period
 * already paid for, and for a trial this lands on the trial end so a canceled
 * trial is never charged. Only account deletion passes "immediately"
 * (billing/cancel-on-account-deletion.ts): the account is gone, Paddle refuses
 * a period-end cancel on a paused subscription, and keeps collecting a
 * past_due one's overdue payment until the period ends.
 */
export async function cancelPaddleSubscription(
  subscriptionId: string,
  opts: { timeoutMs?: number; effectiveFrom?: "next_billing_period" | "immediately" } = {},
): Promise<{ effectiveAt: string | null }> {
  const data = (await paddleFetch(
    `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
    { effective_from: opts.effectiveFrom ?? "next_billing_period" },
    "POST",
    { timeoutMs: opts.timeoutMs },
  )) as {
    data?: {
      scheduled_change?: { effective_at?: string | null } | null;
      current_billing_period?: { ends_at?: string | null } | null;
    };
  };
  return {
    effectiveAt:
      data?.data?.scheduled_change?.effective_at ??
      data?.data?.current_billing_period?.ends_at ??
      null,
  };
}

/**
 * Remove a scheduled cancellation ("keep my subscription"). Paddle models this
 * as PATCHing the subscription with scheduled_change: null; billing resumes on
 * the original schedule. Returns the restored renewal date (next_billed_at)
 * so the UI can show it without waiting for the follow-up webhook.
 */
export async function undoPaddleCancellation(
  subscriptionId: string,
  opts: { timeoutMs?: number } = {},
): Promise<{ renewsAt: string | null }> {
  const data = (await paddleFetch(
    `/subscriptions/${encodeURIComponent(subscriptionId)}`,
    { scheduled_change: null },
    "PATCH",
    opts,
  )) as { data?: { next_billed_at?: string | null } };
  return { renewsAt: data?.data?.next_billed_at ?? null };
}

/**
 * Create a customer-portal session (manage/cancel subscription) and return
 * the overview URL. Same contract as the Stripe billing-portal path.
 */
export async function createPaddlePortalUrl(
  customerId: string,
  opts: { timeoutMs?: number } = {},
): Promise<string> {
  const data = (await paddleFetch(
    `/customers/${encodeURIComponent(customerId)}/portal-sessions`,
    {},
    "POST",
    opts,
  )) as { data?: { urls?: { general?: { overview?: string | null } } } };
  const url = data?.data?.urls?.general?.overview;
  if (!url) throw new Error("Paddle portal session returned no overview url");
  return url;
}
