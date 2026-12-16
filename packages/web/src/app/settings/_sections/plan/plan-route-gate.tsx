"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect } from "react";
import { useAuth } from "../../../../lib/auth";
import { planRouteTarget } from "../../sections";
import { shellV3Enabled } from "../../shell-v3";

/**
 * `/billing` and `/usage` under SHELL_V3 forward to Settings → Plan & usage,
 * query and fragment intact (a checkout return must reach the billing view
 * there). With the flag off the old page renders unchanged. Mounted inside
 * AuthGuard, so the user is known by the time this decides.
 */
export function PlanRouteGate({
  from,
  children,
}: {
  from: "billing" | "usage";
  children: ReactNode;
}) {
  const { user } = useAuth();
  const router = useRouter();
  const v3 = shellV3Enabled(user);

  useEffect(() => {
    if (!v3) return;
    router.replace(planRouteTarget(from, window.location.search, window.location.hash));
  }, [v3, from, router]);

  // Never mount the old page on its way out: its Paddle loader would act on a
  // `_ptxn` the destination is about to handle.
  return v3 ? null : <>{children}</>;
}
