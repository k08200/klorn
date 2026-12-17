"use client";

/**
 * Today's "Due soon" data (DUE_DIGEST): the list, "Already handled" and its
 * undo (api routes/due-soon.ts). The key sits under `queryKeys.email.all`, so
 * new mail and every triage action in Mail refresh it as they refresh Today.
 * Asked for only while the server opens the feature to the user (`/me`
 * user.dueDigest); otherwise nothing is requested.
 */

import type {
  DueSoonHandledRequest,
  DueSoonHandledResponse,
  DueSoonItem,
  DueSoonResponse,
} from "@klorn/contract";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";
import { queryKeys } from "../../lib/query-keys";

const DUE_SOON_STALE_MS = 30_000;
/** Overdue and today change with the clock, not only with mail. */
const DUE_SOON_POLL_MS = 5 * 60_000;
const BASE = "/api/commitments/due-soon";

export const dueSoonKey = () => [...queryKeys.email.all, "today", "due-soon"] as const;

export function useDueSoon(enabled: boolean) {
  return useQuery({
    queryKey: dueSoonKey(),
    queryFn: () => apiFetch<DueSoonResponse>(BASE),
    enabled,
    staleTime: DUE_SOON_STALE_MS,
    refetchInterval: enabled ? DUE_SOON_POLL_MS : false,
    refetchIntervalInBackground: false,
  });
}

/** "Already handled": the row leaves the list at once, and comes back if the request fails. */
export function useMarkDueSoonHandled() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (item: Pick<DueSoonItem, "id" | "linkedInboxAccountId">) => {
      const body: DueSoonHandledRequest = { linkedInboxAccountId: item.linkedInboxAccountId };
      return apiFetch<DueSoonHandledResponse>(`${BASE}/${encodeURIComponent(item.id)}/handled`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    },
    onMutate: async (item) => {
      await queryClient.cancelQueries({ queryKey: dueSoonKey() });
      const previous = queryClient.getQueryData<DueSoonResponse>(dueSoonKey());
      if (previous) {
        queryClient.setQueryData<DueSoonResponse>(dueSoonKey(), {
          ...previous,
          items: previous.items.filter((row) => row.id !== item.id),
        });
      }
      return { previous };
    },
    onError: (_err, _item, context) => {
      if (context?.previous) queryClient.setQueryData(dueSoonKey(), context.previous);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: dueSoonKey() }),
  });
}

export function useUndoDueSoonHandled() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (receiptId: string) =>
      apiFetch<DueSoonHandledResponse>(`${BASE}/receipts/${encodeURIComponent(receiptId)}/undo`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: dueSoonKey() }),
  });
}
