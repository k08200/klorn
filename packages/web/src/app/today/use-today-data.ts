"use client";

/**
 * Today's data (productization plan §1, P6, UNIFIED_HOME). Every block reads
 * through its own query, so one failing block never blanks the page, and all
 * of them start together on mount — there is no waterfall.
 *
 * Requests on load: one list per lane block (PUSH — inside Today's window —
 * MEETING, QUEUE), one
 * grouped count for the INFO row, one calendar range, one briefing status and
 * one pending-approvals read. The connected accounts and the approvals count
 * share their cache entries with Mail and the sidebar, so they are not asked
 * for twice. Nothing here calls a model.
 */

import type {
  BriefingStatus,
  CustomerRepliesResponse,
  CustomerReplyDeadlineRequest,
  CustomerReplyDeadlineResponse,
  CustomerReplyDoneRequest,
  CustomerReplyDoneResponse,
  EmailLaneCountsResponse,
  EmailListResponse,
  LiveTier,
} from "@klorn/contract";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { apiFetch } from "../../lib/api";
import { currentCounts, LANE_COUNTS_RETRY } from "../../lib/lane-counts-query";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";
import { ALL_ACCOUNTS, listRequestPath } from "../email/_v2/model";
import {
  type CalendarEventWire,
  dayRangeInZone,
  eventsOnToday,
  todayHeldQuery,
  todayLaneQuery,
} from "./model";

const MAIL_STALE_MS = 30_000;
/** Safety net behind the WebSocket: refetch while the tab is visible. */
const MAIL_POLL_MS = 60_000;
const CALENDAR_STALE_MS = 60_000;
const BRIEFING_STALE_MS = 60_000;
const APPROVALS_STALE_MS = 30_000;
const APPROVALS_POLL_MS = 60_000;

/**
 * Both keys sit under `queryKeys.email.all`, which is what Mail invalidates
 * after every triage action and on new mail — so a lane move in Mail refreshes
 * Today. The counts key is the one Mail v2 uses for "all accounts", so the two
 * surfaces share that entry outright.
 */
const todayKeys = {
  lane: (lane: LiveTier) => [...queryKeys.email.all, "today", "lane", lane] as const,
  held: () => [...queryKeys.email.all, "today", "held"] as const,
  laneCounts: () => [...queryKeys.email.all, "v2", "lane-counts", ALL_ACCOUNTS] as const,
};

export interface BlockState {
  loading: boolean;
  /** The read failed and there is no earlier answer to show. */
  failed: boolean;
  retry: () => void;
}

const customerRepliesKey = () => [...queryKeys.email.all, "today", "customer-replies"] as const;

/** apiFetch throws `API <status>: …`; a 404 means the request changed or closed. */
export function isDeadlineNotFoundError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith("API 404");
}

/**
 * Sets the user's own deadline on an undated quote request. `dueAt` must be a
 * canonical ISO 8601 UTC instant. On success (and on a 404, where the row is
 * stale) every loaded customer-replies page is refetched before the mutation
 * resolves, so the caller sees the updated list.
 */
export function useSetCustomerReplyDeadline() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: customerRepliesKey() });
  return useMutation({
    mutationFn: ({ emailId, dueAt }: { emailId: string; dueAt: string }) => {
      const body: CustomerReplyDeadlineRequest = { dueAt };
      return apiFetch<CustomerReplyDeadlineResponse>(
        `/api/inbox/customer-replies/${encodeURIComponent(emailId)}/deadline`,
        { method: "PATCH", body: JSON.stringify(body) },
      );
    },
    onSuccess: () => refresh(),
    onError: (err) => {
      if (isDeadlineNotFoundError(err)) return refresh();
      captureClientError(err, { scope: "today.customerReplies.deadline" });
      return undefined;
    },
  });
}

/** Closes (or reopens) a request the user answered in another app, then refetches the list. */
export function useSetCustomerReplyDone() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: customerRepliesKey() });
  return useMutation({
    mutationFn: ({ emailId, done }: { emailId: string; done: boolean }) => {
      const body: CustomerReplyDoneRequest = { done };
      return apiFetch<CustomerReplyDoneResponse>(
        `/api/inbox/customer-replies/${encodeURIComponent(emailId)}/done`,
        { method: "PATCH", body: JSON.stringify(body) },
      );
    },
    onSuccess: () => refresh(),
    onError: (err) => captureClientError(err, { scope: "today.customerReplies.done" }),
  });
}

export function useCustomerReplies() {
  return useInfiniteQuery({
    queryKey: customerRepliesKey(),
    queryFn: ({ pageParam }) =>
      apiFetch<CustomerRepliesResponse>(
        `/api/inbox/customer-replies${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
    staleTime: MAIL_STALE_MS,
    refetchInterval: MAIL_POLL_MS,
  });
}

export function useLaneMail(lane: LiveTier, enabled: boolean) {
  const query = useQuery({
    queryKey: todayKeys.lane(lane),
    queryFn: async () => {
      const view = { lane, account: ALL_ACCOUNTS, filter: "none" as const, search: "" };
      try {
        // One row per thread (W2): `total` then counts threads, like the lane
        // counts. PUSH and QUEUE also ask for Today's window (model.ts todayLaneQuery).
        return await apiFetch<EmailListResponse>(
          `${listRequestPath(view, 1)}${todayLaneQuery(lane)}`,
        );
      } catch (err) {
        captureClientError(err, { scope: "today.lane", lane });
        throw err;
      }
    },
    staleTime: MAIL_STALE_MS,
    refetchInterval: MAIL_POLL_MS,
    enabled,
  });
  return {
    emails: query.data?.emails ?? [],
    total: query.data?.total ?? 0,
    isDemo: query.data?.source === "demo",
    /** The v3 interrupt budget, on PUSH's windowed read only and only under its flag. */
    interruptBudget: query.data?.interruptBudget,
    loading: enabled && query.isLoading,
    failed: query.isError && !query.data,
    retry: () => void query.refetch(),
  };
}

/**
 * Today's "Held back" group: QUEUE mail the interrupt budget held today
 * (model.ts todayHeldQuery). Asked for only when `enabled` — the PUSH read
 * carried the budget, which it does only under the attention policy — so no
 * one else sends this request.
 */
export function useHeldMail(enabled: boolean) {
  const query = useQuery({
    queryKey: todayKeys.held(),
    queryFn: async () => {
      const view = {
        lane: "QUEUE" as const,
        account: ALL_ACCOUNTS,
        filter: "none" as const,
        search: "",
      };
      try {
        return await apiFetch<EmailListResponse>(`${listRequestPath(view, 1)}${todayHeldQuery()}`);
      } catch (err) {
        captureClientError(err, { scope: "today.held" });
        throw err;
      }
    },
    staleTime: MAIL_STALE_MS,
    refetchInterval: MAIL_POLL_MS,
    enabled,
  });
  return {
    emails: query.data ? query.data.emails : null,
    total: query.data ? query.data.total : null,
    isDemo: query.data?.source === "demo",
  };
}

export function useLaneCounts(enabled: boolean) {
  const query = useQuery({
    queryKey: todayKeys.laneCounts(),
    queryFn: () => apiFetch<EmailLaneCountsResponse>("/api/email/lane-counts"),
    staleTime: MAIL_STALE_MS,
    enabled,
    ...LANE_COUNTS_RETRY,
  });
  return {
    counts: currentCounts(query),
    loading: enabled && query.isLoading,
    // Also with an earlier answer in hand: old counts are not shown as if current.
    failed: query.isError,
    retry: () => void query.refetch(),
  };
}

/** New mail arrives over the WebSocket (NotificationBell bridges it here). */
export function useRefreshOnNewMail() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.email.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.briefing.status() });
    };
    window.addEventListener("conversations-updated", refresh);
    return () => window.removeEventListener("conversations-updated", refresh);
  }, [queryClient]);
}

/** Today's events from every connected calendar, in the user's zone. */
export function useTodayEvents(now: Date, timeZone: string, enabled: boolean) {
  const { start, end } = useMemo(() => dayRangeInZone(now, timeZone), [now, timeZone]);
  const from = start.toISOString();
  const to = end.toISOString();
  const query = useQuery({
    queryKey: queryKeys.calendar.events({ from, to }),
    queryFn: async () => {
      const path = `/api/calendar?start=${encodeURIComponent(from)}&end=${encodeURIComponent(to)}`;
      try {
        const data = await apiFetch<{ events: CalendarEventWire[] }>(path);
        return Array.isArray(data.events) ? data.events : [];
      } catch (err) {
        captureClientError(err, { scope: "today.calendar" });
        throw err;
      }
    },
    staleTime: CALENDAR_STALE_MS,
    enabled,
  });
  // D1: drop the neighbouring date's all-day rows the overlap query returns.
  const events = useMemo(
    () => eventsOnToday(query.data ?? [], now, timeZone),
    [query.data, now, timeZone],
  );
  return {
    events,
    loading: enabled && query.isLoading,
    failed: query.isError && !query.data,
    retry: () => void query.refetch(),
  };
}

/** The stored briefing, as written by the scheduler. Reading it runs no model. */
export function useBriefing(enabled: boolean) {
  const query = useQuery({
    queryKey: queryKeys.briefing.status(),
    queryFn: () => apiFetch<BriefingStatus>("/api/briefing/status"),
    staleTime: BRIEFING_STALE_MS,
    enabled,
  });
  return {
    status: query.data ?? null,
    loading: enabled && query.isLoading,
    failed: query.isError && !query.data,
    retry: () => void query.refetch(),
  };
}

/**
 * How many approvals are waiting. Same key, request and timing as the
 * sidebar's count, so the two share one cache entry and one request.
 */
export function usePendingApprovals(enabled: boolean) {
  const query = useQuery({
    queryKey: ["sidebar", "pending-decisions"],
    queryFn: async () => {
      const data = await apiFetch<{ actions: unknown[] }>("/api/chat/pending-actions");
      return Array.isArray(data.actions) ? data.actions.length : 0;
    },
    staleTime: APPROVALS_STALE_MS,
    refetchInterval: APPROVALS_POLL_MS,
    enabled,
  });
  return {
    count: query.data ?? null,
    loading: enabled && query.isLoading,
    failed: query.isError && query.data === undefined,
    retry: () => void query.refetch(),
  };
}
