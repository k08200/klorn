"use client";

import { useQuery } from "@tanstack/react-query";
import { type AiShare, parseAiShare } from "./ai-share";
import { apiFetch } from "./api";
import { queryKeys } from "./query-keys";
import { captureClientError } from "./sentry";

const STALE_MS = 30_000;

export interface AiShareRead {
  /** Null: nothing to show (not switched on, or it could not be read). */
  share: AiShare | null;
  loading: boolean;
}

/** One read serves the plan block and the usage block of the same page. */
export function useAiShare(): AiShareRead {
  const query = useQuery({
    queryKey: queryKeys.billing.aiShare(),
    staleTime: STALE_MS,
    retry: 1,
    queryFn: async () => {
      try {
        return await apiFetch<{ share?: unknown }>("/api/usage/share");
      } catch (err) {
        captureClientError(err, { scope: "usage.share" });
        throw err;
      }
    },
  });
  return { share: parseAiShare(query.data?.share), loading: query.isPending };
}
