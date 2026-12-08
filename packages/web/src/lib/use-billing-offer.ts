"use client";

import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./api";
import { type AiAllowance, parseAiAllowance, parseTrialDays } from "./pro-moments";
import { queryKeys } from "./query-keys";
import { captureClientError } from "./sentry";

/** How long one read of the billing status serves the Pro moments on a page. */
const STATUS_STALE_MS = 60_000;
/** One retry: during an outage the offer falls back fast instead of waiting. */
const STATUS_RETRIES = 1;

export interface BillingOffer {
  /** The trial checkout grants (api TRIAL_DAYS); null until read or unknown. */
  trialDays: number | null;
  /** A Free user's daily AI allowance; null for anyone else or until read. */
  aiAllowance: AiAllowance | null;
}

/**
 * The slice of GET /api/billing/status the in-app Pro moments need. Shared
 * through the query cache, so the reader's offer, the mailbox gate and the
 * allowance banner make one request between them. Display only: a failed read
 * leaves both fields null (no trial length quoted, no banner).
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
    trialDays: parseTrialDays(query.data?.trialDays),
    aiAllowance: parseAiAllowance(query.data?.aiAllowance),
  };
}
