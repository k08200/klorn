/**
 * Wire contract for the calendar redesign, Phase 0 (docs/design/redesign-2026-12/
 * calendar.md §11): which calendars an event can be written to, free/busy and
 * suggested slots for Find a time, the Schedule panel's reading of a mail, and
 * the lightweight Up next feed for the tray, the menu bar and the Dock.
 *
 * Built by packages/api/src/routes/calendar.ts, calendar-freebusy.ts and
 * email-scheduling.ts. Every route here but busy-days sits behind CALENDAR_V2 or
 * SCHEDULING_PANEL (both OFF by default, cohort-capable): while off they answer
 * an unregistered route's 404, and POST/PATCH /api/calendar ignore the fields
 * below exactly as before.
 */

/**
 * Where an event is written: an account and one of its calendars.
 * `account` is "primary" (the Google login) or a LinkedCalendarAccount id.
 * `calendarId` is the provider's id; "primary" names the account's own calendar.
 */
export interface CalendarRef {
  account: string;
  calendarId: string;
}

/** One calendar of an account. Only `writable` ones are valid `calendarRef` targets. */
export interface WritableCalendar {
  ref: CalendarRef;
  name: string;
  /** `#rrggbb` as the provider colours it; null when it gave none. */
  color: string | null;
  /** Text colour on `color`; null when the provider gave none. */
  foregroundColor: string | null;
  /** The account's own (default) calendar. */
  primary: boolean;
  /** IANA zone of the calendar; null when the provider gave none. */
  timeZone: string | null;
  writable: boolean;
}

/** One account in `GET /api/calendar/calendars`. */
export interface CalendarAccountCalendars {
  /** "primary" or the LinkedCalendarAccount id. */
  account: string;
  provider: string;
  /** The account address; null for the primary login when it is not known. */
  email: string | null;
  /**
   * Why nothing of this account can be written: "read_only" (Klorn holds a
   * read-only grant there), "not_connected", "unavailable" (the provider did not
   * answer). null when its calendars were listed.
   */
  readOnlyReason: "read_only" | "not_connected" | "unavailable" | null;
  calendars: WritableCalendar[];
}

export interface CalendarListResponse {
  accounts: CalendarAccountCalendars[];
  /** Where a new event goes when the request names no calendar. */
  defaultRef: CalendarRef;
}

/** One invitee of an event write. */
export interface CalendarAttendeeWire {
  email: string;
}

/**
 * The fields CALENDAR_V2 adds to `POST /api/calendar` and `PATCH /api/calendar/:id`.
 * All optional: a request without them behaves as before (the primary calendar;
 * invitations only for a request with attendees, as the team-mode draft always did).
 */
export interface CalendarEventWriteV2 {
  calendarRef?: CalendarRef;
  /** IANA zone a naive start/end is read in; the user's zone when absent. */
  timeZone?: string;
  /** Plain addresses (the older shape) or attendee objects. */
  attendees?: Array<string | CalendarAttendeeWire>;
  /**
   * Email the attendees. Defaults to false when the request carries no
   * attendees; a request with attendees and no `sendInvites` keeps its older
   * meaning (they are invited). true writes an ActionReceipt first.
   */
  sendInvites?: boolean;
  /** The mail the event comes from: its inbox account picks the default calendar. */
  sourceEmailId?: string;
  /**
   * The invite payload hash the client showed the user (optional). When given,
   * the server refuses (409) a write whose payload hashes differently.
   */
  approvedPayloadHash?: string;
}

/** The receipt of an invitation send (the deterministic floor's `send_invites`). */
export interface InviteReceiptWire {
  id: string;
  v: string;
  action: "send_invites";
  payloadHash: string;
  approvedAt: string;
}

/** What a CALENDAR_V2 write adds to the event it answers. */
export interface CalendarWriteMeta {
  calendarRef: CalendarRef;
  /** true when the request named no calendar and the source inbox's could not be written. */
  calendarFallback: boolean;
  invitesSent: boolean;
  inviteReceipt: InviteReceiptWire | null;
}

/**
 * The calendar event as clients read it, with the fields the redesign adds.
 * The older routes answer a subset (no `calendarRef`, `attendees`, `isDraft`).
 */
export interface CalendarEventWire {
  id: string;
  title: string;
  description: string | null;
  startTime: string;
  endTime: string;
  allDay: boolean;
  location: string | null;
  meetingLink: string | null;
  /** The linked account the row was synced from; null = the primary calendar or a local row. */
  sourceAccountId: string | null;
  calendarRef?: CalendarRef | null;
  timeZone?: string | null;
  attendees?: CalendarAttendeeWire[];
  /** A proposal the user has not saved (the grid's dashed block). */
  isDraft?: boolean;
}

/** A half-open busy interval, ISO instants. */
export interface BusyIntervalWire {
  start: string;
  end: string;
}

/** `POST /api/calendar/freebusy` body. */
export interface FreeBusyRequest {
  emails: string[];
  start: string;
  end: string;
}

export interface PersonFreeBusyWire {
  email: string;
  /** null = this calendar is not visible to the user: unknown, never free. */
  busy: BusyIntervalWire[] | null;
  /** Where the busy times came from; null when unknown. */
  source: "calendar" | "org" | null;
}

export interface FreeBusyResponse {
  start: string;
  end: string;
  timeZone: string;
  self: { busy: BusyIntervalWire[] };
  people: PersonFreeBusyWire[];
  /** People whose calendars the user cannot see. */
  unknownMembers: string[];
}

/** Working hours a suggested slot must sit inside, in every zone of `tzs`. */
export interface WorkingHoursWire {
  /** `HH:MM`, 24h. */
  start: string;
  end: string;
  /** ISO weekdays, 1 = Monday … 7 = Sunday. Monday–Friday when absent. */
  days?: number[];
}

/** `POST /api/calendar/suggest-slots` body. */
export interface SuggestSlotsRequest {
  emails: string[];
  durationMin: number;
  range: { start: string; end: string };
  workingHours?: WorkingHoursWire;
  /** The zones a slot must be inside working hours in; the user's zone when absent. */
  tzs?: string[];
}

/** One slot's wall-clock reading in one zone (for "Copy times" in their time). */
export interface SlotLocalTime {
  timeZone: string;
  /** `YYYY-MM-DD` */
  date: string;
  /** `HH:MM` */
  start: string;
  end: string;
}

export interface SuggestedSlotWire {
  start: string;
  end: string;
  local: SlotLocalTime[];
}

export interface SuggestSlotsResponse {
  slots: SuggestedSlotWire[];
  durationMin: number;
  timeZones: string[];
  checkedMembers: string[];
  unknownMembers: string[];
}

/** An event of the user's calendar a proposed time collides with. */
export interface SchedulingConflict {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
}

/** One time the mail proposes, checked against free/busy. */
export interface SchedulingSlot {
  start: string;
  end: string;
  /** `YYYY-MM-DD` / `HH:MM` in `timeZone`. */
  date: string;
  time: string;
  /** The sentence the time was read from, verbatim from the mail. */
  quote: string;
  mine: { status: "free" | "conflict"; conflicts: SchedulingConflict[] };
  /** The sender's free/busy when their calendar is visible; "unknown" otherwise. */
  sender: { status: "free" | "busy" | "unknown" };
}

/** `GET /api/email/:id/scheduling` */
export interface SchedulingProposal {
  emailId: string;
  /** "primary" or the LinkedInboxAccount id the mail arrived in. */
  inboxAccount: string;
  timeZone: string;
  durationMin: number;
  senderEmail: string | null;
  slots: SchedulingSlot[];
  /** Wording that names a day or a time but not both (the panel asks). */
  unresolved: Array<{ quote: string; question: "date" | "time" | "meridiem" | "when" }>;
  /** Where "Use this time" writes by default (the inbox account's calendar). */
  defaultRef: CalendarRef;
  calendarFallback: boolean;
}

/** One event of `GET /api/calendar/next`. */
export interface NextEventWire {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  location: string | null;
  /**
   * A join link that passed the server's check: https, no credentials, on a
   * known meeting host (Meet, Zoom, Teams, Webex). null otherwise — a native
   * shell opens nothing else.
   */
  joinUrl: string | null;
  joinProvider: "meet" | "zoom" | "teams" | "webex" | null;
  /** Started and not yet ended. */
  inProgress: boolean;
  sourceAccountId: string | null;
}

/** `GET /api/calendar/next`: the next two timed events, for the tray, the menu bar and the Dock. */
export interface NextEventResponse {
  /** The server's clock, for a countdown that does not trust the device's. */
  now: string;
  timeZone: string;
  events: NextEventWire[];
}

/**
 * An answer to a calendar invitation (`POST /api/calendar/:id/rsvp`, behind
 * CALENDAR_RSVP_ENABLED). Google's own attendee response values.
 */
export type CalendarRsvpAnswer = "accepted" | "tentative" | "declined";

/** `POST /api/calendar/:id/rsvp` body. */
export interface CalendarRsvpRequest {
  response: CalendarRsvpAnswer;
}

/**
 * Why an event takes no answer from Klorn: the user organised it, it lists no
 * invitation for them, or it is not on the primary Google calendar (a local
 * row, another provider, or a linked account, which Klorn only reads).
 */
export type CalendarRsvpUnavailable = "organizer" | "not_invited" | "not_writable";

/**
 * `GET /api/calendar/:id/rsvp`, and the answer to a POST. `response` is the
 * user's current answer as the calendar holds it ("needsAction" = not answered);
 * null when `canRsvp` is false.
 */
export interface CalendarRsvpStatus {
  canRsvp: boolean;
  response: CalendarRsvpAnswer | "needsAction" | null;
  unavailable?: CalendarRsvpUnavailable;
  /** POST only: a decline removed the event from the user's list (CALENDAR_HIDE_DECLINED_ENABLED). */
  removed?: boolean;
}

/**
 * `GET /api/calendar/busy-days?from=2026-01-01&to=2027-01-01&timeZone=Asia/Seoul`:
 * the days with events and how many each has, `to` exclusive. Not behind a flag;
 * a server from before it answers 404.
 */
export interface CalendarBusyDaysResponse {
  /** Earliest first; a day without events is left out. */
  days: { date: string; count: number }[];
}
