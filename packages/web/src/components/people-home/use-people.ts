"use client";

/**
 * Everyone on the strip, from reads the app already makes: Needs you, Due soon
 * and Waiting on. Each source fails on its own; the strip then shows the rest.
 * None of them calls a model.
 */

import type { WaitingOnResponse } from "@klorn/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useDueSoon } from "../../app/today/use-due-soon";
import { needsYouRootKey, useNeedsYou } from "../../app/today/use-needs-you";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useT } from "../../lib/i18n";
import { fourStatesOn } from "../../lib/mail-state";
import {
  type Clock,
  looseDeadlines,
  otherNeeds,
  peopleAwaited,
  peopleWaiting,
  stillWaiting,
} from "../../lib/people-home";
import { queryKeys } from "../../lib/query-keys";
import { captureClientError } from "../../lib/sentry";

const WAITING_ON_STALE_MS = 5 * 60_000;

const waitingOnKey = [...queryKeys.email.all, "people-home", "waiting-on"] as const;

function useWaitingOn(enabled: boolean) {
  return useQuery({
    queryKey: waitingOnKey,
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

/**
 * One read of the list for the strip, the badge and the title; its key sits under
 * `email.all`, so a mail handled in Mail leaves the strip too.
 * `active`: the strip is on this page. Elsewhere only the badge's number is read.
 * `hidden`: mails answered or put off here, before the server's list says so.
 * `left`: when each answer went out.
 */
export function usePeople(
  clock: Clock,
  hidden: ReadonlySet<string>,
  left: ReadonlyMap<string, number>,
  active: boolean,
) {
  const { user, hasMailSource } = useAuth();
  const enabled = active && user !== null && hasMailSource !== false;
  const { locale } = useT();
  const states = fourStatesOn(user);
  const needsYou = useNeedsYou(locale, user !== null);
  const dueSoon = useDueSoon(enabled && !states && user?.dueDigest === true);
  const waitingOn = useWaitingOn(enabled);

  const dueLoading = dueSoon.isLoading;
  const { data, readAt, loading, failed, retry } = needsYou;

  // New mail (the bell bridges the server's message to this event).
  const queryClient = useQueryClient();
  useEffect(() => {
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: needsYouRootKey() });
      void queryClient.invalidateQueries({ queryKey: waitingOnKey });
    };
    window.addEventListener("conversations-updated", refresh);
    return () => window.removeEventListener("conversations-updated", refresh);
  }, [queryClient]);

  const people = useMemo(() => {
    const items = stillWaiting(data?.items ?? [], hidden, left, readAt);
    const open = new Set(items.map(({ sourceId }) => sourceId));
    const due = (dueSoon.data?.items ?? []).filter(
      ({ emailId }) => emailId === null || !hidden.has(emailId) || open.has(emailId),
    );
    // With the states a matter brings its own day; a second source would differ from Mail.
    const waiting = peopleWaiting(items, states ? [] : due, clock);
    return {
      waiting,
      // With the states, whoever did not answer in time is the user's own matter again.
      awaited: peopleAwaited(waitingOn.data?.items ?? []).filter(
        ({ address, sent }) =>
          !states ||
          sent.some((mail) => mail.late === true) ||
          !waiting.some((person) => person.address === address),
      ),
      deadlines: states ? [] : looseDeadlines(due, waiting),
      others: otherNeeds(items),
      loading,
      /** The order will not change by itself any more: every ranked source is here. */
      settled: active && !loading && !dueLoading,
      /** The one number (null until read), without what is hidden here before the server knows. */
      needsYouCount: data
        ? Math.max(0, data.needsYouCount - ((data.items?.length ?? 0) - items.length))
        : null,
      failed,
      incomplete: (data?.incomplete?.length ?? 0) > 0,
    };
  }, [
    data,
    readAt,
    loading,
    failed,
    dueSoon.data,
    waitingOn.data,
    hidden,
    left,
    clock,
    dueLoading,
    active,
    states,
  ]);
  return { ...people, retry };
}

export type People = ReturnType<typeof usePeople>;
