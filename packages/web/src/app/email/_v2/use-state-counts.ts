"use client";

/** The number of matters in each state: the one source for Mail, Home and the badges. */

import type { MailStateCounts, MailStateCountsResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../../lib/api";
import { queryKeys } from "../../../lib/query-keys";
import { type AccountScope, ALL_ACCOUNTS } from "./model";

const STALE_MS = 30_000;

/** Null while they are not known: a screen then shows no number, never 0. */
export function useStateCounts(account: AccountScope, enabled = true): MailStateCounts | null {
  const query = useQuery({
    // Under `email.all`: whatever refreshes the lists refreshes the numbers.
    queryKey: [...queryKeys.email.all, "states", "counts", account],
    queryFn: () => {
      const inbox = account === ALL_ACCOUNTS ? "" : `?inbox=${encodeURIComponent(account)}`;
      return apiFetch<MailStateCountsResponse>(`/api/email/states${inbox}`);
    },
    staleTime: STALE_MS,
    enabled,
  });
  return query.data?.counts ?? null;
}
