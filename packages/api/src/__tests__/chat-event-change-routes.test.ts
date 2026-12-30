/**
 * S6 (R7, items 4–5): a chat edit / delete card is applied through the
 * existing PATCH / DELETE /api/calendar/:id with its draftId — the stored
 * change, never request fields; at most once; refused when the event changed
 * or vanished since the card was made (stale). POST never saves a change card.
 */
import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

vi.mock("../mail/email.js", () => ({
  sendVerificationEmail: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
}));
vi.mock("../mail/gmail.js", () => ({
  getAuthUrl: vi.fn(),
  getLoginAuthUrl: vi.fn(),
  getAuthedClient: vi.fn(async () => null),
  isGoogleAuthError: vi.fn(() => false),
  markGoogleTokenForReconnect: vi.fn(async () => {}),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
}));
const googleUpdate = vi.fn(async (..._args: unknown[]) => ({ success: true }));
const googleDelete = vi.fn(async (..._args: unknown[]) => ({ success: true }));
vi.mock("../pim/calendar.js", () => ({
  createEvent: vi.fn(async () => ({ eventId: "g-new" })),
  updateEvent: (...args: unknown[]) => googleUpdate(...args),
  deleteEvent: (...args: unknown[]) => googleDelete(...args),
}));
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForCalendarEvent: vi.fn(async () => {}),
  deleteAttentionForCalendarEvents: vi.fn(async () => {}),
}));

type Row = Record<string, unknown> & { id: string; userId: string };
const events = new Map<string, Row>();
type Msg = { id: string; userId: string; metadata: Record<string, unknown> };
const messages = new Map<string, Msg>();
const eventUpdate = vi.fn(
  async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    const row = events.get(where.id);
    if (!row) throw new Error("missing");
    Object.assign(row, data);
    return row;
  },
);
const eventDelete = vi.fn(async ({ where }: { where: { id: string } }) => {
  const row = events.get(where.id);
  events.delete(where.id);
  return row;
});
const messageUpdate = vi.fn(
  async ({
    where,
    data,
  }: {
    where: { id: string };
    data: { metadata: Record<string, unknown> };
  }) => {
    const m = messages.get(where.id);
    if (!m) throw new Error("missing");
    m.metadata = data.metadata;
    return m;
  },
);

vi.mock("../db.js", () => {
  const prisma = {
    calendarEvent: {
      findMany: vi.fn(async () => []),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => events.get(where.id) ?? null,
      ),
      update: (args: { where: { id: string }; data: Record<string, unknown> }) => eventUpdate(args),
      delete: (args: { where: { id: string } }) => eventDelete(args),
    },
    message: {
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { conversation: { userId: string }; metadata: { equals: string } };
        }) => {
          for (const m of messages.values()) {
            const draft = m.metadata.eventDraft as { draftId?: string } | undefined;
            if (
              m.userId === where.conversation.userId &&
              draft?.draftId === where.metadata.equals
            ) {
              return { id: m.id, metadata: m.metadata };
            }
          }
          return null;
        },
      ),
      update: (args: { where: { id: string }; data: { metadata: Record<string, unknown> } }) =>
        messageUpdate(args),
    },
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: "America/Los_Angeles" })) },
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

const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
const OTHER = signToken({ userId: "user-2", email: "o@e.com" });
const auth = (t = TOKEN) => ({ authorization: `Bearer ${t}` });

async function buildApp() {
  const { calendarRoutes } = await import("../routes/calendar.js");
  const app = Fastify();
  await app.register(calendarRoutes, { prefix: "/api/calendar" });
  return app;
}

const UPDATE_ID = "1f0c2b3a-2222-4c3b-9a55-2f1e0c9d7a10";
const DELETE_ID = "2a9d4e5f-3333-4c3b-9a55-2f1e0c9d7a10";
const SYNC_BEFORE = {
  title: "Team sync",
  startTime: "2027-01-12T18:00:00.000Z",
  endTime: "2027-01-12T19:00:00.000Z",
  allDay: false,
  location: null,
  description: null,
};

function syncRow(): Row {
  return {
    id: "ev-1",
    userId: "user-1",
    title: "Team sync",
    description: null,
    location: null,
    startTime: new Date("2027-01-12T18:00:00Z"),
    endTime: new Date("2027-01-12T19:00:00Z"),
    allDay: false,
    googleId: "g-1",
    provider: "GOOGLE",
    sourceAccountId: null,
    calendarId: "primary",
  };
}

beforeEach(() => {
  events.clear();
  messages.clear();
  googleUpdate.mockClear();
  googleDelete.mockClear();
  eventUpdate.mockClear();
  eventDelete.mockClear();
  messageUpdate.mockClear();
  events.set("ev-1", syncRow());
  messages.set("m-update", {
    id: "m-update",
    userId: "user-1",
    metadata: {
      source: "chat",
      eventDraft: {
        kind: "update",
        eventId: "ev-1",
        before: SYNC_BEFORE,
        changes: { startTime: "2027-01-12T15:00:00-08:00", endTime: "2027-01-12T16:00:00-08:00" },
        timeZone: "America/Los_Angeles",
        draftId: UPDATE_ID,
      },
    },
  });
  messages.set("m-delete", {
    id: "m-delete",
    userId: "user-1",
    metadata: {
      source: "chat",
      eventDraft: {
        kind: "delete",
        eventId: "ev-1",
        before: SYNC_BEFORE,
        timeZone: "America/Los_Angeles",
        draftId: DELETE_ID,
      },
    },
  });
});

describe("PATCH /api/calendar/:id with an edit card", () => {
  it("applies the stored change (not request fields) once and marks the card applied", async () => {
    const app = await buildApp();
    const first = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(),
      // A tampered body: only the stored change is applied.
      payload: { draftId: UPDATE_ID, title: "Something else" },
    });
    expect(first.statusCode).toBe(200);
    expect(eventUpdate).toHaveBeenCalledTimes(1);
    const data = eventUpdate.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(data.title).toBeUndefined();
    expect((data.startTime as Date).toISOString()).toBe("2027-01-12T23:00:00.000Z");
    expect((data.endTime as Date).toISOString()).toBe("2027-01-13T00:00:00.000Z");
    expect(googleUpdate).toHaveBeenCalledTimes(1);
    const stored = messages.get("m-update")?.metadata.eventDraft as { appliedAt?: string };
    expect(typeof stored.appliedAt).toBe("string");

    // A second tap (or a reloaded copy of the card) writes nothing.
    const second = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(),
      payload: { draftId: UPDATE_ID },
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ id: "ev-1", duplicate: true });
    expect(eventUpdate).toHaveBeenCalledTimes(1);
    expect(googleUpdate).toHaveBeenCalledTimes(1);
  });

  it("two taps at once write once", async () => {
    const app = await buildApp();
    const tap = () =>
      app.inject({
        method: "PATCH",
        url: "/api/calendar/ev-1",
        headers: auth(),
        payload: { draftId: UPDATE_ID },
      });
    const [a, b] = await Promise.all([tap(), tap()]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(eventUpdate).toHaveBeenCalledTimes(1);
  });

  it("refuses a stale card (the event changed since) with DRAFT_STALE", async () => {
    events.get("ev-1")!.title = "Team sync (moved)";
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(),
      payload: { draftId: UPDATE_ID },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "DRAFT_STALE" });
    expect(eventUpdate).not.toHaveBeenCalled();
  });

  it("answers EVENT_GONE when the event was deleted since", async () => {
    events.clear();
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(),
      payload: { draftId: UPDATE_ID },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "EVENT_GONE" });
  });

  it("refuses a card of another kind, another event, or another user", async () => {
    events.set("ev-2", { ...syncRow(), id: "ev-2" });
    const app = await buildApp();
    const wrongKind = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(),
      payload: { draftId: DELETE_ID },
    });
    expect(wrongKind.statusCode).toBe(400);
    const wrongEvent = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-2",
      headers: auth(),
      payload: { draftId: UPDATE_ID },
    });
    expect(wrongEvent.statusCode).toBe(400);
    const otherUser = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(OTHER),
      payload: { draftId: UPDATE_ID },
    });
    expect(otherUser.statusCode).toBe(400);
    expect(eventUpdate).not.toHaveBeenCalled();
  });

  it("an all-day card's dates are stored as UTC midnight (D1)", async () => {
    messages.set("m-update", {
      id: "m-update",
      userId: "user-1",
      metadata: {
        eventDraft: {
          kind: "update",
          eventId: "ev-1",
          before: SYNC_BEFORE,
          changes: { startTime: "2027-01-12", endTime: "2027-01-13", allDay: true },
          draftId: UPDATE_ID,
        },
      },
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(),
      payload: { draftId: UPDATE_ID },
    });
    expect(res.statusCode).toBe(200);
    const data = eventUpdate.mock.calls[0]?.[0]?.data as Record<string, unknown>;
    expect(data.allDay).toBe(true);
    expect((data.startTime as Date).toISOString()).toBe("2027-01-12T00:00:00.000Z");
    expect((data.endTime as Date).toISOString()).toBe("2027-01-13T00:00:00.000Z");
  });

  it("a PATCH without draftId is the plain edit, as before", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-1",
      headers: auth(),
      payload: { title: "Weekly sync" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ title: "Weekly sync" });
  });
});

describe("DELETE /api/calendar/:id with a delete card", () => {
  it("deletes once and marks the card applied; a second tap answers the same", async () => {
    const app = await buildApp();
    const first = await app.inject({
      method: "DELETE",
      url: `/api/calendar/ev-1?draftId=${DELETE_ID}`,
      headers: auth(),
    });
    expect(first.statusCode).toBe(204);
    expect(eventDelete).toHaveBeenCalledTimes(1);
    expect(googleDelete).toHaveBeenCalledTimes(1);
    const stored = messages.get("m-delete")?.metadata.eventDraft as { appliedAt?: string };
    expect(typeof stored.appliedAt).toBe("string");

    const second = await app.inject({
      method: "DELETE",
      url: `/api/calendar/ev-1?draftId=${DELETE_ID}`,
      headers: auth(),
    });
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual({ deleted: true, duplicate: true });
    expect(eventDelete).toHaveBeenCalledTimes(1);
  });

  it("refuses a stale delete card and an invalid draftId", async () => {
    events.get("ev-1")!.startTime = new Date("2027-01-12T20:00:00Z");
    const app = await buildApp();
    const stale = await app.inject({
      method: "DELETE",
      url: `/api/calendar/ev-1?draftId=${DELETE_ID}`,
      headers: auth(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: "DRAFT_STALE" });
    const invalid = await app.inject({
      method: "DELETE",
      url: "/api/calendar/ev-1?draftId=x",
      headers: auth(),
    });
    expect(invalid.statusCode).toBe(400);
    expect(eventDelete).not.toHaveBeenCalled();
  });
});

describe("POST /api/calendar never saves a change card", () => {
  it("answers 400 for an edit card's draftId", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Team sync",
        startTime: "2027-01-12T15:00:00-08:00",
        endTime: "2027-01-12T16:00:00-08:00",
        draftId: UPDATE_ID,
      },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("eventSnapshot / snapshotMatches", () => {
  it("reads an all-day row by its UTC date and matches a date-only snapshot", async () => {
    const { eventSnapshot, snapshotMatches } = await import("../routes/calendar.js");
    const allDay = {
      title: "Rent",
      startTime: new Date("2027-06-01T00:00:00Z"),
      endTime: new Date("2027-06-02T00:00:00Z"),
      allDay: true,
      location: null,
      description: null,
    };
    expect(eventSnapshot(allDay)).toMatchObject({ startTime: "2027-06-01", endTime: "2027-06-02" });
    expect(snapshotMatches(eventSnapshot(allDay), allDay)).toBe(true);
    expect(snapshotMatches({ ...eventSnapshot(allDay), title: "Rent!" }, allDay)).toBe(false);
    expect(snapshotMatches(null, allDay)).toBe(false);
  });
});
