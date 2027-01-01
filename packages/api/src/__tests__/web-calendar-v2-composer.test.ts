// Pins the Calendar v2 write-side models in packages/web: the event composer
// (CALENDAR_V2), the rail's calendars list, Up next, Find a time and the mail
// reader's Schedule panel (SCHEDULING_PANEL). Import-free web modules,
// exercised from here because the web package has no unit-test runner.
import type {
  CalendarListResponse,
  NextEventWire,
  SchedulingProposal,
  SchedulingSlot,
  SuggestedSlotWire,
} from "@klorn/contract";
import { describe, expect, it } from "vitest";
import {
  accountKey,
  calendarFlagsOf,
  colorMap,
  eventAccountLabel,
  eventCalendarKey,
  eventColor,
  isEventHidden,
  parseHidden,
  providerName,
  railAccounts,
  safeColor,
  serializeHidden,
  toggleHidden,
  writableCalendars,
} from "../../../web/src/components/calendar/calendars-model";
import {
  buildWriteBody,
  type ComposerDraft,
  draftConflicts,
  draftForEvent,
  draftForSpan,
  draftSpan,
  emptyDraft,
  GUESTS_MAX,
  nextHalfHour,
  parseGuests,
  saveLabelKey,
  startInZone,
  validateDraft,
  willSendInvites,
  writeErrorKey,
} from "../../../web/src/components/calendar/composer/composer-model";
import {
  buildSuggestRequest,
  copyTimesText,
  defaultFindForm,
  FIND_MAX_PEOPLE,
  parsePeople,
} from "../../../web/src/components/calendar/find-a-time/find-a-time-model";
import {
  draftForSlot,
  mineStatusKey,
  orderedSlots,
  senderStatusKey,
  titleFromSubject,
  unresolvedKey,
} from "../../../web/src/components/calendar/scheduling/schedule-model";
import {
  clockSkewMs,
  joinableSoon,
  upNextWhen,
} from "../../../web/src/components/calendar/up-next-model";

const SEOUL = "Asia/Seoul";
const LA = "America/Los_Angeles";

function draft(over: Partial<ComposerDraft> = {}): ComposerDraft {
  return {
    ...emptyDraft(new Date("2026-12-15T00:00:00Z"), SEOUL),
    title: "Investor sync",
    date: "2026-12-17",
    start: "15:00",
    durationMin: 30,
    ...over,
  };
}

describe("calendar flags from /me", () => {
  it("are on only when the API says exactly true", () => {
    expect(calendarFlagsOf({ calendarV2: true, schedulingPanel: true })).toEqual({
      calendarV2: true,
      schedulingPanel: true,
    });
    expect(calendarFlagsOf({ calendarV2: "true", schedulingPanel: 1 })).toEqual({
      calendarV2: false,
      schedulingPanel: false,
    });
    expect(calendarFlagsOf(null)).toEqual({ calendarV2: false, schedulingPanel: false });
    expect(calendarFlagsOf(undefined)).toEqual({ calendarV2: false, schedulingPanel: false });
  });
});

describe("event composer", () => {
  it("starts a new event at the next half hour in the zone, rolling past midnight", () => {
    // 23:40 in Seoul.
    expect(nextHalfHour(new Date("2026-12-15T14:40:00Z"), SEOUL)).toEqual({
      date: "2026-12-16",
      start: "00:00",
    });
    expect(nextHalfHour(new Date("2026-12-15T01:10:00Z"), SEOUL)).toEqual({
      date: "2026-12-15",
      start: "10:30",
    });
    const fresh = emptyDraft(new Date("2026-12-15T01:10:00Z"), SEOUL);
    expect(fresh).toMatchObject({
      sendInvites: false,
      guests: [],
      calendarRef: null,
      durationMin: 30,
    });
  });

  it("splits typed guests, drops duplicates and keeps what is not an address", () => {
    expect(parseGuests("Lee@Acme.com, <kim@acme.com>; lee@acme.com  bob")).toEqual({
      valid: ["lee@acme.com", "kim@acme.com"],
      invalid: ["bob"],
    });
  });

  it("validates title, time, zone and guests in order", () => {
    expect(validateDraft(draft())).toBeNull();
    expect(validateDraft(draft({ title: "  " }))).toBe("title");
    expect(validateDraft(draft({ title: "x".repeat(201) }))).toBe("titleLong");
    expect(validateDraft(draft({ date: "17/12/2026" }))).toBe("date");
    expect(validateDraft(draft({ timeZone: "Mars/Olympus" }))).toBe("timeZone");
    expect(validateDraft(draft({ start: "25:00" }))).toBe("time");
    expect(validateDraft(draft({ durationMin: 0 }))).toBe("duration");
    expect(validateDraft(draft({ allDay: true, start: "nope" }))).toBeNull();
    expect(validateDraft(draft({ guests: ["not-an-address"] }))).toBe("guests");
    const many = Array.from({ length: GUESTS_MAX + 1 }, (_, i) => `g${i}@acme.com`);
    expect(validateDraft(draft({ guests: many }))).toBe("tooManyGuests");
  });

  it("sends invitations only with guests and the toggle on, and says so on the button", () => {
    expect(willSendInvites(draft({ sendInvites: true }))).toBe(false);
    expect(willSendInvites(draft({ guests: ["lee@acme.com"] }))).toBe(false);
    const inviting = draft({ guests: ["lee@acme.com"], sendInvites: true });
    expect(willSendInvites(inviting)).toBe(true);
    expect(saveLabelKey(inviting)).toBe("calendar.v2.composer.saveAndInvite");
    expect(saveLabelKey(draft())).toBe("calendar.v2.composer.save");
    expect(saveLabelKey(draft({ eventId: "e1" }))).toBe("calendar.v2.composer.saveChanges");
  });

  it("reads the wall time in the event's zone and sends UTC instants with the zone", () => {
    const body = buildWriteBody(draft({ location: "  Room 3 " }));
    expect(body).toEqual({
      title: "Investor sync",
      startTime: "2026-12-17T06:00:00.000Z",
      endTime: "2026-12-17T06:30:00.000Z",
      allDay: false,
      location: "Room 3",
      timeZone: SEOUL,
      attendees: [],
      sendInvites: false,
    });
    const la = buildWriteBody(draft({ timeZone: LA }));
    expect(la?.startTime).toBe("2026-12-17T23:00:00.000Z");
  });

  it("an all-day event covers the day in its zone", () => {
    const span = draftSpan(draft({ allDay: true }));
    expect(span?.start.toISOString()).toBe("2026-12-16T15:00:00.000Z");
    expect(span?.end.toISOString()).toBe("2026-12-17T15:00:00.000Z");
  });

  it("refuses to build a body for an invalid draft", () => {
    expect(buildWriteBody(draft({ title: "" }))).toBeNull();
    expect(buildWriteBody(draft({ start: "x" }))).toBeNull();
  });

  it("a create names the picked calendar and the source mail, and is explicit about invites", () => {
    const body = buildWriteBody(
      draft({
        calendarRef: { account: "primary", calendarId: "team@group" },
        guests: ["lee@acme.com"],
        sendInvites: true,
        sourceEmailId: "email-1",
      }),
    );
    expect(body).toMatchObject({
      calendarRef: { account: "primary", calendarId: "team@group" },
      attendees: [{ email: "lee@acme.com" }],
      sendInvites: true,
      sourceEmailId: "email-1",
    });
  });

  it("an edit of the title alone carries neither guests nor the calendar (no strict provider path)", () => {
    const event = {
      id: "e1",
      title: "Sync",
      startTime: "2026-12-17T06:00:00.000Z",
      endTime: "2026-12-17T06:30:00.000Z",
      allDay: false,
      location: null,
      sourceAccountId: null,
      calendarId: "primary",
      attendees: [{ email: "lee@acme.com" }],
    };
    const original = draftForEvent(event, SEOUL);
    expect(original).toMatchObject({
      eventId: "e1",
      date: "2026-12-17",
      start: "15:00",
      durationMin: 30,
      guests: ["lee@acme.com"],
      calendarRef: { account: "primary", calendarId: "primary" },
    });
    const body = buildWriteBody({ ...original, title: "Sync (moved)" }, original);
    expect(body).not.toHaveProperty("attendees");
    expect(body).not.toHaveProperty("sendInvites");
    expect(body).not.toHaveProperty("calendarRef");
    expect(body?.title).toBe("Sync (moved)");
  });

  it("an edit that changes guests, the calendar, or turns invites on sends them", () => {
    const original = draft({
      eventId: "e1",
      guests: ["lee@acme.com"],
      calendarRef: { account: "primary", calendarId: "primary" },
    });
    expect(buildWriteBody({ ...original, guests: ["kim@acme.com"] }, original)).toMatchObject({
      attendees: [{ email: "kim@acme.com" }],
      sendInvites: false,
    });
    // Same guests in another order is no change.
    const reordered = { ...original, guests: ["lee@acme.com"] };
    expect(buildWriteBody(reordered, original)).not.toHaveProperty("attendees");
    expect(buildWriteBody({ ...original, sendInvites: true }, original)).toMatchObject({
      sendInvites: true,
    });
    expect(
      buildWriteBody(
        { ...original, calendarRef: { account: "primary", calendarId: "team@group" } },
        original,
      ),
    ).toMatchObject({ calendarRef: { account: "primary", calendarId: "team@group" } });
  });

  it("only the primary login's calendars are offered for an edit", () => {
    const linked = draftForEvent(
      {
        id: "e2",
        title: "Linked",
        startTime: "2026-12-17T06:00:00.000Z",
        endTime: "2026-12-17T07:00:00.000Z",
        allDay: false,
        location: "HQ",
        sourceAccountId: "linked-1",
      },
      SEOUL,
    );
    expect(linked.calendarRef).toBeNull();
    expect(linked.location).toBe("HQ");
    expect(linked.durationMin).toBe(60);
  });

  it("finds timed conflicts, never with itself or all-day events; back-to-back is fine", () => {
    const d = draft({ eventId: "self" });
    const events = [
      {
        id: "self",
        title: "me",
        startTime: "2026-12-17T06:00:00Z",
        endTime: "2026-12-17T06:30:00Z",
        allDay: false,
      },
      {
        id: "x",
        title: "overlap",
        startTime: "2026-12-17T06:15:00Z",
        endTime: "2026-12-17T07:00:00Z",
        allDay: false,
      },
      {
        id: "y",
        title: "after",
        startTime: "2026-12-17T06:30:00Z",
        endTime: "2026-12-17T07:00:00Z",
        allDay: false,
      },
      {
        id: "z",
        title: "holiday",
        startTime: "2026-12-16T15:00:00Z",
        endTime: "2026-12-17T15:00:00Z",
        allDay: true,
      },
    ];
    expect(draftConflicts(d, events).map((e) => e.id)).toEqual(["x"]);
    expect(draftConflicts(draft({ allDay: true }), events)).toEqual([]);
  });

  it("reads the start in a guest's zone", () => {
    expect(startInZone(draft(), LA)).toEqual({ date: "2026-12-16", time: "22:00" });
    expect(startInZone(draft(), SEOUL)).toBeNull();
    expect(startInZone(draft({ allDay: true }), LA)).toBeNull();
    expect(startInZone(draft(), "Bad/Zone")).toBeNull();
  });

  it("draftForSpan keeps at least five minutes", () => {
    const at = new Date("2026-12-17T06:00:00Z");
    expect(draftForSpan(at, at, SEOUL).durationMin).toBe(5);
  });

  it("explains a refused write", () => {
    const api = (s: number, body = "{}") => new Error(`API ${s}: ${body}`);
    expect(writeErrorKey(new Error('API 403: {"code":"ENTITLEMENT_REQUIRED"}'))).toBe(
      "proFeature.guests",
    );
    expect(writeErrorKey(api(409, '{"code":"INVITE_PAYLOAD_MISMATCH"}'))).toBe(
      "calendar.v2.error.inviteMismatch",
    );
    expect(writeErrorKey(api(409, '{"code":"CALENDAR_NOT_CONNECTED"}'))).toBe(
      "calendar.v2.error.notConnected",
    );
    expect(writeErrorKey(api(409))).toBe("calendar.v2.error.conflict");
    expect(writeErrorKey(api(403))).toBe("calendar.v2.error.forbidden");
    expect(writeErrorKey(api(404))).toBe("calendar.v2.error.notFound");
    expect(writeErrorKey(api(400))).toBe("calendar.v2.error.invalid");
    expect(writeErrorKey(api(402))).toBe("calendar.v2.error.plan");
    expect(writeErrorKey(api(500))).toBe("calendar.v2.error.generic");
    expect(writeErrorKey("boom")).toBe("calendar.v2.error.generic");
  });
});

describe("calendars list", () => {
  const list: CalendarListResponse = {
    defaultRef: { account: "primary", calendarId: "primary" },
    accounts: [
      {
        account: "primary",
        provider: "GOOGLE",
        email: "me@acme.com",
        readOnlyReason: null,
        calendars: [
          {
            ref: { account: "primary", calendarId: "team@group" },
            name: "Team",
            color: "#33aa55",
            foregroundColor: null,
            primary: false,
            timeZone: null,
            writable: true,
          },
          {
            ref: { account: "primary", calendarId: "holidays" },
            name: "Holidays",
            color: "red; background:url(x)",
            foregroundColor: null,
            primary: false,
            timeZone: null,
            writable: false,
          },
          {
            ref: { account: "primary", calendarId: "primary" },
            name: "me@acme.com",
            color: "#4285F4",
            foregroundColor: null,
            primary: true,
            timeZone: SEOUL,
            writable: true,
          },
        ],
      },
      {
        account: "linked-1",
        provider: "OUTLOOK",
        email: null,
        readOnlyReason: "read_only",
        calendars: [],
      },
    ],
  };
  const accounts = railAccounts(list);

  it("groups by account, own calendar first, and stands one row in for an unlisted account", () => {
    expect(accounts.map((a) => a.label)).toEqual(["me@acme.com", "Outlook"]);
    expect(accounts[0].calendars.map((c) => c.key)).toEqual([
      "primary:primary",
      "primary:holidays",
      "primary:team@group",
    ]);
    expect(accounts[1].calendars).toEqual([
      {
        key: "linked-1:*",
        ref: null,
        name: "Outlook",
        color: null,
        writable: false,
        primary: true,
      },
    ]);
    expect(railAccounts(null)).toEqual([]);
  });

  it("drops provider colours that are not plain hex", () => {
    expect(safeColor("#abc")).toBe("#abc");
    expect(safeColor("#AABBCC")).toBe("#AABBCC");
    expect(safeColor("red")).toBeNull();
    expect(safeColor(undefined)).toBeNull();
    expect(accounts[0].calendars.find((c) => c.name === "Holidays")?.color).toBeNull();
  });

  it("offers only writable calendars to the composer", () => {
    expect(writableCalendars(accounts).map((c) => [c.key, c.accountLabel])).toEqual([
      ["primary:primary", "me@acme.com"],
      ["primary:team@group", "me@acme.com"],
    ]);
  });

  it("colours, labels and hides events by their calendar", () => {
    const colors = colorMap(accounts);
    const own = { sourceAccountId: null, calendarId: null };
    const team = { sourceAccountId: null, calendarId: "team@group" };
    const linked = { sourceAccountId: "linked-1", calendarId: "x" };
    expect(eventCalendarKey(own)).toBe("primary:primary");
    expect(eventColor(own, colors)).toBe("#4285F4");
    expect(eventColor(team, colors)).toBe("#33aa55");
    expect(eventColor({ ...team, color: "#000000" }, colors)).toBe("#000000");
    expect(eventColor(linked, colors)).toBeNull();
    expect(eventAccountLabel(linked, accounts)).toBe("Outlook");
    expect(eventAccountLabel({ sourceAccountId: "gone" }, accounts)).toBeNull();

    const hidden = toggleHidden(new Set(), "primary:team@group");
    expect(isEventHidden(team, hidden)).toBe(true);
    expect(isEventHidden(own, hidden)).toBe(false);
    expect(isEventHidden(linked, new Set([accountKey("linked-1")]))).toBe(true);
    expect(toggleHidden(hidden, "primary:team@group").size).toBe(0);
  });

  it("persists hidden calendars and survives a corrupted value", () => {
    const set = new Set(["b:1", "a:1"]);
    expect(serializeHidden(set)).toBe('["a:1","b:1"]');
    expect(parseHidden(serializeHidden(set))).toEqual(new Set(["a:1", "b:1"]));
    expect(parseHidden("{not json")).toEqual(new Set());
    expect(parseHidden('{"a":1}')).toEqual(new Set());
    expect(parseHidden('["a", 3, null]')).toEqual(new Set(["a"]));
    expect(parseHidden(null)).toEqual(new Set());
  });

  it("names providers", () => {
    expect(providerName("icloud")).toBe("iCloud");
    expect(providerName("CALDAV")).toBe("CALDAV");
  });
});

function next(over: Partial<NextEventWire> = {}): NextEventWire {
  return {
    id: "n1",
    title: "Standup",
    startTime: "2026-12-15T10:00:00.000Z",
    endTime: "2026-12-15T10:15:00.000Z",
    location: null,
    joinUrl: "https://meet.google.com/abc-defg-hij",
    joinProvider: "meet",
    inProgress: false,
    sourceAccountId: null,
    ...over,
  };
}

describe("Up next", () => {
  const now = new Date("2026-12-15T09:30:00.000Z");

  it("counts minutes under an hour, then shows the time", () => {
    expect(upNextWhen(next(), now, SEOUL)).toEqual({ kind: "minutes", minutes: 30 });
    expect(upNextWhen(next({ startTime: "2026-12-15T09:30:20.000Z" }), now, SEOUL)).toEqual({
      kind: "minutes",
      minutes: 1,
    });
    expect(upNextWhen(next({ startTime: "2026-12-15T11:00:00.000Z" }), now, SEOUL)).toEqual({
      kind: "at",
    });
    expect(upNextWhen(next({ inProgress: true }), now, SEOUL)).toEqual({ kind: "now" });
    expect(upNextWhen(next({ startTime: "2026-12-15T09:00:00.000Z" }), now, SEOUL)).toEqual({
      kind: "now",
    });
    // Another day (in the calendar's zone, not UTC) says which day.
    expect(upNextWhen(next({ startTime: "2026-12-15T14:59:00.000Z" }), now, SEOUL).kind).toBe("at");
    expect(upNextWhen(next({ startTime: "2026-12-15T15:00:00.000Z" }), now, SEOUL).kind).toBe(
      "day",
    );
    expect(upNextWhen(next({ startTime: "2026-12-28T06:00:00.000Z" }), now, SEOUL).kind).toBe(
      "day",
    );
  });

  it("J joins only a vouched link within five minutes or while it runs", () => {
    expect(joinableSoon(next(), now)).toBe(false);
    expect(joinableSoon(next({ startTime: "2026-12-15T09:35:00.000Z" }), now)).toBe(true);
    expect(joinableSoon(next({ inProgress: true }), now)).toBe(true);
    expect(joinableSoon(next({ inProgress: true, joinUrl: null }), now)).toBe(false);
  });

  it("keeps the server's clock", () => {
    expect(clockSkewMs("2026-12-15T09:30:05.000Z", now.getTime())).toBe(5000);
    expect(clockSkewMs("garbage", now.getTime())).toBe(0);
  });
});

describe("Find a time", () => {
  const form = { ...defaultFindForm("2026-12-15"), peopleText: "lee@acme.com, Kim@acme.com" };

  it("builds the request for the display zone plus the people's zones", () => {
    const out = buildSuggestRequest({ ...form, extraZones: [LA, SEOUL, LA] }, SEOUL);
    expect(out).toEqual({
      request: {
        emails: ["lee@acme.com", "kim@acme.com"],
        durationMin: 30,
        range: { start: "2026-12-14T15:00:00.000Z", end: "2026-12-21T15:00:00.000Z" },
        workingHours: { start: "09:00", end: "18:00" },
        tzs: [SEOUL, LA],
      },
    });
  });

  it("says what is wrong with the form", () => {
    expect(buildSuggestRequest({ ...form, peopleText: "lee" }, SEOUL)).toEqual({ error: "people" });
    const many = Array.from({ length: FIND_MAX_PEOPLE + 1 }, (_, i) => `p${i}@a.com`).join(",");
    expect(buildSuggestRequest({ ...form, peopleText: many }, SEOUL)).toEqual({
      error: "tooManyPeople",
    });
    expect(buildSuggestRequest({ ...form, days: 15 }, SEOUL)).toEqual({ error: "range" });
    expect(buildSuggestRequest({ ...form, days: 0 }, SEOUL)).toEqual({ error: "range" });
    expect(buildSuggestRequest({ ...form, workStart: "18:00", workEnd: "09:00" }, SEOUL)).toEqual({
      error: "hours",
    });
    expect(buildSuggestRequest({ ...form, workStart: "9:00" }, SEOUL)).toEqual({ error: "hours" });
    expect(buildSuggestRequest({ ...form, extraZones: ["Nowhere/Zone"] }, SEOUL)).toEqual({
      error: "zone",
    });
    const zones = ["America/New_York", "Europe/London", "Europe/Paris", "Asia/Tokyo", LA];
    expect(buildSuggestRequest({ ...form, extraZones: zones }, SEOUL)).toEqual({
      error: "tooManyZones",
    });
  });

  it("an empty people field searches only the user's own calendar", () => {
    const out = buildSuggestRequest({ ...form, peopleText: "" }, SEOUL);
    expect("request" in out && out.request.emails).toEqual([]);
    expect(parsePeople(" ; ,")).toEqual({ emails: [], invalid: [] });
  });

  it("copies times in the people's zone, one line a slot", () => {
    const slots: SuggestedSlotWire[] = [
      {
        start: "2026-12-17T06:00:00.000Z",
        end: "2026-12-17T06:30:00.000Z",
        local: [
          { timeZone: SEOUL, date: "2026-12-17", start: "15:00", end: "15:30" },
          { timeZone: LA, date: "2026-12-16", start: "22:00", end: "22:30" },
        ],
      },
      { start: "x", end: "y", local: [] },
    ];
    expect(copyTimesText(slots, "en-US", (tz) => `(${tz})`)).toBe(
      "- Wed, Dec 16 · 22:00–22:30 (America/Los_Angeles)",
    );
  });
});

function slot(over: Partial<SchedulingSlot> = {}): SchedulingSlot {
  return {
    start: "2026-12-17T06:00:00.000Z",
    end: "2026-12-17T06:30:00.000Z",
    date: "2026-12-17",
    time: "15:00",
    quote: "Does Thursday at 3pm work?",
    mine: { status: "free", conflicts: [] },
    sender: { status: "unknown" },
    ...over,
  };
}

describe("Schedule panel", () => {
  const proposal: SchedulingProposal = {
    emailId: "email-1",
    inboxAccount: "linked-inbox-2",
    timeZone: SEOUL,
    durationMin: 30,
    senderEmail: "Lee@Acme.com",
    slots: [slot()],
    unresolved: [],
    defaultRef: { account: "linked-cal-2", calendarId: "primary" },
    calendarFallback: false,
  };

  it("Use this time prefills the composer from the mail without sending anything", () => {
    const d = draftForSlot(proposal, slot(), "Thursday sync");
    expect(d).toMatchObject({
      eventId: null,
      title: "Thursday sync",
      date: "2026-12-17",
      start: "15:00",
      durationMin: 30,
      timeZone: SEOUL,
      sourceEmailId: "email-1",
      calendarRef: { account: "linked-cal-2", calendarId: "primary" },
      guests: ["lee@acme.com"],
      sendInvites: false,
      quote: "Does Thursday at 3pm work?",
    });
    expect(willSendInvites(d)).toBe(false);
  });

  it("leaves the calendar to the server when the inbox has no writable calendar", () => {
    const d = draftForSlot({ ...proposal, calendarFallback: true, senderEmail: null }, slot(), "x");
    expect(d.calendarRef).toBeNull();
    expect(d.guests).toEqual([]);
    expect(buildWriteBody(d)).not.toHaveProperty("calendarRef");
    expect(buildWriteBody(d)).toMatchObject({ sourceEmailId: "email-1" });
  });

  it("lists free slots first, then by time", () => {
    const busyEarly = slot({
      start: "2026-12-16T01:00:00.000Z",
      mine: { status: "conflict", conflicts: [] },
    });
    const freeLate = slot({ start: "2026-12-18T01:00:00.000Z" });
    const freeEarly = slot({ start: "2026-12-17T01:00:00.000Z" });
    expect(orderedSlots([busyEarly, freeLate, freeEarly])).toEqual([
      freeEarly,
      freeLate,
      busyEarly,
    ]);
  });

  it("names each status and question", () => {
    expect(mineStatusKey(slot())).toBe("calendar.v2.schedule.freeForYou");
    expect(mineStatusKey(slot({ mine: { status: "conflict", conflicts: [] } }))).toBe(
      "calendar.v2.schedule.conflicts",
    );
    expect(senderStatusKey(slot({ sender: { status: "free" } }))).toBe(
      "calendar.v2.schedule.senderFree",
    );
    expect(senderStatusKey(slot({ sender: { status: "busy" } }))).toBe(
      "calendar.v2.schedule.senderBusy",
    );
    expect(senderStatusKey(slot())).toBe("calendar.v2.schedule.senderUnknown");
    expect(unresolvedKey("meridiem")).toBe("calendar.v2.schedule.ask.meridiem");
  });

  it("titles the draft from the subject without reply prefixes", () => {
    expect(titleFromSubject("Re: Fwd: Q1 review")).toBe("Q1 review");
    expect(titleFromSubject("회신: 미팅 일정")).toBe("미팅 일정");
    expect(titleFromSubject(null)).toBe("");
  });
});
