"use client";

import type { SmartActionsOffered } from "@klorn/contract";
import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { queryKeys } from "../../lib/query-keys";
import { smartActionsVisible, smartOffersPath } from "./model";

/**
 * Whether this mail names a day or a time, so "Add to calendar" has something to
 * read. Read by the server from the mail's words, without a model. Not known
 * (older server, no answer): the button stays away rather than lead nowhere.
 */
export function useCalendarOffered(emailId: string): boolean {
  const { user } = useAuth();
  const offers = useQuery({
    queryKey: queryKeys.smartActions.offers(emailId),
    queryFn: () => apiFetch<SmartActionsOffered>(smartOffersPath(emailId)),
    enabled: smartActionsVisible(user, emailId),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return offers.data?.event === true;
}
