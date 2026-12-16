"use client";

import AuthGuard from "../../components/auth-guard";
import { PlanRouteGate } from "../settings/_sections/plan/plan-route-gate";
import { UsageView } from "../settings/_sections/plan/usage-view";

/**
 * Usage. Under SHELL_V3 it lives in Settings → Plan & usage (`#usage`) and
 * this route forwards there; with the flag off it is the standalone page.
 */
export default function UsagePage() {
  return (
    <AuthGuard>
      <PlanRouteGate from="usage">
        <UsageView />
      </PlanRouteGate>
    </AuthGuard>
  );
}
