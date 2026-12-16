"use client";

import { useEffect } from "react";
import { BillingView } from "./billing-view";
import { UsageView } from "./usage-view";

/**
 * Settings → Plan & usage (SHELL_V3, shell-ia.md §6.1): the plan and billing
 * screen, then the usage dashboard, on one page. `/billing` and `/usage`
 * forward here.
 */
export function PlanSection() {
  useScrollToFragment();
  return (
    <>
      <BillingView embedded />
      <UsageView embedded />
    </>
  );
}

/**
 * A client navigation to `/settings/plan#usage` renders the target after the
 * browser already tried to scroll, so the fragment is applied once the block
 * exists. The usage heading renders with the first paint, so one frame is
 * enough.
 */
function useScrollToFragment() {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
}
