"use client";

import { useAuth } from "../../../../lib/auth";
import { useScrollToFragment } from "../../../../lib/use-scroll-to-fragment";
import { BillingView } from "./billing-view";
import { UsageView } from "./usage-view";

/**
 * Settings → Plan & usage (SHELL_V3, shell-ia.md §6.1): the plan and billing
 * screen and the usage on one page. `/billing` and `/usage` forward here. Under
 * the plans of 31 December 2026 the usage stands right below the current plan,
 * inside the billing screen.
 */
export function PlanSection() {
  const { user } = useAuth();
  useScrollToFragment();
  return (
    <>
      <BillingView embedded />
      {user?.plansV2 !== true && <UsageView embedded />}
    </>
  );
}
