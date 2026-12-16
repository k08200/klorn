"use client";

import type { NeedsYouResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { apiFetch } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { NEEDS_YOU_PATH, NEEDS_YOU_QUERY_KEY } from "../../lib/shell-v3";

/**
 * GET /api/today/needs-you — the one number (needsYouCount) and its list,
 * shared by the Today nav badge, the phone tab, the bell's For you tab and the
 * tab title (shell-ia.md §8.2). One cache key, so they always agree; refreshed
 * on the realtime mail signal the sidebar counts already use.
 */
export function useNeedsYou(enabled: boolean) {
  const { locale } = useT();
  const query = useQuery({
    queryKey: [...NEEDS_YOU_QUERY_KEY, locale],
    queryFn: () =>
      apiFetch<NeedsYouResponse>(`${NEEDS_YOU_PATH}?lang=${encodeURIComponent(locale)}`),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!enabled) return;
    const handler = () => void refetch();
    window.addEventListener("conversations-updated", handler);
    return () => window.removeEventListener("conversations-updated", handler);
  }, [enabled, refetch]);
  return query;
}
