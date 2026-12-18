/**
 * LLM unit economics: what each feature costs per Free and per Pro user-day,
 * and whether the Pro price covers a Pro user's AI spend.
 *
 * Per-user daily caps (cost-guard.ts) stop one user overspending; they do not
 * say whether the plans pay for themselves. This answers that from Klorn's own
 * LlmUsageLog, without any row leaving the database: the queries
 * (llm-unit-economics-query.ts, and scripts/sql/llm-unit-economics.sql for a
 * read-only run by hand) return aggregates only, and this module is pure over
 * them. No user id or mail text is an input or an output.
 *
 * Definitions:
 * - user-day: one user on one UTC day with at least one Klorn-paid, priced
 *   call (ownedByUser false, usage present). Users with no AI use that day are
 *   not in the denominator.
 * - feature cost per user-day: on the days a user used the feature, what the
 *   feature cost that day (mean, p50, p90, max).
 * - feature share per active user-day: the feature's cost divided by every
 *   active user-day of the plan. These add up across features to the plan's
 *   mean cost per user-day.
 * - Pro margin: the Pro price net of the payment fee, minus a month of AI
 *   cost. "Every day" assumes the user is active all 30 days (mean user-day ×
 *   30, the conservative line); "observed" scales each user's actual spend in
 *   the window to 30 days. LLM only: hosting and support are not in it.
 */

import { ADVERTISED_PRO_PRICE_WEB } from "./advertised-price.js";

/** Feature cost by plan over the window, from the feature×plan query. */
export interface FeaturePlanRow {
  feature: string;
  plan: string;
  userDays: number;
  users: number;
  calls: number;
  costMicroCents: number;
  p50MicroCents: number;
  p90MicroCents: number;
  maxMicroCents: number;
}

/** All features together, by plan: one value per user-day. */
export interface PlanDayRow {
  plan: string;
  userDays: number;
  users: number;
  calls: number;
  costMicroCents: number;
  p50MicroCents: number;
  p90MicroCents: number;
  maxMicroCents: number;
}

/** All features together, by plan: one value per user over the whole window. */
export interface PlanWindowRow {
  plan: string;
  users: number;
  costMicroCents: number;
  p50MicroCents: number;
  p90MicroCents: number;
  maxMicroCents: number;
}

/** Every call of a feature in the window, whoever paid, system calls included. */
export interface FeatureUnitRow {
  feature: string;
  calls: number;
  pricedCalls: number;
  pricedCostMicroCents: number;
  klornCostMicroCents: number;
}

export interface UnitEconomicsInput {
  window: { days: number; since: string; until: string };
  featurePlans: FeaturePlanRow[];
  planDays: PlanDayRow[];
  planWindows: PlanWindowRow[];
  featureUnits: FeatureUnitRow[];
  /** The alert line, in cents per user-day. 0 or less: no alerts. */
  alertCentsPerUserDay: number;
  /** Pro list price in cents a month. Defaults to the advertised web price. */
  proMonthlyCents?: number;
}

export interface Spread {
  meanUsd: number;
  p50Usd: number;
  p90Usd: number;
  maxUsd: number;
}

export interface FeaturePlanCost extends Spread {
  userDays: number;
  users: number;
  calls: number;
  /** Feature cost ÷ every active user-day of this plan (adds up to the plan's mean). */
  shareOfActiveUserDayUsd: number;
  overAlert: boolean;
}

export interface FeatureEconomics {
  feature: string;
  calls: number;
  /** Mean cost of one priced call, whoever paid. */
  usdPerCall: number;
  /** What Klorn paid for this feature in the window (system calls included). */
  klornUsd: number;
  byPlan: Record<string, FeaturePlanCost>;
}

export interface PlanEconomics extends Spread {
  userDays: number;
  users: number;
  calls: number;
  /** Mean user-day × 30: a user active every day. */
  monthEveryDayUsd: number;
  /** Each user's spend in the window, scaled to 30 days. */
  monthObserved: Spread | null;
}

export interface ProMargin {
  listMonthlyUsd: number;
  netMonthlyUsd: number;
  /** Net price ÷ 30: the mean daily AI cost a Pro user can run before Klorn loses money. */
  breakevenUsdPerDay: number;
  /** Margin when every Pro user is active every day at the mean, p90 and max user-day. */
  everyDay: { meanUsd: number; p90Usd: number; maxUsd: number };
  /** Margin from observed per-user spend scaled to a month; null without data. */
  observed: { meanUsd: number; p50Usd: number; p90Usd: number; maxUsd: number } | null;
  /** The p90 Pro user (every-day basis) is covered by the net price. */
  coversP90: boolean;
}

export type UnitEconomicsAlert =
  | {
      kind: "feature-user-day";
      feature: string;
      plan: string;
      meanUsdPerUserDay: number;
      thresholdUsd: number;
    }
  | { kind: "pro-margin"; p90MonthlyCostUsd: number; netMonthlyUsd: number };

export interface UnitEconomicsReport {
  window: { days: number; since: string; until: string };
  alertThresholdUsdPerUserDay: number;
  features: FeatureEconomics[];
  plans: Record<string, PlanEconomics>;
  /** null when no Pro (paying, non-trial) user-day is in the window. */
  proMargin: ProMargin | null;
  /** Pro list price and margin, even before there is Pro usage. */
  pricing: { proListMonthlyUsd: number; proNetMonthlyUsd: number; paymentFee: string };
  alerts: UnitEconomicsAlert[];
}

const MICRO_PER_USD = 1_000_000;
const CENTS_PER_USD = 100;
const DAYS_PER_MONTH = 30;

/** Paddle's standard rate (docs/design/pricing-tiers.md, "Margins at the ceiling"). */
export const PAYMENT_FEE_RATE = 0.05;
export const PAYMENT_FEE_FIXED_CENTS = 50;

const toUsd = (micro: number): number => micro / MICRO_PER_USD;
const round4 = (usd: number): number => Math.round(usd * 10_000) / 10_000;

/** "$29.99" → 2999. Throws on anything else, so a reformatted price fails loudly. */
export function priceToCents(price: string): number {
  const m = price.match(/^\$(\d+)(?:\.(\d{2}))?$/);
  if (!m) throw new Error(`unrecognized price "${price}"`);
  return Number(m[1]) * CENTS_PER_USD + Number(m[2] ?? "0");
}

/** List price minus the payment fee, in cents. */
export function netOfPaymentFee(listCents: number): number {
  return listCents - Math.round(listCents * PAYMENT_FEE_RATE) - PAYMENT_FEE_FIXED_CENTS;
}

function spread(
  costMicro: number,
  count: number,
  row: { p50MicroCents: number; p90MicroCents: number; maxMicroCents: number },
  scale = 1,
): Spread {
  return {
    meanUsd: round4(count > 0 ? (toUsd(costMicro) / count) * scale : 0),
    p50Usd: round4(toUsd(row.p50MicroCents) * scale),
    p90Usd: round4(toUsd(row.p90MicroCents) * scale),
    maxUsd: round4(toUsd(row.maxMicroCents) * scale),
  };
}

function buildPlans(
  planDays: PlanDayRow[],
  planWindows: PlanWindowRow[],
  windowDays: number,
): Record<string, PlanEconomics> {
  const windows = new Map(planWindows.map((w) => [w.plan, w]));
  const plans: Record<string, PlanEconomics> = {};
  for (const row of planDays) {
    const day = spread(row.costMicroCents, row.userDays, row);
    const w = windows.get(row.plan);
    plans[row.plan] = {
      ...day,
      userDays: row.userDays,
      users: row.users,
      calls: row.calls,
      monthEveryDayUsd: round4(day.meanUsd * DAYS_PER_MONTH),
      monthObserved: w ? spread(w.costMicroCents, w.users, w, DAYS_PER_MONTH / windowDays) : null,
    };
  }
  return plans;
}

function buildFeatures(
  input: UnitEconomicsInput,
  activeUserDays: ReadonlyMap<string, number>,
  thresholdUsd: number,
): FeatureEconomics[] {
  const byFeature = new Map<string, FeatureEconomics>();
  for (const u of input.featureUnits) {
    byFeature.set(u.feature, {
      feature: u.feature,
      calls: u.calls,
      usdPerCall: round4(u.pricedCalls > 0 ? toUsd(u.pricedCostMicroCents) / u.pricedCalls : 0),
      klornUsd: round4(toUsd(u.klornCostMicroCents)),
      byPlan: {},
    });
  }
  for (const row of input.featurePlans) {
    const feature = byFeature.get(row.feature) ?? {
      feature: row.feature,
      calls: 0,
      usdPerCall: 0,
      klornUsd: 0,
      byPlan: {},
    };
    const s = spread(row.costMicroCents, row.userDays, row);
    const active = activeUserDays.get(row.plan) ?? 0;
    feature.byPlan[row.plan] = {
      ...s,
      userDays: row.userDays,
      users: row.users,
      calls: row.calls,
      shareOfActiveUserDayUsd: round4(active > 0 ? toUsd(row.costMicroCents) / active : 0),
      overAlert: thresholdUsd > 0 && s.meanUsd > thresholdUsd,
    };
    byFeature.set(row.feature, feature);
  }
  return [...byFeature.values()].sort(
    (a, b) => b.klornUsd - a.klornUsd || a.feature.localeCompare(b.feature),
  );
}

function buildProMargin(
  pro: PlanEconomics | undefined,
  netCents: number,
  listCents: number,
): ProMargin | null {
  if (!pro || pro.userDays === 0) return null;
  const net = netCents / CENTS_PER_USD;
  const margin = (monthlyCost: number) => round4(net - monthlyCost);
  const p90Monthly = pro.p90Usd * DAYS_PER_MONTH;
  return {
    listMonthlyUsd: listCents / CENTS_PER_USD,
    netMonthlyUsd: net,
    breakevenUsdPerDay: round4(net / DAYS_PER_MONTH),
    everyDay: {
      meanUsd: margin(pro.monthEveryDayUsd),
      p90Usd: margin(p90Monthly),
      maxUsd: margin(pro.maxUsd * DAYS_PER_MONTH),
    },
    observed: pro.monthObserved
      ? {
          meanUsd: margin(pro.monthObserved.meanUsd),
          p50Usd: margin(pro.monthObserved.p50Usd),
          p90Usd: margin(pro.monthObserved.p90Usd),
          maxUsd: margin(pro.monthObserved.maxUsd),
        }
      : null,
    coversP90: p90Monthly <= net,
  };
}

function collectAlerts(
  features: FeatureEconomics[],
  proMargin: ProMargin | null,
  thresholdUsd: number,
): UnitEconomicsAlert[] {
  const alerts: UnitEconomicsAlert[] = [];
  for (const f of features) {
    for (const [plan, cost] of Object.entries(f.byPlan)) {
      if (!cost.overAlert) continue;
      alerts.push({
        kind: "feature-user-day",
        feature: f.feature,
        plan,
        meanUsdPerUserDay: cost.meanUsd,
        thresholdUsd,
      });
    }
  }
  if (proMargin && !proMargin.coversP90) {
    alerts.push({
      kind: "pro-margin",
      p90MonthlyCostUsd: round4(proMargin.netMonthlyUsd - proMargin.everyDay.p90Usd),
      netMonthlyUsd: proMargin.netMonthlyUsd,
    });
  }
  return alerts;
}

export function buildUnitEconomicsReport(input: UnitEconomicsInput): UnitEconomicsReport {
  const listCents = input.proMonthlyCents ?? priceToCents(ADVERTISED_PRO_PRICE_WEB);
  const netCents = netOfPaymentFee(listCents);
  const thresholdUsd =
    input.alertCentsPerUserDay > 0 ? input.alertCentsPerUserDay / CENTS_PER_USD : 0;
  const plans = buildPlans(input.planDays, input.planWindows, input.window.days);
  const activeUserDays = new Map(input.planDays.map((p) => [p.plan, p.userDays]));
  const features = buildFeatures(input, activeUserDays, thresholdUsd);
  const proMargin = buildProMargin(plans.PRO, netCents, listCents);
  return {
    window: input.window,
    alertThresholdUsdPerUserDay: thresholdUsd,
    features,
    plans,
    proMargin,
    pricing: {
      proListMonthlyUsd: listCents / CENTS_PER_USD,
      proNetMonthlyUsd: netCents / CENTS_PER_USD,
      paymentFee: `${PAYMENT_FEE_RATE * 100}% + $${(PAYMENT_FEE_FIXED_CENTS / CENTS_PER_USD).toFixed(2)}`,
    },
    alerts: collectAlerts(features, proMargin, thresholdUsd),
  };
}
