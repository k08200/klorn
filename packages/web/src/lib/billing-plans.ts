// The plan cards on /billing. Translation keys only — the strings resolve at
// render time via t(). Free of React and Next imports so packages/api can
// check the paid lines against what the server grants
// (web-pro-value-props.test.ts; the web package has no unit-test runner).

import { PRO_PRICE_WEB } from "./pricing";
import { PRO_VALUE_PROPS } from "./pro-value-props";

export interface PlanDef {
  key: "FREE" | "PRO" | "ENTERPRISE";
  nameKey: string;
  /** Literal price string (e.g. "$0", PRO_PRICE_WEB) — null when priceKey is a translated label instead ("Let's talk"). */
  price: string | null;
  priceKey: string | null;
  periodKey: string | null;
  /** null = no limit line (companies: the daily AI allowance applies there too). */
  limitKey: string | null;
  trialNoteKey: string | null;
  featureKeys: string[];
}

/** On the Free card while the API lets Free users send (GET /api/billing/status `freeOwnSend`). */
export const FREE_OWN_MAIL_KEY = "billing.plan.free.feature.ownMail";

export const BILLING_PLANS: readonly PlanDef[] = [
  {
    key: "FREE",
    nameKey: "billing.plan.free.name",
    price: "$0",
    priceKey: null,
    periodKey: null,
    limitKey: "billing.plan.free.limit",
    trialNoteKey: null,
    // What FREE keeps with the paywall on (api billing/stripe.ts FREE_TASTER).
    featureKeys: [
      "billing.plan.free.feature.oneAccount",
      "billing.plan.free.feature.briefings",
      "billing.plan.free.feature.mailCalendar",
      "billing.plan.free.feature.tasksMemory",
    ],
  },
  {
    key: "PRO",
    nameKey: "billing.plan.pro.name",
    // Single source of truth — see lib/pricing.ts. This card is web-only.
    price: PRO_PRICE_WEB,
    priceKey: null,
    periodKey: "billing.plan.pro.period",
    // Trial length is configured on the Paddle price (founder decision,
    // 2026-08-13) — keep this line in sync with the Paddle dashboard.
    trialNoteKey: "billing.plan.pro.trialNote",
    limitKey: "billing.plan.pro.limit",
    // The pricing page's Pro list (lib/pro-value-props.ts). The larger daily
    // AI budget is the limit line above, so it is not repeated as a bullet.
    featureKeys: [
      "billing.plan.pro.feature.everythingFree",
      ...PRO_VALUE_PROPS.filter((p) => p.capability !== "larger_ai_budget").map((p) => p.key),
    ],
  },
  {
    key: "ENTERPRISE",
    nameKey: "billing.plan.enterprise.name",
    price: null,
    priceKey: "billing.plan.enterprise.price",
    periodKey: null,
    limitKey: null,
    trialNoteKey: null,
    // "For companies", as the pricing page words it: nothing beyond Pro for
    // each person and running it yourself (AGPL-3.0) — no SLA, no custom work.
    featureKeys: [
      "billing.plan.enterprise.feature.everythingPro",
      "billing.plan.enterprise.feature.selfHost",
    ],
  },
];
