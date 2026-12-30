"use client";

import type { NeedsYouResponse } from "@klorn/contract";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { needsYouKey } from "../../app/today/use-needs-you";
import { apiFetch } from "../../lib/api";
import { TODAY_HOME } from "../../lib/home";
import { useT } from "../../lib/i18n";
import { NEEDS_YOU_PATH, NEEDS_YOU_QUERY_KEY } from "../../lib/shell-v3";

/**
 * GET /api/today/needs-you — the one number (needsYouCount) and its list,
 * shared by the Today nav badge, the phone tab, the bell's For you tab and the
 * tab title (shell-ia.md §8.2). One cache key, so they always agree; refreshed
 * on the realtime mail signal the sidebar counts already use.
 *
 * On Today the page reads the same list for its rows, so there both use the
 * page's key: one request, not two at once, for the slowest read of the opening.
 * Elsewhere the key stays outside `email.all`, so a mail handled in Mail does
 * not run this read again.
 */
export function useNeedsYou(enabled: boolean) {
  const { locale } = useT();
  const onToday = usePathname() === TODAY_HOME;
  const query = useQuery({
    queryKey: onToday ? needsYouKey(locale) : [...NEEDS_YOU_QUERY_KEY, locale],
    queryFn: () =>
      apiFetch<NeedsYouResponse>(`${NEEDS_YOU_PATH}?lang=${encodeURIComponent(locale)}`),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
    // Keep the number on screen while the other key loads.
    placeholderData: keepPreviousData,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!enabled) return;
    // On Today the page refreshes the shared entry on the same signal
    // (useRefreshOnNewMail): wait for it and join its request. If the page is
    // not running, this starts the request.
    const handler = () => {
      if (onToday) setTimeout(() => void refetch({ cancelRefetch: false }), 0);
      else void refetch();
    };
    window.addEventListener("conversations-updated", handler);
    return () => window.removeEventListener("conversations-updated", handler);
  }, [enabled, onToday, refetch]);
  return query;
}
