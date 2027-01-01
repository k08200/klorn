"use client";

import { useEffect } from "react";

/**
 * A client navigation to `/settings/plan#usage` renders the target after the
 * browser already tried to scroll, so the fragment is applied once the block
 * exists. The target renders with the first paint, so one frame is enough.
 */
export function useScrollToFragment() {
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(id)?.scrollIntoView({ block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, []);
}
