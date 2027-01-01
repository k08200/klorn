// What Pro adds over Free, worded as the pricing page states it
// (website/pricing: measured claims only). One list for every in-app upsell
// (Settings, the /billing Pro card) so the app never sells a Free feature —
// sorting, the reasons, push — as Pro. Free of React and Next imports so
// packages/api can test it (the web package has no unit-test runner).
//
// Each line names the server capability that makes it true. The api guard
// (web-pro-value-props.test.ts) checks that set against the server's own
// Pro − Free: billing/stripe.ts PLAN_FEATURES with the paywall on, isEntitled
// for BYOK, and the daily cost caps in config.ts for the larger AI budget.

export type ProCapability = "email_write" | "multi_account" | "larger_ai_budget" | "byok";

export interface ProValueProp {
  /** Translation key; en/ko/zh all carry it. */
  key: string;
  capability: ProCapability;
}

export const PRO_VALUE_PROPS: readonly ProValueProp[] = [
  { key: "billing.plan.pro.feature.moreAccounts", capability: "multi_account" },
  { key: "billing.plan.pro.feature.aiBudget", capability: "larger_ai_budget" },
  // Reply drafts are in every plan; these two writes stay with Pro.
  { key: "billing.plan.pro.feature.guestsGmail", capability: "email_write" },
  { key: "billing.plan.pro.feature.byok", capability: "byok" },
];
