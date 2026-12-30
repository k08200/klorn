/**
 * Calendar redesign Phase 0 (CALENDAR_V2): the calendar list, Up next, and the
 * calendarRef / timeZone / attendees / sendInvites fields of POST and PATCH
 * /api/calendar — gating, ownership (another user's or another account's
 * calendar is refused) and the `send_invites` ActionReceipt.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { sendInvitesPayloadHash } from "../judge/attention-floor.js";

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getAuthedClient: vi.fn(async () => null),
  isGoogleAuthError: vi.fn(() => false),
  isGoogleNotFoundError: (err: { status?: number }) => err.status === 404 || err.status === 410,
  markGoogleTokenForReconnect: vi.fn(async () => {}),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
}));
const legacyCreate = vi.fn(async () => ({ eventId: "legacy-g1" }));
const legacyUpdate = vi.fn(async () => ({ success: true }));
const legacyDelete = vi.fn(async () => ({ success: true }));
vi.mock("../pim/calendar.js", () => ({
  createEvent: (...a: unknown[]) => legacyCreate(...(a as [])),
  updateEvent: (...a: unknown[]) => legacyUpdate(...(a as [])),
  deleteEvent: (...a: unknown[]) => legacyDelete(...(a as [])),
  // The CALENDAR_V2 writers: the same thin delegation to the chosen session.
  createEventInCalendar: (s: { createEvent: (i: unknown) => unknown }, input: unknown) =>
    s.createEvent(input),
  updateEventInCalendar: async (
    s: {
      updateEvent: (id: string, p: unknown) => Promise<unknown>;
      moveEvent?: (id: string, from: string, to: string) => Promise<void>;
    },
    id: string,
    patch: unknown,
    move?: { from: string; to: string },
  ) => {
    if (move && move.from !== move.to) {
      if (!s.moveEvent) throw new Error("move not supported");
      await s.moveEvent(id, move.from, move.to);
    }
    await s.updateEvent(id, patch);
  },
  deleteEventInCalendar: async (
    s: { deleteEvent: (id: string, c?: string) => Promise<void> },
    id: string,
    calendarId: string,
  ) => {
    await s.deleteEvent(id, calendarId);
  },
}));
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForCalendarEvent: vi.fn(async () => {}),
  deleteAttentionForCalendarEvents: vi.fn(async () => {}),
}));

// ── The primary Google session ──────────────────────────────────────────
const session = {
  provider: "GOOGLE",
  createEvent: vi.fn(async (_input: Record<string, unknown>) => ({
    eventId: "g-new",
    htmlLink: null,
    canonicalStart: "2026-12-20T10:00:00+09:00",
    canonicalEnd: "2026-12-20T11:00:00+09:00",
  })),
  updateEvent: vi.fn(async (_id: string, _patch: Record<string, unknown>) => ({
    canonicalStart: null,
    canonicalEnd: null,
  })),
  deleteEvent: vi.fn(async (_id: string, _cal?: string) => {}),
  listCalendars: vi.fn(async () => [
    {
      id: "me@gmail.com",
      name: "Me",
      color: "#7986cb",
      foregroundColor: "#000000",
      primary: true,
      timeZone: "Asia/Seoul",
      writable: true,
    },
    {
      id: "work@corp.com",
      name: "Work",
      color: "#33b679",
      foregroundColor: null,
      primary: false,
      timeZone: "Asia/Seoul",
      writable: true,
    },
    {
      id: "boss@corp.com",
      name: "Boss (view only)",
      color: null,
      foregroundColor: null,
      primary: false,
      timeZone: null,
      writable: false,
    },
  ]),
  hasEvent: vi.fn(async (cal: string, _id: string) => cal === "primary"),
  moveEvent: vi.fn(async () => {}),
};
let primaryConnected = true;
const linkedAccounts: Array<Record<string, unknown>> = [];
vi.mock("../pim/calendar-providers/dispatch.js", () => ({
  connectPrimaryCalendar: vi.fn(async () => (primaryConnected ? session : null)),
  listLinkedCalendarAccounts: vi.fn(async (userId: string) =>
    linkedAccounts.filter((a) => a.userId === userId),
  ),
  calendarActionsForProvider: vi.fn(() => ({
    connect: async () => ({
      listCalendars: async () => [
        {
          id: "x",
          name: "Linked",
          color: "#ff0000",
          foregroundColor: null,
          primary: true,
          timeZone: null,
          writable: true,
        },
      ],
    }),
  })),
}));

// ── Database ─────────────────────────────────────────────────────────────
type Row = Record<string, unknown> & { id: string; userId: string };
const events = new Map<string, Row>();
const receipts: Row[] = [];
let receiptWriteFails = false;
let nextId = 1;
const emails: Row[] = [];
const inboxes: Row[] = [];
// Assistant messages carrying a chat card (metadata.eventDraft).
const messages: Row[] = [];

vi.mock("../db.js", () => {
  const prisma = {
    calendarEvent: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => events.get(where.id) ?? null,
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { userId: string; chatDraftId?: string } }) =>
          [...events.values()].find(
            (e) => e.userId === where.userId && e.chatDraftId === where.chatDraftId,
          ) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        // The (userId, chatDraftId) partial unique index.
        if (
          data.chatDraftId &&
          [...events.values()].some(
            (e) => e.userId === data.userId && e.chatDraftId === data.chatDraftId,
          )
        ) {
          throw Object.assign(new Error("unique"), { code: "P2002" });
        }
        const row = { id: `ev-${nextId++}`, ...data } as Row;
        events.set(row.id, row);
        return row;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = { ...(events.get(where.id) as Row), ...data };
          events.set(where.id, row);
          return row;
        },
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => events.delete(where.id)),
    },
    sendReceipt: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (receiptWriteFails) throw new Error("db down");
        const row = { id: `rc-${receipts.length + 1}`, ...data } as Row;
        receipts.push(row);
        return { id: row.id };
      }),
      updateMany: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = receipts.find((r) => r.id === where.id);
          if (row) Object.assign(row, data);
          return { count: row ? 1 : 0 };
        },
      ),
    },
    linkedCalendarAccount: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; userId: string } }) =>
          linkedAccounts.find((a) => a.id === where.id && a.userId === where.userId) ?? null,
      ),
    },
    linkedInboxAccount: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; userId: string } }) =>
          inboxes.find((a) => a.id === where.id && a.userId === where.userId) ?? null,
      ),
    },
    emailMessage: {
      findFirst: vi.fn(
        async ({ where }: { where: { userId: string; OR: Array<Record<string, string>> } }) =>
          emails.find(
            (e) =>
              e.userId === where.userId &&
              where.OR.some(
                (c) => (c.id && c.id === e.id) || (c.gmailId && c.gmailId === e.gmailId),
              ),
          ) ?? null,
      ),
    },
    message: {
      findFirst: vi.fn(
        async ({ where }: { where: { metadata: { equals: string } } }) =>
          messages.find(
            (m) =>
              (m.metadata as { eventDraft?: { draftId?: string } }).eventDraft?.draftId ===
              where.metadata.equals,
          ) ?? null,
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = messages.find((m) => m.id === where.id) as Row;
          Object.assign(row, data);
          return row;
        },
      ),
    },
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: "Asia/Seoul" })) },
    user: { findUnique: vi.fn(async () => ({ id: "user-1", plan: "PRO", role: "USER" })) },
    // The session check (auth.ts isDeviceSessionValid) reads the device row.
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      findMany: vi.fn(async () => []),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});

const TOKEN = signToken({ userId: "user-1", email: "me@gmail.com" });
const auth = { authorization: `Bearer ${TOKEN}` };

async function buildApp() {
  const { calendarRoutes } = await import("../routes/calendar.js");
  const app = Fastify();
  await app.register(calendarRoutes, { prefix: "/api/calendar" });
  return app;
}

const baseEvent = {
  title: "Design review",
  startTime: "2026-12-20T10:00:00",
  endTime: "2026-12-20T11:00:00",
};

beforeEach(() => {
  vi.stubEnv("CALENDAR_V2", "true");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
  events.clear();
  receipts.length = 0;
  emails.length = 0;
  inboxes.length = 0;
  messages.length = 0;
  linkedAccounts.length = 0;
  receiptWriteFails = false;
  primaryConnected = true;
  nextId = 1;
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

describe("CALENDAR_V2 gating", () => {
  it("GET /calendars and /next answer the default 404 while the flag is off, even unauthenticated", async () => {
    vi.stubEnv("CALENDAR_V2", "");
    const app = await buildApp();
    for (const url of ["/api/calendar/calendars", "/api/calendar/next"]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({
        message: `Route GET:${url} not found`,
        error: "Not Found",
        statusCode: 404,
      });
    }
    await app.close();
  });

  it("cohort mode lets in only the listed users", async () => {
    vi.stubEnv("CALENDAR_V2", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "someone-else");
    const app = await buildApp();
    const out = await app.inject({ method: "GET", url: "/api/calendar/next", headers: auth });
    expect(out.statusCode).toBe(404);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "user-1");
    const inside = await app.inject({ method: "GET", url: "/api/calendar/next", headers: auth });
    expect(inside.statusCode).toBe(200);
    await app.close();
  });

  it("with the flag off, POST ignores the new fields and takes the older path", async () => {
    vi.stubEnv("CALENDAR_V2", "");
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: {
        ...baseEvent,
        calendarRef: { account: "someone", calendarId: "x" },
        attendees: ["a@b.com"],
        sendInvites: true,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(legacyCreate).toHaveBeenCalledTimes(1);
    expect(session.createEvent).not.toHaveBeenCalled();
    expect(receipts).toHaveLength(0);
    expect(res.json().calendarRef).toBeUndefined();
    await app.close();
  });

  it("with the flag on, a request without new fields still takes the older path", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: baseEvent,
    });
    expect(res.statusCode).toBe(200);
    expect(legacyCreate).toHaveBeenCalledTimes(1);
    expect(session.createEvent).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("GET /api/calendar/calendars", () => {
  it("lists the primary account's writable calendars with colours, linked accounts as read-only", async () => {
    linkedAccounts.push({
      id: "lc-1",
      userId: "user-1",
      provider: "OUTLOOK",
      email: "me@corp.com",
      needsReconnect: false,
    });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/calendar/calendars", headers: auth });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.defaultRef).toEqual({ account: "primary", calendarId: "primary" });
    const [primary, linked] = body.accounts;
    expect(primary.account).toBe("primary");
    expect(primary.email).toBe("me@gmail.com");
    expect(primary.calendars.map((c: { ref: unknown }) => c.ref)).toEqual([
      { account: "primary", calendarId: "primary" },
      { account: "primary", calendarId: "work@corp.com" },
    ]);
    expect(primary.calendars[1].color).toBe("#33b679");
    expect(linked).toMatchObject({ account: "lc-1", readOnlyReason: "read_only", calendars: [] });
    await app.close();
  });

  it("?include=readonly lists a linked account's calendars, never writable", async () => {
    linkedAccounts.push({
      id: "lc-1",
      userId: "user-1",
      provider: "GOOGLE",
      email: "me@corp.com",
      needsReconnect: false,
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/calendar/calendars?include=readonly",
      headers: auth,
    });
    const linked = res.json().accounts[1];
    expect(linked.calendars).toHaveLength(1);
    expect(linked.calendars[0]).toMatchObject({ writable: false, color: "#ff0000" });
    await app.close();
  });

  it("says not_connected when Google is not connected", async () => {
    primaryConnected = false;
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/calendar/calendars", headers: auth });
    expect(res.json().accounts[0]).toMatchObject({
      readOnlyReason: "not_connected",
      calendars: [],
    });
    await app.close();
  });

  it("does not list another user's linked accounts", async () => {
    linkedAccounts.push({ id: "lc-9", userId: "user-2", provider: "GOOGLE", email: "x@y.com" });
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/calendar/calendars", headers: auth });
    expect(res.json().accounts).toHaveLength(1);
    await app.close();
  });
});

describe("POST /api/calendar — calendarRef ownership", () => {
  it("writes to a writable secondary calendar of the primary account", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, calendarRef: { account: "primary", calendarId: "work@corp.com" } },
    });
    expect(res.statusCode).toBe(200);
    expect(session.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ calendarId: "work@corp.com", sendUpdates: "none" }),
    );
    expect(res.json()).toMatchObject({
      calendarRef: { account: "primary", calendarId: "work@corp.com" },
      calendarFallback: false,
      invitesSent: false,
      inviteReceipt: null,
      googleId: "g-new",
    });
    // Stored at the instant Google resolved, not the naive string read in server time.
    expect(new Date(res.json().startTime).toISOString()).toBe("2026-12-20T01:00:00.000Z");
    await app.close();
  });

  it("refuses another user's calendar account", async () => {
    linkedAccounts.push({ id: "lc-other", userId: "user-2", provider: "GOOGLE", email: "x@y.com" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, calendarRef: { account: "lc-other", calendarId: "primary" } },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("CALENDAR_NOT_YOURS");
    expect(session.createEvent).not.toHaveBeenCalled();
    expect(events.size).toBe(0);
    await app.close();
  });

  it("refuses the user's own linked (read-only) account", async () => {
    linkedAccounts.push({ id: "lc-1", userId: "user-1", provider: "GOOGLE", email: "me@corp.com" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, calendarRef: { account: "lc-1", calendarId: "primary" } },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("CALENDAR_READ_ONLY");
    expect(events.size).toBe(0);
    await app.close();
  });

  it("refuses a calendar the account can only read, and one it does not have", async () => {
    const app = await buildApp();
    for (const calendarId of ["boss@corp.com", "stranger@elsewhere.com"]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/calendar",
        headers: auth,
        payload: { ...baseEvent, calendarRef: { account: "primary", calendarId } },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().code).toBe("CALENDAR_NOT_WRITABLE");
    }
    expect(session.createEvent).not.toHaveBeenCalled();
    expect(events.size).toBe(0);
    await app.close();
  });

  it("400s a malformed calendarRef, timeZone or attendee", async () => {
    const app = await buildApp();
    for (const extra of [
      { calendarRef: "primary" },
      { timeZone: "+09:00" },
      { attendees: ["not-an-address"], sendInvites: false },
      { sendInvites: "yes" },
      { sendInvites: true },
    ]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/calendar",
        headers: auth,
        payload: { ...baseEvent, ...extra },
      });
      expect(res.statusCode).toBe(400);
    }
    expect(events.size).toBe(0);
    await app.close();
  });
});

describe("POST /api/calendar — default calendar from the source mail", () => {
  it("uses the linked inbox's calendar when the login can write to it", async () => {
    inboxes.push({ id: "ib-1", userId: "user-1", email: "Work@Corp.com" });
    emails.push({ id: "em-1", gmailId: "gm-1", userId: "user-1", linkedInboxAccountId: "ib-1" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, sourceEmailId: "em-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      calendarRef: { account: "primary", calendarId: "work@corp.com" },
      calendarFallback: false,
    });
    await app.close();
  });

  it("falls back to primary, and says so, when the inbox has no writable calendar", async () => {
    inboxes.push({ id: "ib-2", userId: "user-1", email: "side@else.com" });
    emails.push({ id: "em-2", gmailId: "gm-2", userId: "user-1", linkedInboxAccountId: "ib-2" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, sourceEmailId: "gm-2" },
    });
    expect(res.json()).toMatchObject({
      calendarRef: { account: "primary", calendarId: "primary" },
      calendarFallback: true,
    });
    await app.close();
  });

  it("404s another user's mail", async () => {
    emails.push({ id: "em-x", gmailId: "gm-x", userId: "user-2", linkedInboxAccountId: null });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, sourceEmailId: "em-x" },
    });
    expect(res.statusCode).toBe(404);
    expect(events.size).toBe(0);
    await app.close();
  });
});

describe("POST /api/calendar — invitations and the send_invites receipt", () => {
  const invite = {
    ...baseEvent,
    timeZone: "Asia/Seoul",
    attendees: ["Ana@Example.com", { email: "bo@example.com" }],
    sendInvites: true,
  };

  it("writes the receipt before Google, verifies it, and settles it SENT", async () => {
    const order: string[] = [];
    session.createEvent.mockImplementationOnce(async () => {
      order.push(`google:${receipts.length}`);
      return { eventId: "g-inv", htmlLink: null, canonicalStart: null, canonicalEnd: null };
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: invite,
    });
    expect(res.statusCode).toBe(200);
    // The receipt existed when Google was called.
    expect(order).toEqual(["google:1"]);
    expect(session.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        attendees: ["ana@example.com", "bo@example.com"],
        sendUpdates: "all",
        timeZone: "Asia/Seoul",
      }),
    );
    const expectedHash = sendInvitesPayloadHash({
      calendar: "primary/primary",
      title: "Design review",
      startTime: baseEvent.startTime,
      endTime: baseEvent.endTime,
      timeZone: "Asia/Seoul",
      allDay: false,
      attendees: ["bo@example.com", "ana@example.com"],
    });
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({
      route: "calendar-invite",
      action: "send_invites",
      payloadHash: expectedHash,
      inbox: "primary",
      status: "SENT",
      providerMessageId: "g-inv",
    });
    expect(res.json()).toMatchObject({
      invitesSent: true,
      inviteReceipt: { id: "rc-1", action: "send_invites", payloadHash: expectedHash },
    });
    await app.close();
  });

  it("an attendee list without sendInvites keeps the older meaning (invited) and gets a receipt", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, timeZone: "Asia/Seoul", attendees: ["a@b.com"] },
    });
    expect(res.statusCode).toBe(200);
    expect(session.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ sendUpdates: "all" }),
    );
    expect(receipts).toHaveLength(1);
    await app.close();
  });

  it("sendInvites false adds the guests silently: no email, no receipt", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...invite, sendInvites: false },
    });
    expect(res.statusCode).toBe(200);
    expect(session.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ sendUpdates: "none" }),
    );
    expect(receipts).toHaveLength(0);
    expect(res.json().invitesSent).toBe(false);
    await app.close();
  });

  it("refuses (409) a payload that differs from the approved hash: nothing written or sent", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...invite, approvedPayloadHash: "0".repeat(64) },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("INVITE_PAYLOAD_MISMATCH");
    expect(session.createEvent).not.toHaveBeenCalled();
    expect(events.size).toBe(0);
    await app.close();
  });

  it("accepts the matching approved hash", async () => {
    const approvedPayloadHash = sendInvitesPayloadHash({
      calendar: "primary/primary",
      title: "Design review",
      startTime: baseEvent.startTime,
      endTime: baseEvent.endTime,
      timeZone: "Asia/Seoul",
      allDay: false,
      attendees: ["ana@example.com", "bo@example.com"],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...invite, approvedPayloadHash },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().inviteReceipt.payloadHash).toBe(approvedPayloadHash);
    await app.close();
  });

  it("refuses (503) when the receipt cannot be written: nothing written or sent", async () => {
    receiptWriteFails = true;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: invite,
    });
    expect(res.statusCode).toBe(503);
    expect(session.createEvent).not.toHaveBeenCalled();
    expect(events.size).toBe(0);
    await app.close();
  });

  it("settles UNKNOWN and answers 502 when Google fails after the receipt", async () => {
    session.createEvent.mockRejectedValueOnce(Object.assign(new Error("boom"), { status: 500 }));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: invite,
    });
    expect(res.statusCode).toBe(502);
    expect(receipts[0].status).toBe("UNKNOWN");
    expect(events.size).toBe(0);
    await app.close();
  });

  it("refuses invitations when Google is not connected", async () => {
    primaryConnected = false;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: invite,
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("CALENDAR_NOT_CONNECTED");
    expect(receipts).toHaveLength(0);
    await app.close();
  });

  it("not connected and nothing to send: a local row on the primary calendar, as before", async () => {
    primaryConnected = false;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, timeZone: "Asia/Seoul" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ googleId: null, provider: "LOCAL", invitesSent: false });
    await app.close();
  });
});

describe("PATCH /api/calendar/:id", () => {
  function seed(googleId: string | null, userId = "user-1") {
    const row = {
      id: "ev-seed",
      userId,
      title: "Sync",
      description: null,
      location: null,
      startTime: new Date("2026-12-20T01:00:00Z"),
      endTime: new Date("2026-12-20T02:00:00Z"),
      allDay: false,
      googleId,
      provider: googleId ? "GOOGLE" : "LOCAL",
      sourceAccountId: null,
    };
    events.set(row.id, row);
    return row;
  }

  it("moves an event to another writable calendar", async () => {
    seed("g-1");
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { calendarRef: { account: "primary", calendarId: "work@corp.com" } },
    });
    expect(res.statusCode).toBe(200);
    expect(session.moveEvent).toHaveBeenCalledWith("g-1", "primary", "work@corp.com");
    expect(session.updateEvent).toHaveBeenCalledWith(
      "g-1",
      expect.objectContaining({ calendarId: "work@corp.com" }),
    );
    expect(res.json().calendarRef).toEqual({ account: "primary", calendarId: "work@corp.com" });
    await app.close();
  });

  it("refuses a move to another user's or a read-only calendar", async () => {
    seed("g-1");
    linkedAccounts.push({ id: "lc-other", userId: "user-2", provider: "GOOGLE", email: "x@y.com" });
    const app = await buildApp();
    const other = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { calendarRef: { account: "lc-other", calendarId: "primary" } },
    });
    expect(other.statusCode).toBe(403);
    const readOnly = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { calendarRef: { account: "primary", calendarId: "boss@corp.com" } },
    });
    expect(readOnly.statusCode).toBe(403);
    expect(session.moveEvent).not.toHaveBeenCalled();
    expect(session.updateEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("404s another user's event before reading any field", async () => {
    seed("g-1", "user-2");
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { attendees: ["a@b.com"], sendInvites: true },
    });
    expect(res.statusCode).toBe(404);
    expect(receipts).toHaveLength(0);
    await app.close();
  });

  it("sending updated invitations mints a receipt and sends updates", async () => {
    seed("g-1");
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { attendees: ["c@d.com"], sendInvites: true },
    });
    expect(res.statusCode).toBe(200);
    expect(session.updateEvent).toHaveBeenCalledWith(
      "g-1",
      expect.objectContaining({ attendees: ["c@d.com"], sendUpdates: "all" }),
    );
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ action: "send_invites", status: "SENT" });
    expect(res.json().invitesSent).toBe(true);
    await app.close();
  });

  it("a plain edit Google refuses is not saved here either", async () => {
    seed("g-1");
    session.updateEvent.mockRejectedValueOnce(Object.assign(new Error("no"), { status: 403 }));
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { title: "Renamed" },
    });
    expect(res.statusCode).toBe(502);
    expect(events.get("ev-seed")?.title).not.toBe("Renamed");
    await app.close();
  });

  it("changing guests without sendInvites tells no one and writes no receipt", async () => {
    seed("g-1");
    const app = await buildApp();
    await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { attendees: ["c@d.com"] },
    });
    expect(session.updateEvent).toHaveBeenCalledWith(
      "g-1",
      expect.objectContaining({ sendUpdates: "none" }),
    );
    expect(receipts).toHaveLength(0);
    await app.close();
  });

  it("edits an event that lives in a secondary calendar there", async () => {
    seed("g-2");
    session.hasEvent.mockImplementation(async (cal: string) => cal === "work@corp.com");
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { title: "Renamed" },
    });
    expect(res.statusCode).toBe(200);
    expect(session.updateEvent).toHaveBeenCalledWith(
      "g-2",
      expect.objectContaining({ summary: "Renamed", calendarId: "work@corp.com" }),
    );
    expect(res.json().title).toBe("Renamed");
    session.hasEvent.mockImplementation(async (cal: string) => cal === "primary");
    await app.close();
  });

  it("refuses guests on a local-only event", async () => {
    seed(null);
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-seed",
      headers: auth,
      payload: { attendees: ["c@d.com"], sendInvites: true },
    });
    expect(res.statusCode).toBe(409);
    expect(receipts).toHaveLength(0);
    await app.close();
  });
});

describe("DELETE /api/calendar/:id", () => {
  it("deletes from the secondary calendar that holds the event", async () => {
    events.set("ev-d", {
      id: "ev-d",
      userId: "user-1",
      title: "x",
      startTime: new Date(),
      endTime: new Date(Date.now() + 1000),
      googleId: "g-d",
      sourceAccountId: null,
      provider: "GOOGLE",
    });
    session.hasEvent.mockImplementation(async (cal: string) => cal === "work@corp.com");
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/calendar/ev-d", headers: auth });
    expect(res.statusCode).toBe(204);
    expect(session.deleteEvent).toHaveBeenCalledWith("g-d", "work@corp.com");
    expect(legacyDelete).not.toHaveBeenCalled();
    session.hasEvent.mockImplementation(async (cal: string) => cal === "primary");
    await app.close();
  });

  it("keeps the older primary delete for a primary event", async () => {
    events.set("ev-p", {
      id: "ev-p",
      userId: "user-1",
      title: "x",
      startTime: new Date(),
      endTime: new Date(Date.now() + 1000),
      googleId: "g-p",
      sourceAccountId: null,
      provider: "GOOGLE",
    });
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/calendar/ev-p", headers: auth });
    expect(res.statusCode).toBe(204);
    expect(legacyDelete).toHaveBeenCalledWith("user-1", "g-p");
    await app.close();
  });

  describe("a grant that may not list calendars, and an event already deleted at Google", () => {
    const listed = session.listCalendars.getMockImplementation();
    const refused = (status: number, reason: string) =>
      Object.assign(new Error("no"), {
        status,
        response: { status, data: { error: { errors: [{ reason }] } } },
      });
    const lost = () =>
      events.set("ev-r", {
        id: "ev-r",
        userId: "user-1",
        title: "x",
        startTime: new Date("2026-12-20T01:00:00Z"),
        endTime: new Date("2026-12-20T02:00:00Z"),
        googleId: "g-r",
        sourceAccountId: null,
        provider: "GOOGLE",
      });
    const send = async (method: "PATCH" | "DELETE") => {
      const app = await buildApp();
      const res = await app.inject({
        method,
        url: "/api/calendar/ev-r",
        headers: auth,
        ...(method === "PATCH" ? { payload: { title: "N" } } : {}),
      });
      await app.close();
      return res;
    };

    it("deletes it here, and answers an edit with 404", async () => {
      lost();
      session.hasEvent.mockResolvedValue(false);
      session.listCalendars.mockRejectedValue(refused(403, "insufficientPermissions"));
      expect((await send("PATCH")).statusCode).toBe(404);
      expect(events.get("ev-r")?.title).toBe("x");
      legacyDelete.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 410 }));
      expect((await send("DELETE")).statusCode).toBe(204);
      expect(events.has("ev-r")).toBe(false);
    });

    it("keeps it while the list fails for another reason", async () => {
      lost();
      for (const err of [
        refused(503, "backendError"),
        refused(403, "rateLimitExceeded"),
        Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }),
      ]) {
        session.listCalendars.mockRejectedValue(err);
        expect((await send("PATCH")).statusCode).toBe(502);
        expect((await send("DELETE")).statusCode).toBe(502);
      }
      expect(events.has("ev-r")).toBe(true);
      session.hasEvent.mockImplementation(async (cal: string) => cal === "primary");
      if (listed) session.listCalendars.mockImplementation(listed);
    });
  });

  it("keeps the event when Google cannot say where it is, and guesses no calendar", async () => {
    legacyDelete.mockClear();
    events.set("ev-q", {
      id: "ev-q",
      userId: "user-1",
      title: "x",
      startTime: new Date(),
      endTime: new Date(Date.now() + 1000),
      googleId: "g-q",
      sourceAccountId: null,
      provider: "GOOGLE",
    });
    session.hasEvent.mockRejectedValueOnce(Object.assign(new Error("down"), { status: 503 }));
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/calendar/ev-q", headers: auth });
    expect(res.statusCode).toBe(502);
    expect(events.has("ev-q")).toBe(true);
    expect(legacyDelete).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("CalendarEvent.calendarId (Wave 2)", () => {
  it("stores the calendar a create wrote to", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, calendarRef: { account: "primary", calendarId: "work@corp.com" } },
    });
    expect(res.statusCode).toBe(200);
    expect(events.get(res.json().id)?.calendarId).toBe("work@corp.com");
    await app.close();
  });

  it("a local-only row records no calendar", async () => {
    primaryConnected = false;
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth,
      payload: { ...baseEvent, calendarRef: { account: "primary", calendarId: "primary" } },
    });
    expect(res.statusCode).toBe(200);
    expect(events.get(res.json().id)?.calendarId).toBeNull();
    await app.close();
  });

  it("a move records the new calendar", async () => {
    events.set("ev-m", {
      id: "ev-m",
      userId: "user-1",
      title: "Sync",
      description: null,
      location: null,
      startTime: new Date("2026-12-20T01:00:00Z"),
      endTime: new Date("2026-12-20T02:00:00Z"),
      allDay: false,
      googleId: "g-m",
      provider: "GOOGLE",
      sourceAccountId: null,
      calendarId: "primary",
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-m",
      headers: auth,
      payload: { calendarRef: { account: "primary", calendarId: "work@corp.com" } },
    });
    expect(res.statusCode).toBe(200);
    expect(events.get("ev-m")?.calendarId).toBe("work@corp.com");
    await app.close();
  });

  it("an edit asks the stored calendar first, so it never probes primary", async () => {
    events.set("ev-s", {
      id: "ev-s",
      userId: "user-1",
      title: "Sync",
      description: null,
      location: null,
      startTime: new Date("2026-12-20T01:00:00Z"),
      endTime: new Date("2026-12-20T02:00:00Z"),
      allDay: false,
      googleId: "g-s",
      provider: "GOOGLE",
      sourceAccountId: null,
      calendarId: "work@corp.com",
    });
    session.hasEvent.mockImplementation(async (cal: string) => cal === "work@corp.com");
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-s",
      headers: auth,
      payload: { title: "Renamed" },
    });
    expect(res.statusCode).toBe(200);
    expect(session.hasEvent).toHaveBeenCalledTimes(1);
    expect(session.hasEvent).toHaveBeenCalledWith("work@corp.com", "g-s");
    expect(session.updateEvent).toHaveBeenCalledWith(
      "g-s",
      expect.objectContaining({ calendarId: "work@corp.com" }),
    );
    session.hasEvent.mockImplementation(async (cal: string) => cal === "primary");
    await app.close();
  });

  it("a delete asks the stored calendar first", async () => {
    events.set("ev-sd", {
      id: "ev-sd",
      userId: "user-1",
      title: "x",
      startTime: new Date(),
      endTime: new Date(Date.now() + 1000),
      googleId: "g-sd",
      sourceAccountId: null,
      provider: "GOOGLE",
      calendarId: "work@corp.com",
    });
    session.hasEvent.mockImplementation(async (cal: string) => cal === "work@corp.com");
    const app = await buildApp();
    const res = await app.inject({ method: "DELETE", url: "/api/calendar/ev-sd", headers: auth });
    expect(res.statusCode).toBe(204);
    expect(session.hasEvent).toHaveBeenCalledTimes(1);
    expect(session.deleteEvent).toHaveBeenCalledWith("g-sd", "work@corp.com");
    session.hasEvent.mockImplementation(async (cal: string) => cal === "primary");
    await app.close();
  });
});

describe("POST /api/calendar — a chat card saved through the CALENDAR_V2 composer", () => {
  const DRAFT = "6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f";
  const composer = {
    ...baseEvent,
    timeZone: "Asia/Seoul",
    calendarRef: { account: "primary", calendarId: "primary" },
  };

  function seedCard() {
    messages.push({
      id: "msg-1",
      userId: "user-1",
      metadata: { eventDraft: { draftId: DRAFT, title: baseEvent.title } },
    });
  }

  async function save(app: Awaited<ReturnType<typeof buildApp>>, payload: Record<string, unknown>) {
    return app.inject({ method: "POST", url: "/api/calendar", headers: auth, payload });
  }

  it("saves once however often Save is pressed, and marks the card saved", async () => {
    seedCard();
    const app = await buildApp();
    const first = await save(app, { ...composer, draftId: DRAFT });
    const second = await save(app, { ...composer, draftId: DRAFT });
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(session.createEvent).toHaveBeenCalledTimes(1);
    expect(events.size).toBe(1);
    const [row] = [...events.values()];
    expect(row.chatDraftId).toBe(DRAFT);
    expect(first.json().duplicate).toBeUndefined();
    expect(first.json().calendarRef).toEqual({ account: "primary", calendarId: "primary" });
    expect(second.json()).toMatchObject({ id: row.id, duplicate: true });
    const card = (messages[0].metadata as { eventDraft: Record<string, unknown> }).eventDraft;
    expect(card.savedEventId).toBe(row.id);
    await app.close();
  });

  it("a second press with invitations sends nothing again: one receipt, one Google write", async () => {
    seedCard();
    const app = await buildApp();
    const invite = {
      ...composer,
      attendees: ["ana@example.com"],
      sendInvites: true,
      draftId: DRAFT,
    };
    const first = await save(app, invite);
    const second = await save(app, invite);
    expect(first.statusCode).toBe(200);
    expect(first.json().invitesSent).toBe(true);
    expect(second.json().duplicate).toBe(true);
    expect(session.createEvent).toHaveBeenCalledTimes(1);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].status).toBe("SENT");
    await app.close();
  });

  it("hands the card's reminder to the calendar", async () => {
    seedCard();
    const app = await buildApp();
    const res = await save(app, { ...composer, draftId: DRAFT, reminderMinutes: 30 });
    expect(res.statusCode).toBe(200);
    expect(session.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({ reminderMinutes: 30 }),
    );
    await app.close();
  });

  it("without a draftId a composer save behaves exactly as before: no card lookup, no key", async () => {
    const app = await buildApp();
    const first = await save(app, composer);
    const second = await save(app, composer);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(session.createEvent).toHaveBeenCalledTimes(2);
    expect(events.size).toBe(2);
    for (const row of events.values()) expect(row.chatDraftId).toBeUndefined();
    expect(session.createEvent.mock.calls[0][0]).not.toHaveProperty("reminderMinutes");
    expect(first.json().duplicate).toBeUndefined();
    await app.close();
  });

  it("an edit card's id is refused here, as on the older path", async () => {
    messages.push({
      id: "msg-2",
      userId: "user-1",
      metadata: { eventDraft: { draftId: DRAFT, kind: "update" } },
    });
    const app = await buildApp();
    const res = await save(app, { ...composer, draftId: DRAFT });
    expect(res.statusCode).toBe(400);
    expect(session.createEvent).not.toHaveBeenCalled();
    await app.close();
  });

  it("a refused first save writes nothing and leaves the card unsaved", async () => {
    seedCard();
    const app = await buildApp();
    const res = await save(app, {
      ...composer,
      calendarRef: { account: "primary", calendarId: "boss@corp.com" },
      draftId: DRAFT,
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(events.size).toBe(0);
    const card = (messages[0].metadata as { eventDraft: Record<string, unknown> }).eventDraft;
    expect(card.savedEventId).toBeUndefined();
    await app.close();
  });
});
