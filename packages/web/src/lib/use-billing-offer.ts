"use client";

import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { type AiAllowance, parseAiAllowance } from "./pro-moments";
import { queryKeys } from "./query-keys";
import { captureClientError } from "./sentry";

/** How long one read of the billing status serves the Pro moments on a page. */
const STATUS_STALE_MS = 60_000;
/** One retry: during an outage the offer falls back fast instead of waiting. */
const STATUS_RETRIES = 1;

export interface BillingOffer {
  /** A Free user's daily AI allowance; null for anyone else or until read. */
  aiAllowance: AiAllowance | null;
}

/**
 * The slice of GET /api/billing/status the in-app Pro moments need. Shared
 * through the query cache. Display only: a failed read leaves it null (no banner).
 */
export function useBillingOffer(enabled: boolean): BillingOffer {
  const query = useQuery({
    queryKey: queryKeys.billing.status(),
    enabled,
    staleTime: STATUS_STALE_MS,
    retry: STATUS_RETRIES,
    queryFn: async () => {
      try {
        return await apiFetch<Record<string, unknown>>("/api/billing/status");
      } catch (err) {
        captureClientError(err, { scope: "billing.status.offer" });
        throw err;
      }
    },
  });
  return {
    aiAllowance: parseAiAllowance(query.data?.aiAllowance),
  };
}
