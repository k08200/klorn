"use client";

/**
 * Everyone on the strip, from reads the app already makes: Needs you, Due soon
 * and Waiting on. Each source fails on its own; the strip then shows the rest.
 * None of them calls a model.
 */

import type { WaitingOnResponse } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useDueSoon } from "../../app/today/use-due-soon";
import { useNeedsYou } from "../../app/today/use-needs-you";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import {
  type Clock,
  looseDeadlines,
  otherNeeds,
  peopleAwaited,
  peopleWaiting,
} from "../../lib/people-home";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";

const WAITING_ON_STALE_MS = 5 * 60_000;

function useWaitingOn(enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.email.all, "people-home", "waiting-on"],
    queryFn: async () => {
      try {
        return await apiFetch<WaitingOnResponse>("/api/email/waiting-on");
      } catch (err) {
        captureClientError(err, { scope: "peopleHome.waitingOn" });
        throw err;
      }
    },
    enabled,
    staleTime: WAITING_ON_STALE_MS,
  });
}

/** `hidden`: mails answered or put off here, before the server's list says so. */
export function usePeople(clock: Clock, hidden: ReadonlySet<string>) {
  const { locale } = useT();
  const { user, hasMailSource } = useAuth();
  const enabled = user !== null && hasMailSource !== false;
  const needsYou = useNeedsYou(locale, enabled);
  const dueSoon = useDueSoon(enabled && user?.dueDigest === true);
  const waitingOn = useWaitingOn(enabled);

  const dueLoading = dueSoon.isLoading;
  const { data, loading, failed, retry } = needsYou;
  const people = useMemo(() => {
    const items = (data?.items ?? []).filter((item) => !hidden.has(item.sourceId));
    const due = (dueSoon.data?.items ?? []).filter(
      (item) => item.emailId === null || !hidden.has(item.emailId),
    );
    const waiting = peopleWaiting(items, due, clock);
    return {
      waiting,
      awaited: peopleAwaited(waitingOn.data?.items ?? []),
      deadlines: looseDeadlines(due, waiting),
      others: otherNeeds(items),
      loading,
      /** The order will not change by itself any more: every ranked source is here. */
      settled: !loading && !dueLoading,
      failed,
      incomplete: (data?.incomplete.length ?? 0) > 0,
    };
  }, [data, loading, failed, dueSoon.data, waitingOn.data, hidden, clock, dueLoading]);
  return { ...people, retry };
}

export type People = ReturnType<typeof usePeople>;
