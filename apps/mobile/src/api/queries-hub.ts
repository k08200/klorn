/**
 * Query keys + hooks for Calendar, Assistant, Files, Accounts, Settings and
 * Plans. A flag-gated route that answers 404 (or /api/teams' 403
 * TEAM_REQUIRED) resolves to `null` — "this deployment does not have it" — so
 * the screen hides that source instead of showing an error.
 */
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { getServices } from "../app/services";
import { busyDaysOfYear, dayStart } from "../screens/calendar/model";
import { isApiError } from "./client";
import type { ImapKind } from "./endpoints";
import type { CalendarEventWire } from "./wire";

export const hk = {
  calendarWeek: (from: string, to: string) => ["calendar", "week", from, to] as const,
  calendarYear: (year: string, timeZone: string) => ["calendar", "year", year, timeZone] as const,
  calendarEvent: (id: string) => ["calendar", "event", id] as const,
  calendarRsvp: (id: string) => ["calendar", "rsvp", id] as const,
  teams: ["calendar", "teams"] as const,
  teamSlots: (id: string, from: string, minutes: number) =>
    ["calendar", "team-slots", id, from, minutes] as const,
  conversations: ["assistant", "conversations"] as const,
  /** Under `conversations`, so a sent turn refreshes both. */
  chatHistory: (q: string) => ["assistant", "conversations", "history", q] as const,
  messages: (id: string) => ["assistant", "messages", id] as const,
  /** The proposals of one conversation; without an id, of every one. */
  chatActions: (id?: string) => ["assistant", "chat-actions", ...(id ? [id] : [])] as const,
  receipt: ["assistant", "receipt"] as const,
  driveFiles: (q: string, provider: string) => ["files", "drive", q, provider] as const,
  driveFile: (id: string) => ["files", "drive-file", id] as const,
  driveLimits: ["files", "limits"] as const,
  googleDrive: ["files", "google-accounts"] as const,
  attachmentMail: ["files", "attachment-mail"] as const,
  outlookInboxes: ["accounts", "outlook"] as const,
  imap: (kind: ImapKind) => ["accounts", "imap", kind] as const,
  linkedCalendars: (source: string) => ["accounts", "calendars", source] as const,
  notifications: ["settings", "notifications"] as const,
  billing: ["settings", "billing"] as const,
  orgCurrent: ["team", "org"] as const,
  orgMembers: ["team", "org", "members"] as const,
  orgInvites: ["team", "org", "invites"] as const,
};

/** 404 (dark route) or 403 TEAM_REQUIRED / Pro-gated read: the feature is not here for this user. */
export function isUnavailable(err: unknown): boolean {
  return isApiError(err) && (err.status === 404 || err.status === 403);
}

async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (isUnavailable(err)) return null;
    throw err;
  }
}

// ── Calendar ────────────────────────────────────────────────────────────────

export function useCalendarRange(start: Date, end: Date, enabled = true) {
  const from = start.toISOString();
  const to = end.toISOString();
  return useQuery({
    queryKey: hk.calendarWeek(from, to),
    queryFn: ({ signal }) =>
      getServices()
        .ep.calendar.events(start, end, { signal })
        .then((r) => (Array.isArray(r.events) ? r.events : [])),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    enabled,
  });
}

/**
 * The days of `year` that have events; null for no year. Kept for the session:
 * asked again only after an event changed here (["calendar"] is invalidated) or
 * when a day old, never on a timer.
 */
export function useCalendarYear(year: string | null, timeZone: string) {
  return useQuery({
    queryKey: hk.calendarYear(year ?? "", timeZone),
    queryFn: async ({ signal }): Promise<ReadonlySet<string>> => {
      const { calendar } = getServices().ep;
      const from = `${year}-01-01`;
      const to = `${Number(year) + 1}-01-01`;
      try {
        const { days } = await calendar.busyDays(from, to, timeZone, { signal });
        return new Set(days.map((d) => d.date));
      } catch (err) {
        // A server from before the route takes "busy-days" for an event's id.
        if (!isApiError(err) || err.status !== 404) throw err;
        const { events } = await calendar.events(dayStart(from, timeZone), dayStart(to, timeZone), {
          signal,
        });
        return busyDaysOfYear(events, year ?? "", timeZone);
      }
    },
    enabled: year !== null,
    staleTime: 24 * 60 * 60_000,
    gcTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    meta: { persist: false },
  });
}

export function useCalendarEvent(id: string | undefined, cached: CalendarEventWire | undefined) {
  return useQuery({
    queryKey: hk.calendarEvent(id ?? ""),
    queryFn: ({ signal }) => getServices().ep.calendar.event(id ?? "", { signal }),
    enabled: !!id && !cached,
    initialData: cached,
  });
}

/**
 * Whether an event takes an answer and the user's current one; null while
 * CALENDAR_RSVP_ENABLED is off (the route 404s), so the detail hides the buttons.
 */
export function useEventRsvp(id: string, enabled: boolean) {
  return useQuery({
    queryKey: hk.calendarRsvp(id),
    queryFn: ({ signal }) => orNull(() => getServices().ep.calendar.rsvp(id, { signal })),
    enabled,
    staleTime: 60_000,
  });
}

export function useTeams(enabled = true) {
  return useQuery({
    queryKey: hk.teams,
    queryFn: ({ signal }) =>
      orNull(() => getServices().ep.teams.list({ signal })).then((r) => r?.teams ?? null),
    staleTime: 10 * 60_000,
    enabled,
  });
}

export function useTeamSlots(teamId: string | null, start: Date, end: Date, minutes: number) {
  return useQuery({
    queryKey: hk.teamSlots(teamId ?? "", start.toISOString(), minutes),
    queryFn: ({ signal }) =>
      getServices().ep.teams.availability(teamId ?? "", start, end, minutes, { signal }),
    enabled: !!teamId,
    staleTime: 60_000,
    meta: { persist: false },
  });
}

/**
 * The user's organization (Klorn Teams, TEAMS_ENABLED) for the sidebar's
 * Team view and Settings' team card. Asked for only while `user.teams` says
 * the routes answer; members only once an organization exists. A failed or
 * dark read leaves `view` null: the app then shows Me alone.
 */
export function useOrg(enabled: boolean) {
  const current = useQuery({
    queryKey: hk.orgCurrent,
    queryFn: ({ signal }) => orNull(() => getServices().ep.orgs.current({ signal })),
    staleTime: 5 * 60_000,
    enabled,
  });
  const data = enabled ? current.data : null;
  const view = data && "me" in data ? data : null;
  const members = useQuery({
    queryKey: hk.orgMembers,
    queryFn: ({ signal }) => getServices().ep.orgs.members({ signal }),
    staleTime: 5 * 60_000,
    enabled: enabled && view !== null,
  });
  return {
    /** The organization and the user's membership, or null (none, closed, failed, unknown). */
    view,
    /** Not known yet whether there is one. */
    viewLoading: enabled && current.isPending,
    members: view ? (members.data?.members ?? null) : null,
    membersLoading: view !== null && members.isPending && !members.data && !members.isError,
    membersFailed: members.isError && !members.data,
    retryMembers: () => void members.refetch(),
  };
}

export type OrgState = ReturnType<typeof useOrg>;

// ── Assistant ───────────────────────────────────────────────────────────────

export function useConversations() {
  return useQuery({
    queryKey: hk.conversations,
    queryFn: ({ signal }) =>
      getServices()
        .ep.assistant.conversations({ signal })
        .then((r) => (Array.isArray(r.conversations) ? r.conversations : [])),
    staleTime: 30_000,
  });
}

/** Every conversation, searched on the server and loaded a page at a time. */
export function useChatHistory(q: string) {
  return useInfiniteQuery({
    queryKey: hk.chatHistory(q),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      getServices().ep.assistant.history(q, pageParam, { signal }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 30_000,
    meta: { persist: false },
  });
}

export function useChatMessages(id: string | null) {
  return useQuery({
    queryKey: hk.messages(id ?? "none"),
    queryFn: ({ signal }) =>
      getServices()
        .ep.assistant.messages(id ?? "", { signal })
        .then((r) => (Array.isArray(r.messages) ? r.messages : [])),
    enabled: !!id,
    staleTime: 15_000,
  });
}

export function useReceipt() {
  return useQuery({
    queryKey: hk.receipt,
    queryFn: ({ signal }) => getServices().ep.assistant.receipt({ signal }),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
}

// ── Files ───────────────────────────────────────────────────────────────────

/** The drive list (null: the drive is off on this deployment). */
export function useDriveFiles(q: string, provider: "KLORN" | "GOOGLE" | "" = "", enabled = true) {
  return useQuery({
    enabled,
    queryKey: hk.driveFiles(q.trim(), provider),
    queryFn: ({ signal }) =>
      orNull(() =>
        getServices().ep.files.list({ q, provider: provider || undefined, limit: 50 }, { signal }),
      ).then((r) => r?.files ?? null),
    staleTime: 60_000,
    placeholderData: (previous) => previous,
  });
}

/** One drive file with its summary (D4: absent while summaries are off). */
export function useDriveFile(id: string | null, enabled = true) {
  return useQuery({
    queryKey: hk.driveFile(id ?? ""),
    queryFn: ({ signal }) => getServices().ep.files.file(id ?? "", { signal }),
    enabled: !!id && enabled,
    staleTime: 5 * 60_000,
  });
}

export function useDriveLimits() {
  return useQuery({
    queryKey: hk.driveLimits,
    queryFn: ({ signal }) => orNull(() => getServices().ep.files.limits({ signal })),
    staleTime: 5 * 60_000,
    meta: { persist: false },
  });
}

export function useGoogleDriveAccounts() {
  return useQuery({
    queryKey: hk.googleDrive,
    queryFn: ({ signal }) =>
      orNull(() => getServices().ep.files.googleAccounts({ signal })).then(
        (r) => r?.accounts ?? null,
      ),
    staleTime: 5 * 60_000,
  });
}

/** How many attachment mails Files reads the attachments of (one detail read each). */
export const ATTACHMENT_MAIL_LIMIT = 8;

export interface AttachmentRow {
  id: string;
  emailId: string;
  filename: string;
  mimeType: string | null;
  size: number | null;
  summary: string | null;
  category: string | null;
  from: string;
  subject: string;
  date: string;
  inboxId: string | null;
}

/**
 * The "Mail attachments" source. The API has no attachment index, so this is
 * GET /api/email?filter=attachments, then GET /api/email/:id for the newest
 * few mails (bounded) — see README "Server gaps".
 */
export function useAttachmentFiles() {
  return useQuery({
    queryKey: hk.attachmentMail,
    queryFn: async ({ signal }) => {
      const { ep } = getServices();
      const list = await ep.files.attachmentMail(1, { signal });
      const mails = (list.emails ?? []).filter((e) => e.attachmentCount > 0);
      const details = await Promise.all(
        mails
          .slice(0, ATTACHMENT_MAIL_LIMIT)
          .map((m) => ep.files.attachmentsOf(m.id, { signal }).catch(() => null)),
      );
      const rows: AttachmentRow[] = [];
      details.forEach((detail, i) => {
        const mail = mails[i];
        if (!detail || !mail) return;
        for (const a of detail.attachments ?? []) {
          rows.push({
            id: a.id,
            emailId: mail.id,
            filename: a.filename,
            mimeType: a.mimeType,
            size: a.size,
            summary: a.summary,
            category: a.category,
            from: mail.from,
            subject: mail.subject,
            date: mail.date,
            inboxId: mail.linkedInboxAccountId,
          });
        }
      });
      return { rows, mails };
    },
    staleTime: 5 * 60_000,
  });
}

// ── Accounts ────────────────────────────────────────────────────────────────

export function useOutlookAvailable() {
  return useQuery({
    queryKey: hk.outlookInboxes,
    queryFn: ({ signal }) => orNull(() => getServices().ep.accounts.outlookInboxes({ signal })),
    staleTime: 10 * 60_000,
  });
}

export function useImapStatus(kind: ImapKind) {
  return useQuery({
    queryKey: hk.imap(kind),
    queryFn: ({ signal }) => orNull(() => getServices().ep.accounts.imapStatus(kind, { signal })),
    staleTime: 5 * 60_000,
  });
}

export function useLinkedCalendars(source: "google" | "outlook" | "caldav") {
  return useQuery({
    queryKey: hk.linkedCalendars(source),
    queryFn: ({ signal }) =>
      orNull(() => getServices().ep.accounts.linkedCalendars(source, { signal })).then(
        (r) => r?.accounts ?? null,
      ),
    staleTime: 5 * 60_000,
  });
}

// ── Settings · Plans ────────────────────────────────────────────────────────

export function useNotificationSettings() {
  return useQuery({
    queryKey: hk.notifications,
    queryFn: ({ signal }) => getServices().ep.settings.notifications({ signal }),
    staleTime: 60_000,
    // Also changed on the web: a settings screen must not open on an old answer.
    refetchOnMount: "always",
  });
}

export function useBillingStatus() {
  return useQuery({
    queryKey: hk.billing,
    queryFn: ({ signal }) => getServices().ep.billing.status({ signal }),
    staleTime: 60_000,
  });
}
