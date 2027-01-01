/**
 * From Pro to Max and back, on the subscription the account already has
 * (Paddle: PATCH /subscriptions/{id} with the other plan's price). Paddle works
 * out the difference for the rest of the month: an upgrade is charged at once,
 * a downgrade is credited to the next bills. When the charge fails nothing
 * changes (prevent_change), so nobody gets Max unpaid or loses Pro for a try.
 *
 * Only for a subscription bought here. An app store subscription is changed in
 * that store, and a plan given by an admin has nothing to change.
 */

import { plansV2OpenTo } from "../config.js";
import { isPaddleConfigured, paddleFetch } from "./paddle.js";
import { getPaddleTeamSubscription } from "./paddle-team.js";
import { planOfPaddlePrice } from "./plan-by-price.js";
import { planPriceId } from "./plan-prices.js";

const TIMEOUT_MS = 15_000;

export type ChangeablePlan = "PRO" | "MAX";

export type ChangeRefusal =
  | "NOT_AVAILABLE"
  | "NO_SUBSCRIPTION"
  | "PAYMENT_DUE"
  | "CANCEL_SCHEDULED"
  | "SAME_PLAN"
  | "UNKNOWN_PRICE";

/** One plain sentence per refusal; the page shows it as it is. */
export const CHANGE_REFUSALS: Record<ChangeRefusal, string> = {
  NOT_AVAILABLE: "This plan cannot be bought here yet.",
  NO_SUBSCRIPTION: "There is no subscription on this account that can be changed here.",
  PAYMENT_DUE: "The last payment did not go through. Update your payment method first.",
  CANCEL_SCHEDULED:
    "Your subscription is set to end. Choose to keep it first, then change the plan.",
  SAME_PLAN: "You already have this plan.",
  UNKNOWN_PRICE: "This subscription cannot be changed here. Please write to us.",
};

/** Whether the page offers a change at all: by our own copy, without asking Paddle. */
export function canChangePlan(user: {
  id: string;
  paddleSubscriptionId: string | null;
  subscriptionStatus: string | null;
  subscriptionCancelAt: Date | null;
}): boolean {
  return (
    plansV2OpenTo(user.id) &&
    isPaddleConfigured() &&
    planPriceId("max") !== null &&
    user.paddleSubscriptionId !== null &&
    (user.subscriptionStatus === "active" || user.subscriptionStatus === "trialing") &&
    user.subscriptionCancelAt === null
  );
}

interface Change {
  subscriptionId: string;
  body: Record<string, unknown>;
}

/** What to send to Paddle, or why not. Reads the live subscription, never only our copy. */
export async function planChange(
  user: { id: string; paddleSubscriptionId: string | null },
  to: ChangeablePlan,
): Promise<Change | ChangeRefusal> {
  const priceId = planPriceId(to === "MAX" ? "max" : "pro");
  if (!plansV2OpenTo(user.id) || !isPaddleConfigured() || !priceId) return "NOT_AVAILABLE";
  const subscriptionId = user.paddleSubscriptionId;
  if (!subscriptionId) return "NO_SUBSCRIPTION";
  const live = await getPaddleTeamSubscription(subscriptionId, { timeoutMs: TIMEOUT_MS });
  if (live.status === "past_due" || live.status === "paused") return "PAYMENT_DUE";
  if (live.status !== "active" && live.status !== "trialing") return "NO_SUBSCRIPTION";
  if (live.scheduledChange !== null) return "CANCEL_SCHEDULED";
  const now = live.items.length === 1 ? planOfPaddlePrice(live.items[0].priceId) : null;
  if (!now) return "UNKNOWN_PRICE";
  if (now === to) return "SAME_PLAN";
  return {
    subscriptionId,
    body: {
      items: [{ price_id: priceId, quantity: 1 }],
      // Nothing has been paid in a trial, and Paddle accepts no other mode there.
      proration_billing_mode: live.status === "trialing" ? "do_not_bill" : "prorated_immediately",
      on_payment_failure: "prevent_change",
    },
  };
}

export interface ChangePreview {
  /** Charged now (positive) or credited (negative), in minor units. Null: Paddle did not say. */
  dueNow: number | null;
  /** What each following month costs, in minor units, tax included. */
  thenMonthly: number | null;
  currency: string | null;
  nextBilledAt: string | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function field(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), value);
}

function minorUnits(value: unknown): number | null {
  const amount = typeof value === "string" && value !== "" ? Number(value) : Number.NaN;
  return Number.isSafeInteger(amount) ? amount : null;
}

/** Paddle's preview in the four figures the page shows. An unknown shape gives nulls, never a guess. */
export function readPreview(answer: unknown): ChangePreview {
  const data = field(answer, "data");
  const result = field(data, "update_summary", "result");
  const amount = minorUnits(field(result, "amount"));
  const action = field(result, "action");
  const signed =
    amount === null || (action !== "charge" && action !== "credit")
      ? null
      : action === "credit"
        ? -amount
        : amount;
  const currency = field(data, "currency_code");
  const next = field(data, "next_billed_at");
  return {
    dueNow: signed,
    thenMonthly: minorUnits(field(data, "recurring_transaction_details", "totals", "total")),
    currency: typeof currency === "string" ? currency : null,
    nextBilledAt: typeof next === "string" ? next : null,
  };
}

const pathOf = (change: Change) => `/subscriptions/${encodeURIComponent(change.subscriptionId)}`;

export async function previewPlanChange(change: Change): Promise<ChangePreview> {
  const opts = { timeoutMs: TIMEOUT_MS };
  return readPreview(await paddleFetch(`${pathOf(change)}/preview`, change.body, "PATCH", opts));
}

/** Changes the subscription and returns the plan Paddle now bills, or null when it does not say. */
export async function applyPlanChange(change: Change): Promise<ChangeablePlan | null> {
  const answer = await paddleFetch(pathOf(change), change.body, "PATCH", {
    timeoutMs: TIMEOUT_MS,
  });
  const items = field(answer, "data", "items");
  const id = Array.isArray(items) ? field(items[0], "price", "id") : undefined;
  const plan = planOfPaddlePrice(typeof id === "string" ? id : null);
  return plan === "PRO" || plan === "MAX" ? plan : null;
}
