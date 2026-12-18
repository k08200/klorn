"use client";

/**
 * Calendar v2 (CALENDAR_V2 / SCHEDULING_PANEL) data hooks. Query keys live under
 * ["calendar", …] so the existing `queryKeys.calendar.all` invalidation (sync,
 * the legacy New event dialog) refreshes these too.
 */

import type {
  CalendarListResponse,
  CalendarWriteMeta,
  NextEventResponse,
  SchedulingProposal,
  SuggestSlotsRequest,
  SuggestSlotsResponse,
} from "@klorn/contract";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api";
import type { ComposerBody } from "./composer/composer-model";
import type { CalendarEvent } from "./month-utils";

/** An event row as GET /api/calendar answers it, with the v2 column and guests. */
export interface CalendarEventV2 extends CalendarEvent {
  sourceAccountId?: string | null;
  calendarId?: string | null;
  provider?: string;
  attendees?: Array<{ email: string }>;
}

export const calendarV2Keys = {
  events: (start: string, end: string) => ["calendar", "events", { from: start, to: end }] as const,
  calendars: () => ["calendar", "v2", "calendars"] as const,
  next: () => ["calendar", "v2", "next"] as const,
  scheduling: (emailId: string) => ["calendar", "v2", "scheduling", emailId] as const,
};

/**
 * Events between two instants (the same key the legacy page uses for a range).
 * While a new range loads, `isPlaceholderData` is true and the data is the
 * previous range's.
 */
export function useCalendarEvents(start: Date, end: Date) {
  const from = start.toISOString();
  const to = end.toISOString();
  return useQuery({
    queryKey: calendarV2Keys.events(from, to),
    queryFn: async () => {
      const data = await apiFetch<{ events: CalendarEventV2[] }>(
        `/api/calendar?start=${encodeURIComponent(from)}&end=${encodeURIComponent(to)}`,
      );
      return Array.isArray(data.events) ? data.events : [];
    },
    enabled: Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()),
    // R8: moving to the next range keeps the current events on screen until
    // the new ones arrive, instead of unmounting the view.
    placeholderData: keepPreviousData,
  });
}

/** The accounts' calendars (?include=readonly: linked accounts' calendars too, read-only). */
export function useCalendarList(enabled = true) {
  return useQuery({
    queryKey: calendarV2Keys.calendars(),
    queryFn: () => apiFetch<CalendarListResponse>("/api/calendar/calendars?include=readonly"),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Up next, refreshed every minute. */
export function useUpNext(enabled = true) {
  return useQuery({
    queryKey: calendarV2Keys.next(),
    queryFn: () => apiFetch<NextEventResponse>("/api/calendar/next"),
    enabled,
    refetchInterval: 60_000,
  });
}

export function useSchedulingProposal(emailId: string, enabled = true) {
  return useQuery({
    queryKey: calendarV2Keys.scheduling(emailId),
    queryFn: () =>
      apiFetch<SchedulingProposal>(`/api/email/${encodeURIComponent(emailId)}/scheduling`),
    enabled: enabled && emailId.length > 0,
    staleTime: 60_000,
  });
}

export type SavedEvent = CalendarEventV2 & Partial<CalendarWriteMeta>;

export function createEvent(body: ComposerBody): Promise<SavedEvent> {
  return apiFetch<SavedEvent>("/api/calendar", { method: "POST", body: JSON.stringify(body) });
}

export function updateEvent(id: string, body: ComposerBody): Promise<SavedEvent> {
  return apiFetch<SavedEvent>(`/api/calendar/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export function deleteEvent(id: string): Promise<void> {
  return apiFetch<void>(`/api/calendar/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function suggestSlots(request: SuggestSlotsRequest): Promise<SuggestSlotsResponse> {
  return apiFetch<SuggestSlotsResponse>("/api/calendar/suggest-slots", {
    method: "POST",
    body: JSON.stringify(request),
  });
}

export interface ParsedEvent {
  title: string;
  startTime: string;
  endTime: string;
  location?: string;
}

export async function parseEventText(text: string): Promise<ParsedEvent | null> {
  const { event } = await apiFetch<{ event: ParsedEvent | null }>("/api/calendar/parse-event", {
    method: "POST",
    body: JSON.stringify({ text }),
  });
  return event;
}
