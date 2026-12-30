"use client";

/**
 * Today v3's "Needs you" read (shell-ia.md §4.2, §8.2; SHELL_V3): one
 * `GET /api/today/needs-you` for the ranked rows and the app's one number. The
 * key sits under `queryKeys.email.all`, which Mail invalidates after every
 * triage action and on new mail, so a row handled in Mail leaves Today too;
 * approvals decided on Today invalidate it explicitly (needs-you-review.tsx).
 * Reading it calls no model.
 */

import type { NeedsYouResponse } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { apiFetch } from "../../lib/api";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";

const NEEDS_YOU_STALE_MS = 30_000;
/** Safety net behind the WebSocket, like Today's lane reads. */
const NEEDS_YOU_POLL_MS = 60_000;

/** Every language variant of the list: invalidate this prefix. */
export const needsYouRootKey = () => [...queryKeys.email.all, "today", "needs-you"] as const;
export const needsYouKey = (lang: string) => [...needsYouRootKey(), lang] as const;

/** `own=1`: this client can open the user's own QUEUE mail (kind "queueMail"). */
export function needsYouPath(lang: string): string {
  return `/api/today/needs-you?lang=${encodeURIComponent(lang)}&own=1`;
}

export function useNeedsYou(lang: string, enabled = true) {
  const query = useQuery({
    queryKey: needsYouKey(lang),
    queryFn: async () => {
      try {
        return await apiFetch<NeedsYouResponse>(needsYouPath(lang));
      } catch (err) {
        captureClientError(err, { scope: "today.needsYou" });
        throw err;
      }
    },
    staleTime: NEEDS_YOU_STALE_MS,
    refetchInterval: NEEDS_YOU_POLL_MS,
    enabled,
  });
  return {
    data: query.data ?? null,
    /** When this list arrived (ms). */
    readAt: query.dataUpdatedAt,
    loading: enabled && query.isLoading,
    failed: query.isError && !query.data,
    retry: () => void query.refetch(),
  };
}

/** Re-read the list after a decision taken on Today. */
export function useInvalidateNeedsYou() {
  const queryClient = useQueryClient();
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: needsYouRootKey() }),
    [queryClient],
  );
}
