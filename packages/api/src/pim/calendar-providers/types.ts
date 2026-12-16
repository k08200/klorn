/**
 * CalendarProviderActions — the provider-agnostic surface of a calendar account
 * (step C2 of docs/providers/unified-platform-plan.md; mirrors mail/providers).
 *
 * Shape: `connect` resolves an account's credentials ONCE and answers a
 * `CalendarSession` bound to them. That keeps the order the Google code always
 * had (credentials first, then the user's timezone, then the API) and the
 * number of token lookups per operation unchanged.
 *
 * Result contract, in caller-priority order:
 *   - `{ unsupported: true }` from `connect` - this provider has no calendar
 *     implementation yet. Callers refuse loudly; they must NOT treat it as
 *     "not connected" and fall back to a local-only write.
 *   - `null` from `connect` - the account is not connected (no token, a stale
 *     id, an undecryptable token). Callers keep their existing not-connected
 *     path.
 *   - a session - its methods resolve with data and THROW on a hard failure
 *     (network, 4xx/5xx), exactly as the googleapis calls they wrap did. Each
 *     caller already owns its error policy (soft `{ error }` for the agent,
 *     degrade-to-primary-only for conflicts, a notification for the scheduler),
 *     so the seam does not flatten them into one.
 */

import type { LinkedCalendarAccount } from "@prisma/client";
import type { BusyConflict, ConflictSummary } from "../../google-calendar-time.js";
import type { CalendarProviderName } from "../calendar-rows.js";

/**
 * Which calendar account an operation targets. `linkedAccountId` null is the
 * primary Google login. A linked account carries the row the dispatcher already
 * loaded when it listed the accounts, so connecting costs no further read.
 */
export type CalendarAccountRef =
  | { readonly userId: string; readonly linkedAccountId: null }
  | {
      readonly userId: string;
      readonly linkedAccountId: string;
      readonly linked: LinkedCalendarAccount;
    };

export type CalendarUnsupported = { unsupported: true; error: string };

/** An absolute ISO-8601 instant range. */
export interface CalendarWindow {
  readonly timeMin: string;
  readonly timeMax: string;
}

export interface CalendarListQuery {
  readonly timeMin: string;
  /** Open-ended when absent (the agent's "next N events"). */
  readonly timeMax?: string;
  readonly maxResults: number;
  /**
   * The zone the provider should render times in AND the zone a naive
   * (offset-less) time is read in. When absent, events come back without parsed
   * instants (`startTime`/`endTime` null) - callers that only display raw values
   * do not need a zone.
   */
  readonly timeZone?: string;
}

/**
 * What the cancellation scan asks (C2b): events deleted or cancelled since
 * `updatedMin`, anywhere in the calendar. It is a call of its own so that
 * cancelled events never spend the sync listing's `maxResults` and push live
 * events out, and it carries no time window so a time filter cannot drop a
 * cancelled event that has no start.
 */
export interface CancelledEventsQuery {
  /** RFC 3339 instant: only events changed at or after it are considered. */
  readonly updatedMin: string;
}

export interface CancelledEventsResult {
  /** The ids (in the source calendar) of the events the provider reports cancelled. */
  readonly externalIds: readonly string[];
  /**
   * The cancelled ids that are not themselves an instance of a recurring series:
   * single events and whole series. An instance row of a deleted series is keyed
   * off its series id (`<seriesId>_<start>`), and a deleted series is reported
   * only as the series itself.
   */
  readonly seriesIds: readonly string[];
  /** True when the provider had more pages than the scan's cap: some cancellations were not seen. */
  readonly truncated: boolean;
  /**
   * When truncated: the `updated` instant of the last event read, results being
   * ordered by `updated`. The next scan can start exactly there; null when the
   * provider gave none.
   */
  readonly resumeUpdatedMin: string | null;
}

/** One event of a provider calendar, as the provider reported it. */
export interface ProviderCalendarEvent {
  /** The id in the source calendar; '' when the provider sent none. */
  readonly externalId: string;
  readonly summary: string | null;
  readonly description: string | null;
  readonly location: string | null;
  readonly meetingLink: string | null;
  /**
   * People the invite lists (CalendarEvent.attendeeCount); null when it lists
   * none or omitted them. Absent for a provider that does not report attendees.
   */
  readonly attendeeCount?: number | null;
  /** A date-time, or a YYYY-MM-DD date for an all-day event; '' when absent. */
  readonly start: string;
  readonly end: string;
  readonly allDay: boolean;
  /** Instants; null unless the query named a `timeZone`, or when start/end is missing. */
  readonly startTime: Date | null;
  readonly endTime: Date | null;
  /**
   * The calendar the event was listed from, for the window reconcile: a CalDAV
   * collection as `calendarKeyOf` (pim/caldav/caldav-listing.ts) names it (C3), or
   * Outlook's one `outlook:default`. Absent elsewhere.
   */
  readonly calendarKey?: string;
  /**
   * Google only: the calendar's owner declined this invitation (their own attendee
   * entry, `self: true`, is `declined`). Absent elsewhere.
   */
  readonly declinedBySelf?: boolean;
}

/**
 * One attendee of a listed meeting, for co-attendance counting only. Held in
 * memory during the sync and never stored: only a counted contact's normalised
 * address reaches the database, as its ContactCoAttendance row key.
 */
export interface MeetingAttendee {
  /** As the provider sent it; '' when absent. The counter normalises it. */
  readonly email: string;
  /** The calendar owner's own entry. */
  readonly self: boolean;
  /** This attendee organised the event. */
  readonly organizer: boolean;
  /** A room or equipment, not a person. */
  readonly resource: boolean;
  /** accepted | tentative | needsAction | declined; null when absent. */
  readonly responseStatus: string | null;
}

/** One event of a past window, as co-attendance counting reads it. */
export interface ProviderMeeting {
  /**
   * The event's identity across the user's calendars, so one meeting in two
   * calendars is one meeting: Google's iCalUID plus the instance's original start
   * (as an instant), else its event id. '' when the provider sent neither.
   */
  readonly identity: string;
  /**
   * The provider's event id (Google `id`, already in the listing's field mask), so a
   * reader can find the CalendarEvent row of the same source (externalId). Optional:
   * co-attendance counting keys on `identity` and never reads it.
   */
  readonly eventId?: string | null;
  readonly cancelled: boolean;
  readonly allDay: boolean;
  readonly startTime: Date | null;
  readonly endTime: Date | null;
  /** The provider left attendees out (over the listing's attendee cap, or a hidden guest list). */
  readonly attendeesOmitted: boolean;
  /** The calendar owner organised the event (Google: `organizer.self`). */
  readonly organizedBySelf: boolean;
  readonly attendees: readonly MeetingAttendee[];
}

export interface MeetingListing {
  readonly meetings: readonly ProviderMeeting[];
  /** More events than the listing's page cap: the latest ones were not read. */
  readonly truncated: boolean;
  /**
   * The start of the last event listed (events come in start order), never later
   * than it really was; null when nothing was listed. When `truncated`, every
   * event that ends before this instant's UTC day was listed.
   */
  readonly lastStart: Date | null;
}

export interface CalendarCreateInput {
  readonly summary: string;
  readonly description?: string;
  readonly location?: string;
  readonly startTime: string;
  readonly endTime: string;
  readonly allDay: boolean;
  /** The user's IANA zone, applied to a naive (offset-less) start/end. */
  readonly timeZone: string;
  /** Invitees; the provider emails them when non-empty. */
  readonly attendees?: readonly string[];
  /** One popup reminder this many minutes before the start; the calendar's default when absent. */
  readonly reminderMinutes?: number;
  /** The calendar of the account to write to; the account's primary when absent. */
  readonly calendarId?: string;
  /**
   * Whether the provider emails the attendees. Absent keeps the older rule
   * (invitations exactly when attendees are given); "none" adds them silently.
   */
  readonly sendUpdates?: CalendarSendUpdates;
}

/** Whether a write emails its attendees. */
export type CalendarSendUpdates = "all" | "none";

/** Both or neither of startTime/endTime - a provider needs a consistent pair. */
export interface CalendarEventPatch {
  readonly summary?: string;
  readonly description?: string | null;
  readonly location?: string | null;
  readonly startTime?: string;
  readonly endTime?: string;
  readonly allDay?: boolean;
  readonly timeZone: string;
  /** Replaces the invitee list when present. */
  readonly attendees?: readonly string[];
  /** The calendar the event lives in; the account's primary when absent. */
  readonly calendarId?: string;
  /** As on create; absent sends nothing (the provider's default for an edit). */
  readonly sendUpdates?: CalendarSendUpdates;
}

/** One calendar of an account, as `listCalendars` reports it. */
export interface ProviderCalendar {
  readonly id: string;
  readonly name: string;
  readonly color: string | null;
  readonly foregroundColor: string | null;
  readonly primary: boolean;
  readonly timeZone: string | null;
  /** Klorn can write events to it through this account's grant. */
  readonly writable: boolean;
}

/** What the provider stored, after its own offset/zone resolution (the canonical values). */
export interface CalendarEventWritten {
  readonly eventId?: string | null;
  readonly htmlLink?: string | null;
  readonly canonicalStart: string | null;
  readonly canonicalEnd: string | null;
}

/** One person's free/busy. `blocks` null = their calendar is not visible: unknown, never free. */
export interface PersonFreeBusy {
  readonly email: string;
  readonly blocks: Array<{ start: string; end: string }> | null;
  /**
   * True when the provider returned ANY busy entry, including one missing its
   * start or end (which `blocks` leaves out). A malformed entry still reads as
   * busy: the safe direction, never a false "free".
   */
  readonly anyBusy: boolean;
}

/**
 * A listing that says whether it is the provider's COMPLETE set of events for its
 * window (step C3). Only a provider that sees every event of a window in one fetch
 * (CalDAV with a time-range query) can make that promise; the sync then removes the
 * rows of that window the listing no longer has. `complete` is false whenever
 * anything was left out: a calendar that failed, a cap that was hit, an object that
 * could not be read.
 */
export interface CalendarWindowListing {
  readonly events: ProviderCalendarEvent[];
  readonly complete: boolean;
  /** The window the listing covers: the query's timeMin, and its timeMax (or the default end). */
  readonly window: CalendarWindow;
  /** When the listing started: a row written after it (by a concurrent sync) is never removed. */
  readonly listedAt: Date;
  /**
   * The calendars the listing read (CalDAV collections, or `outlook:default`). A row of any other
   * calendar is unknown to it, never removed for being absent.
   */
  readonly calendarKeys?: readonly string[];
}

export interface CalendarSession {
  readonly provider: CalendarProviderName;
  listEvents(query: CalendarListQuery): Promise<ProviderCalendarEvent[]>;
  /**
   * The window's events and whether that is all of them (C3: CalDAV and Outlook). The
   * sync prefers it to `listEvents` when present. Throws like `listEvents`.
   */
  listWindow?(query: CalendarListQuery): Promise<CalendarWindowListing>;
  /**
   * The ids of events deleted or cancelled since `query.updatedMin` (C2b), for the
   * row sync to remove. Optional: a provider without it simply never removes rows
   * upstream, as before. THROWS on a hard failure like every other method; the
   * sync treats that as "no cancellations this time", never as a failed sync.
   */
  listCancelledEvents?(query: CancelledEventsQuery): Promise<CancelledEventsResult>;
  /**
   * The window's events with their attendees, for co-attendance counting
   * (pim/coattendance/). Optional: only Google implements it; a provider without it
   * is never counted. THROWS on a hard failure; the counter never fails the sync.
   */
  listMeetingAttendees?(window: CalendarWindow): Promise<MeetingListing>;
  createEvent(input: CalendarCreateInput): Promise<CalendarEventWritten>;
  updateEvent(eventId: string, patch: CalendarEventPatch): Promise<CalendarEventWritten>;
  /** `calendarId` absent = the account's primary calendar. */
  deleteEvent(eventId: string, calendarId?: string): Promise<void>;
  /**
   * The account's calendars with their colours (calendar redesign Phase 0).
   * Optional: a provider without it lists none. THROWS on a hard failure.
   */
  listCalendars?(): Promise<ProviderCalendar[]>;
  /** Whether the event exists in that calendar (a 404 / 410 is false). THROWS on other failures. */
  hasEvent?(calendarId: string, eventId: string): Promise<boolean>;
  /**
   * The calendar owner's place on an event's guest list, for answering the
   * invitation (POST /api/calendar/:id/rsvp). null when the event is gone (404 /
   * 410 / cancelled). Optional: only Google implements it. THROWS on other failures.
   */
  readInvitation?(calendarId: string, eventId: string): Promise<SelfInvitation | null>;
  /**
   * Set the calendar owner's own answer on an event they are invited to. Changes
   * only their attendee entry; nobody is emailed (the organizer sees the answer on
   * the guest list). Returns false when the event is gone or lists no entry for
   * the owner. THROWS on other failures.
   */
  answerInvitation?(
    calendarId: string,
    eventId: string,
    answer: InvitationAnswer,
  ): Promise<boolean>;
  /** Move an event between two calendars of the account. */
  moveEvent?(eventId: string, fromCalendarId: string, toCalendarId: string): Promise<void>;
  /**
   * Busy blocks across every calendar the account writes to. A 403 means the
   * token predates the calendar.readonly scope; callers may degrade to
   * `primaryBusyBlocks`.
   */
  busyBlocks(window: CalendarWindow): Promise<BusyConflict[]>;
  /** Busy blocks of the account's primary calendar only - the degraded path. */
  primaryBusyBlocks(window: CalendarWindow): Promise<ConflictSummary[]>;
  /** Other people's free/busy by email, for the addresses this account can see. */
  peopleFreeBusy(emails: readonly string[], window: CalendarWindow): Promise<PersonFreeBusy[]>;
}

/** An answer to an invitation, as Google's attendee `responseStatus` names it. */
export type InvitationAnswer = "accepted" | "tentative" | "declined";

/** The calendar owner's place on one event's guest list. */
export interface SelfInvitation {
  /** The owner organised the event (Google `organizer.self`). */
  readonly organizer: boolean;
  /** The guest list carries an entry for the owner (`self: true`). */
  readonly invited: boolean;
  /** Their answer; "needsAction" = not answered, null when not invited. */
  readonly response: InvitationAnswer | "needsAction" | null;
}

export interface CalendarProviderActions {
  readonly provider: CalendarProviderName;
  connect(account: CalendarAccountRef): Promise<CalendarSession | CalendarUnsupported | null>;
}

/**
 * Thrown by a read-only provider's write methods (createEvent, updateEvent,
 * deleteEvent). Nothing calls them on a linked session today (writes go through
 * the primary Google calendar), so this is a guard, not a flow: a future caller
 * that routes a write to a read-only account fails loudly instead of silently
 * dropping the write.
 */
export class CalendarReadOnlyError extends Error {
  constructor(readonly provider: CalendarProviderName) {
    super(`Calendar provider ${provider} is read-only from Klorn.`);
    this.name = "CalendarReadOnlyError";
  }
}

/** True when `connect` answered the explicit unsupported result. */
export function isCalendarUnsupported(
  result: CalendarSession | CalendarUnsupported | null,
): result is CalendarUnsupported {
  return result !== null && "unsupported" in result;
}
