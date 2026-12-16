"use client";

import AuthGuard from "../../components/auth-guard";
import { BillingView } from "../settings/_sections/plan/billing-view";
import { PlanRouteGate } from "../settings/_sections/plan/plan-route-gate";

/**
 * Plan and billing. Under SHELL_V3 it lives in Settings → Plan & usage and this
 * route forwards there; with the flag off it is the standalone page it was.
 */
export default function BillingPage() {
  return (
    <AuthGuard>
      <PlanRouteGate from="billing">
        <BillingView />
      </PlanRouteGate>
    </AuthGuard>
  );
}
