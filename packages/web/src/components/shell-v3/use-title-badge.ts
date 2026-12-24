"use client";

import { useEffect } from "react";
import { titleWithNeedsYou } from "../../lib/shell-v3";

/**
 * Keeps the needs-you count in front of the tab title — `(4) Today — Klorn`
 * (shell-ia.md §5.1) — across route changes, which rewrite <title>.
 */
export function useTitleBadge(count: number | null) {
  useEffect(() => {
    const apply = () => {
      const next = titleWithNeedsYou(document.title, count);
      if (next !== document.title) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, characterData: true, subtree: true });
    return () => {
      observer.disconnect();
      document.title = titleWithNeedsYou(document.title, 0);
    };
  }, [count]);
}
