/**
 * Answering invitations (CALENDAR_RSVP_ENABLED): GET and POST
 * /api/calendar/:id/rsvp — gating, ownership, which events take an answer, the
 * guest-list write (only the user's entry changes, nobody is emailed) and the
 * declined-row removal.
 */

import Fastify from "fastify";
import type { calendar_v3 } from "googleapis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { answeredAttendees, selfInvitationOf } from "../pim/calendar-providers/google.js";
import type { CalendarSession, SelfInvitation } from "../pim/calendar-providers/types.js";
import { parseRsvpAnswer, rsvpStatusOf } from "../routes/calendar-rsvp.js";

type Row = {
  id: string;
  userId: string;
  googleId: string | null;
  provider: string;
  sourceAccountId: string | null;
  calendarId: string | null;
};

const rows = new Map<string, Row>();
const invitation = vi.fn(
  async (): Promise<SelfInvitation | null> => ({
    organizer: false,
    invited: true,
    response: "needsAction",
  }),
);
const answer = vi.fn(async () => true);
const hasEvent = vi.fn(async () => true);
let session: CalendarSession | null = null;
const removeRows = vi.fn(async () => ({ removed: 1, resolved: 0 }));
const markReconnect = vi.fn(async () => {});

function fakeSession(): CalendarSession {
  return {
    provider: "GOOGLE",
    hasEvent,
    readInvitation: invitation,
    answerInvitation: answer,
  } as unknown as CalendarSession;
}

vi.mock("../pim/calendar-providers/dispatch.js", () => ({
  connectPrimaryCalendar: vi.fn(async () => session),
}));
vi.mock("../pim/calendar-cancellation.js", () => ({
  removeCancelledGoogleEventRows: (...a: unknown[]) => removeRows(...(a as [])),
}));
vi.mock("../mail/gmail.js", () => ({
  isGoogleAuthError: (err: unknown) => (err as { auth?: boolean })?.auth === true,
  markGoogleTokenForReconnect: (...a: unknown[]) => markReconnect(...(a as [])),
}));
vi.mock("../db.js", () => {
  const prisma = {
    calendarEvent: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => rows.get(where.id) ?? null),
    },
    user: { findUnique: vi.fn(async () => ({ id: "user-1", plan: "PRO", role: "USER" })) },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});

const auth = { authorization: `Bearer ${signToken({ userId: "user-1", email: "me@x.com" })}` };

async function buildApp() {
  const { calendarRsvpRoutes } = await import("../routes/calendar-rsvp.js");
  const app = Fastify();
  await app.register(calendarRsvpRoutes, { prefix: "/api/calendar" });
  return app;
}

function addRow(over: Partial<Row> = {}): Row {
  const row: Row = {
    id: "ev-1",
    userId: "user-1",
    googleId: "g-1",
    provider: "GOOGLE",
    sourceAccountId: null,
    calendarId: "primary",
    ...over,
  };
  rows.set(row.id, row);
  return row;
}

beforeEach(() => {
  vi.stubEnv("CALENDAR_RSVP_ENABLED", "true");
  // A linked account's row is visible only while linked sync is on.
  vi.stubEnv("LINKED_CALENDAR_SYNC_ENABLED", "true");
  rows.clear();
  vi.clearAllMocks();
  session = fakeSession();
});
afterEach(() => vi.unstubAllEnvs());

describe("gating", () => {
  it("answers the default 404 while the flag is off, even unauthenticated", async () => {
    vi.stubEnv("CALENDAR_RSVP_ENABLED", "");
    const app = await buildApp();
    for (const method of ["GET", "POST"] as const) {
      const url = "/api/calendar/ev-1/rsvp";
      const res = await app.inject({ method, url });
      expect(res.statusCode).toBe(404);
      expect(res.json().message).toBe(`Route ${method}:${url} not found`);
    }
    await app.close();
  });

  it("401s without a session when on", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/calendar/ev-1/rsvp" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });
});

describe("GET /:id/rsvp", () => {
  it("reads the user's current answer from the calendar", async () => {
    addRow();
    invitation.mockResolvedValueOnce({ organizer: false, invited: true, response: "tentative" });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/calendar/ev-1/rsvp", headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ canRsvp: true, response: "tentative" });
    expect(invitation).toHaveBeenCalledWith("primary", "g-1");
    await app.close();
  });

  it("404s for a missing row and for another user's, alike", async () => {
    addRow({ id: "theirs", userId: "user-2" });
    const app = await buildApp();
    for (const id of ["nope", "theirs"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/calendar/${id}/rsvp`,
        headers: auth,
      });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Event not found" });
    }
    expect(invitation).not.toHaveBeenCalled();
    await app.close();
  });

  it("takes no answer for a local row, a linked account's row, or without Google", async () => {
    addRow({ id: "local", googleId: null, provider: "LOCAL" });
    addRow({ id: "linked", sourceAccountId: "acct-1" });
    addRow({ id: "plain" });
    const app = await buildApp();
    for (const id of ["local", "linked"]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/calendar/${id}/rsvp`,
        headers: auth,
      });
      expect(res.json()).toEqual({ canRsvp: false, response: null, unavailable: "not_writable" });
    }
    session = null;
    const res = await app.inject({ method: "GET", url: "/api/calendar/plain/rsvp", headers: auth });
    expect(res.json()).toMatchObject({ canRsvp: false, unavailable: "not_writable" });
    expect(invitation).not.toHaveBeenCalled();
    await app.close();
  });

  it("404s when the event is gone from Google", async () => {
    addRow();
    invitation.mockResolvedValueOnce(null);
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/calendar/ev-1/rsvp", headers: auth });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("502s on a provider failure and flags a revoked token for reconnect", async () => {
    addRow();
    invitation.mockRejectedValueOnce(Object.assign(new Error("invalid_grant"), { auth: true }));
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/calendar/ev-1/rsvp", headers: auth });
    expect(res.statusCode).toBe(502);
    expect(markReconnect).toHaveBeenCalledWith("user-1");
    await app.close();
  });
});

describe("POST /:id/rsvp", () => {
  it("400s on an answer that is not accepted / tentative / declined", async () => {
    addRow();
    const app = await buildApp();
    for (const payload of [{}, { response: "needsAction" }, { response: "yes" }]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/calendar/ev-1/rsvp",
        headers: auth,
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(answer).not.toHaveBeenCalled();
    await app.close();
  });

  it("writes the answer to the calendar that holds the event", async () => {
    addRow({ calendarId: "team@group.calendar.google.com" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/ev-1/rsvp",
      headers: auth,
      payload: { response: "accepted" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ canRsvp: true, response: "accepted", removed: false });
    expect(answer).toHaveBeenCalledWith("team@group.calendar.google.com", "g-1", "accepted");
    expect(removeRows).not.toHaveBeenCalled();
    await app.close();
  });

  it("409s for the organizer and for a row Klorn cannot write", async () => {
    addRow();
    addRow({ id: "linked", sourceAccountId: "acct-1" });
    invitation.mockResolvedValueOnce({ organizer: true, invited: true, response: "accepted" });
    const app = await buildApp();
    const own = await app.inject({
      method: "POST",
      url: "/api/calendar/ev-1/rsvp",
      headers: auth,
      payload: { response: "declined" },
    });
    expect(own.statusCode).toBe(409);
    expect(own.json()).toMatchObject({ code: "RSVP_UNAVAILABLE", unavailable: "organizer" });
    const linked = await app.inject({
      method: "POST",
      url: "/api/calendar/linked/rsvp",
      headers: auth,
      payload: { response: "declined" },
    });
    expect(linked.json()).toMatchObject({ unavailable: "not_writable" });
    expect(answer).not.toHaveBeenCalled();
    await app.close();
  });

  it("a decline removes the row at once while CALENDAR_HIDE_DECLINED_ENABLED is on", async () => {
    addRow();
    vi.stubEnv("CALENDAR_HIDE_DECLINED_ENABLED", "true");
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/ev-1/rsvp",
      headers: auth,
      payload: { response: "declined" },
    });
    expect(res.json()).toEqual({ canRsvp: true, response: "declined", removed: true });
    expect(removeRows).toHaveBeenCalledWith(
      "user-1",
      null,
      { externalIds: ["g-1"], seriesIds: [] },
      expect.any(Date),
    );
    await app.close();
  });

  it("keeps the row on a decline while that flag is off, and survives a removal failure", async () => {
    addRow();
    const app = await buildApp();
    const off = await app.inject({
      method: "POST",
      url: "/api/calendar/ev-1/rsvp",
      headers: auth,
      payload: { response: "declined" },
    });
    expect(off.json()).toMatchObject({ removed: false });
    expect(removeRows).not.toHaveBeenCalled();

    vi.stubEnv("CALENDAR_HIDE_DECLINED_ENABLED", "true");
    removeRows.mockRejectedValueOnce(new Error("db down"));
    const failed = await app.inject({
      method: "POST",
      url: "/api/calendar/ev-1/rsvp",
      headers: auth,
      payload: { response: "declined" },
    });
    expect(failed.statusCode).toBe(200);
    expect(failed.json()).toMatchObject({ response: "declined", removed: false });
    await app.close();
  });

  it("502s when Google refuses the write", async () => {
    addRow();
    answer.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: 500 }));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/ev-1/rsvp",
      headers: auth,
      payload: { response: "tentative" },
    });
    expect(res.statusCode).toBe(502);
    await app.close();
  });
});

describe("helpers", () => {
  it("parseRsvpAnswer takes only the three answers", () => {
    expect(parseRsvpAnswer({ response: "accepted" })).toBe("accepted");
    expect(parseRsvpAnswer({ response: "needsAction" })).toBeNull();
    expect(parseRsvpAnswer(null)).toBeNull();
  });

  it("rsvpStatusOf: organizer first, then the guest list", () => {
    expect(rsvpStatusOf({ organizer: true, invited: true, response: "accepted" })).toMatchObject({
      canRsvp: false,
      unavailable: "organizer",
    });
    expect(rsvpStatusOf({ organizer: false, invited: false, response: null })).toMatchObject({
      canRsvp: false,
      unavailable: "not_invited",
    });
    expect(rsvpStatusOf({ organizer: false, invited: true, response: "needsAction" })).toEqual({
      canRsvp: true,
      response: "needsAction",
    });
  });

  it("selfInvitationOf reads the user's own entry", () => {
    const item: calendar_v3.Schema$Event = {
      organizer: { self: false },
      attendees: [
        { email: "boss@corp.com", organizer: true, responseStatus: "accepted" },
        { email: "me@corp.com", self: true },
      ],
    };
    expect(selfInvitationOf(item)).toEqual({
      organizer: false,
      invited: true,
      response: "needsAction",
    });
    expect(selfInvitationOf({ organizer: { self: true } })).toEqual({
      organizer: true,
      invited: false,
      response: null,
    });
  });

  it("answeredAttendees changes only the user's entry and keeps everyone else", () => {
    const others = [
      { email: "boss@corp.com", organizer: true, responseStatus: "accepted" },
      { email: "room@resource.calendar.google.com", resource: true, responseStatus: "accepted" },
    ];
    const item: calendar_v3.Schema$Event = {
      attendees: [...others, { email: "me@corp.com", self: true, responseStatus: "needsAction" }],
    };
    expect(answeredAttendees(item, "declined")).toEqual({
      attendees: [...others, { email: "me@corp.com", self: true, responseStatus: "declined" }],
    });
  });

  it("answeredAttendees sends only the user's entry when Google omitted the others", () => {
    const item: calendar_v3.Schema$Event = {
      attendeesOmitted: true,
      attendees: [{ email: "me@corp.com", self: true, responseStatus: "needsAction" }],
    };
    expect(answeredAttendees(item, "accepted")).toEqual({
      attendeesOmitted: true,
      attendees: [{ email: "me@corp.com", self: true, responseStatus: "accepted" }],
    });
    expect(answeredAttendees({ attendees: [{ email: "x@y.z" }] }, "accepted")).toBeNull();
  });
});
