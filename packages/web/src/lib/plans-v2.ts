/**
 * The plan screen of the plans of 31 December 2026 (api billing/plan-policy.ts):
 * what each card says, and what its button does. The lines say what Klorn does
 * for the person. Translation keys only, and free of React, so packages/api can
 * test it (web-plans-v2.test.ts).
 */

import type { PlanExtra, WeeklyTasteWire } from "@klorn/contract";
import type { PlanAction } from "./subscription";

export type PersonalPlan = "FREE" | "PRO" | "MAX";

export interface PlanLine {
  key: string;
  /** Shown only while the API says this feature is on for the user. */
  needs?: PlanExtra;
}

/** The weekly tastes of Free, as the card counts them (api FREE_WEEKLY_TASTES). */
export const WEEKLY_TASTES = { drafts: "10", questions: "15", fromMail: "5", summaries: "5" };

/** The first SHOWN_LINES stand on the card, the others under "See everything". */
export const PLAN_LINES: Readonly<Record<PersonalPlan, readonly PlanLine[]>> = {
  FREE: [
    { key: "plans.free.sorts" },
    { key: "plans.free.alerts" },
    { key: "plans.free.waiting" },
    { key: "plans.free.morning" },
    { key: "plans.free.weeklyAsk" },
    { key: "plans.free.weeklyMore" },
    { key: "plans.free.byHand" },
    { key: "plans.free.coupons", needs: "coupons" },
  ],
  PRO: [
    { key: "plans.pro.everything" },
    { key: "plans.pro.models" },
    { key: "plans.pro.drafts" },
    { key: "plans.pro.accounts" },
    { key: "plans.pro.tidies", needs: "auto_tidy" },
    { key: "plans.pro.rules" },
    { key: "plans.pro.bills", needs: "bills" },
  ],
  MAX: [
    { key: "plans.pro.models" },
    { key: "plans.max.more" },
    { key: "plans.max.strong" },
    { key: "plans.max.everything" },
  ],
};
export const SHOWN_LINES = 4;

/** The weekly AI of the two paid plans against Pro (api plan-policy: 200 and 600 cents). */
export const AI_TIMES: Readonly<Partial<Record<PersonalPlan, number>>> = { PRO: 1, MAX: 3 };

export function linesOf(plan: PersonalPlan, extras: readonly string[]): string[] {
  return PLAN_LINES[plan]
    .filter((line) => !line.needs || extras.includes(line.needs))
    .map((line) => line.key);
}

/** The next plan up: its card stands first on a phone and has the one coloured button. */
export function nextPlanUp(own: string): PersonalPlan | null {
  return own === "FREE" ? "PRO" : own === "PRO" ? "MAX" : null;
}

export interface PlanStanding {
  /** The plan paid for or given (status `plan`), not what a trial opens. */
  own: string;
  /** The trial of Pro without a card runs. */
  onTrial: boolean;
  /** From the subscription (lib/subscription.ts planAction). */
  action: PlanAction;
  canChangePlan: boolean;
  proOnSale: boolean;
  maxOnSale: boolean;
  native: boolean;
}

/**
 * What a card ends in: "current", "included" (Free, for everyone else), "buy" (a
 * checkout), "change" (the subscription there is), "portal" (a payment to mend
 * first), "soon" (not on sale yet) or "none".
 */
export type CardEnd = "current" | "included" | "buy" | "change" | "portal" | "soon" | "none";

export function cardEnd(card: PersonalPlan, at: PlanStanding): CardEnd {
  if (card === at.own && !(card === "FREE" && at.onTrial)) return "current";
  if (card === "FREE") return "included";
  // Inside the phone app nothing points at a purchase on the web (App Store 3.1.1).
  if (at.native) return "none";
  if (at.own === "FREE" && at.action === "updatePayment") return "portal";
  if (at.own === "FREE" && at.action === "startTrial") {
    return (card === "PRO" ? at.proOnSale : at.maxOnSale) ? "buy" : "soon";
  }
  const personal = at.own === "PRO" || at.own === "MAX";
  if (personal) return at.canChangePlan ? "change" : "none";
  return "none";
}

/** The cards to show: Max only to those who can buy it or have it. */
export function planCards(at: PlanStanding): PersonalPlan[] {
  const max = at.own === "MAX" || (at.maxOnSale && !at.native);
  return max ? ["FREE", "PRO", "MAX"] : ["FREE", "PRO"];
}

/** Money in the currency's lowest unit, as Paddle counts it, for a sentence. */
export function money(amount: number, currency: string, locale: string): string {
  const format = new Intl.NumberFormat(locale, { style: "currency", currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(Math.abs(amount) / 10 ** digits);
}

/** The sentence before a change of plan: what is paid now, and what a month costs then. */
export function changeSentence(
  preview: { dueNow: number | null; thenMonthly: number | null; currency: string | null },
  locale: string,
): { key: string; vars: Record<string, string> } {
  const { dueNow, thenMonthly, currency } = preview;
  if (dueNow === null || thenMonthly === null || !currency) {
    return { key: "plans.change.unknown", vars: {} };
  }
  const vars = {
    now: money(dueNow, currency, locale),
    monthly: money(thenMonthly, currency, locale),
  };
  if (dueNow > 0) return { key: "plans.change.charge", vars };
  return { key: dueNow < 0 ? "plans.change.credit" : "plans.change.nothing", vars };
}

/** The tastes the API sent, or none for an answer this page cannot read. */
export function parseTastes(raw: unknown): WeeklyTasteWire[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (taste): taste is WeeklyTasteWire =>
      typeof taste?.kind === "string" &&
      Number.isInteger(taste.used) &&
      Number.isInteger(taste.limit),
  );
}
