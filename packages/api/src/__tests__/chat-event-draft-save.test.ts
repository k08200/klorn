/**
 * S1 (R4/R6/R11/D1): POST /api/calendar saves a chat draft at most once,
 * marks the stored card saved, carries the reminder, normalizes all-day rows
 * to UTC midnight, and GET returns events that overlap the range.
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
const googleCreate = vi.fn(async (..._args: unknown[]) => ({ eventId: "g-1" }));
vi.mock("../pim/calendar.js", () => ({
  createEvent: (...args: unknown[]) => googleCreate(...args),
  updateEvent: vi.fn(async () => ({ success: true })),
  deleteEvent: (...args: unknown[]) => googleDelete(...args),
}));
const googleDelete = vi.fn(async (..._args: unknown[]) => ({ success: true }));
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForCalendarEvent: vi.fn(async () => {}),
  deleteAttentionForCalendarEvents: vi.fn(async () => {}),
}));

type Row = Record<string, unknown> & { id: string; userId: string };
const events = new Map<string, Row>();
let nextId = 1;
type Msg = { id: string; userId: string; metadata: Record<string, unknown> };
const messages = new Map<string, Msg>();
const zone = { value: "America/Los_Angeles" };
const findMany = vi.fn(async (_args: unknown) => [] as Row[]);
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
      findMany: (args: unknown) => findMany(args),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => events.get(where.id) ?? null,
      ),
      findFirst: vi.fn(
        async ({ where }: { where: { userId: string; chatDraftId: string } }) =>
          [...events.values()].find(
            (r) => r.userId === where.userId && r.chatDraftId === where.chatDraftId,
          ) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        // The partial unique index on (userId, chatDraftId).
        if (
          data.chatDraftId &&
          [...events.values()].some(
            (r) => r.userId === data.userId && r.chatDraftId === data.chatDraftId,
          )
        ) {
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        }
        const row = { id: `ev-${nextId++}`, ...data } as Row;
        events.set(row.id, row);
        return row;
      }),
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
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: zone.value })) },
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

const DRAFT_ID = "0b6e7d8a-1111-4c3b-9a55-2f1e0c9d7a10";
const REMITLY = {
  title: "월세 보내기",
  startTime: "2027-06-01",
  endTime: "2027-06-02",
  allDay: true,
  reminderMinutes: 900,
  description: "$55",
};

beforeEach(() => {
  events.clear();
  messages.clear();
  nextId = 1;
  zone.value = "America/Los_Angeles";
  googleCreate.mockReset();
  googleCreate.mockImplementation(async () => ({ eventId: "g-1" }));
  googleDelete.mockClear();
  findMany.mockClear();
  messageUpdate.mockClear();
  messages.set("m-1", {
    id: "m-1",
    userId: "user-1",
    metadata: { source: "chat", eventDraft: { ...REMITLY, draftId: DRAFT_ID } },
  });
});

describe("POST /api/calendar with a chat draft", () => {
  it("creates once, marks the stored card saved, and returns the same event on a second save", async () => {
    const app = await buildApp();
    const post = () =>
      app.inject({
        method: "POST",
        url: "/api/calendar",
        headers: auth(),
        payload: { ...REMITLY, draftId: DRAFT_ID },
      });

    const first = await post();
    expect(first.statusCode).toBe(200);
    expect(first.json().duplicate).toBeUndefined();
    const eventId = first.json().id as string;
    const stored = messages.get("m-1")?.metadata.eventDraft as Record<string, unknown>;
    expect(stored.savedEventId).toBe(eventId);
    expect(typeof stored.savedAt).toBe("string");
    expect(stored.draftId).toBe(DRAFT_ID);

    const second = await post();
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ id: eventId, duplicate: true });
    expect(events.size).toBe(1);
    expect(googleCreate).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("writes one event for two concurrent saves (double tap)", async () => {
    const app = await buildApp();
    const req = () =>
      app.inject({
        method: "POST",
        url: "/api/calendar",
        headers: auth(),
        payload: { ...REMITLY, draftId: DRAFT_ID },
      });
    const [a, b] = await Promise.all([req(), req()]);
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(200);
    expect(events.size).toBe(1);
    expect([a.json().duplicate, b.json().duplicate].filter(Boolean)).toHaveLength(1);
    await app.close();
  });

  it("keys the row by the card (chatDraftId) and leaves a plain save unkeyed", async () => {
    const app = await buildApp();
    const carded = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: { ...REMITLY, draftId: DRAFT_ID },
    });
    expect(events.get(carded.json().id)?.chatDraftId).toBe(DRAFT_ID);
    const plain = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: { ...REMITLY },
    });
    expect(events.get(plain.json().id)?.chatDraftId).toBeUndefined();
    await app.close();
  });

  it("returns the row another instance saved when the card's saved state lags", async () => {
    events.set("ev-other", { id: "ev-other", userId: "user-1", chatDraftId: DRAFT_ID });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: { ...REMITLY, draftId: DRAFT_ID },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: "ev-other", duplicate: true });
    expect(googleCreate).not.toHaveBeenCalled();
    expect(events.size).toBe(1);
    await app.close();
  });

  it("loses a cross-instance race once: removes its provider copy and returns the first row", async () => {
    // The other instance's row lands while this one is writing to Google.
    googleCreate.mockImplementationOnce(async () => {
      events.set("ev-other", { id: "ev-other", userId: "user-1", chatDraftId: DRAFT_ID });
      return { eventId: "g-2" };
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: { ...REMITLY, draftId: DRAFT_ID },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: "ev-other", duplicate: true });
    expect(events.size).toBe(1);
    expect(googleDelete).toHaveBeenCalledWith("user-1", "g-2");
    await app.close();
  });

  it("keys the card per user: another user's row with the same id does not count", async () => {
    events.set("ev-u2", { id: "ev-u2", userId: "user-2", chatDraftId: DRAFT_ID });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: { ...REMITLY, draftId: DRAFT_ID },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().duplicate).toBeUndefined();
    expect(events.size).toBe(2);
    await app.close();
  });

  it("never touches another user's message", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(OTHER),
      payload: { ...REMITLY, draftId: DRAFT_ID },
    });
    expect(res.statusCode).toBe(200);
    expect(messageUpdate).not.toHaveBeenCalled();
    expect(
      (messages.get("m-1")?.metadata.eventDraft as Record<string, unknown>).savedEventId,
    ).toBeUndefined();
    await app.close();
  });

  it("rejects a malformed draftId", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: { ...REMITLY, draftId: "x; drop" },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});

describe("POST /api/calendar reminder and all-day", () => {
  it("passes reminderMinutes and all-day dates to the provider", async () => {
    const app = await buildApp();
    await app.inject({ method: "POST", url: "/api/calendar", headers: auth(), payload: REMITLY });
    const args = googleCreate.mock.calls[0] as unknown[];
    expect(args[2]).toBe("2027-06-01");
    expect(args[3]).toBe("2027-06-02");
    expect(args[4]).toBe("$55");
    expect(args[7]).toBe(true);
    expect(args[8]).toEqual({ reminderMinutes: 900 });
    await app.close();
  });

  it("refuses an out-of-range reminder", async () => {
    const app = await buildApp();
    for (const reminderMinutes of [-5, 40_321, 1.5, "soon"]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/calendar",
        headers: auth(),
        payload: { ...REMITLY, reminderMinutes },
      });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
  });

  it("stores an all-day row at UTC midnight with an exclusive end (D1)", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: { ...REMITLY, endTime: "2027-06-01" },
    });
    const row = events.get(res.json().id as string);
    expect((row?.startTime as Date).toISOString()).toBe("2027-06-01T00:00:00.000Z");
    expect((row?.endTime as Date).toISOString()).toBe("2027-06-02T00:00:00.000Z");
    expect(row?.allDay).toBe(true);
    await app.close();
  });

  it("reads a full-ISO all-day value as its local date in the user's zone (D2)", async () => {
    const app = await buildApp();
    // A browser in LA sending local midnight of Jun 1 as a UTC instant.
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Pay day",
        allDay: true,
        startTime: "2027-06-01T07:00:00.000Z",
        endTime: "2027-06-02T07:00:00.000Z",
      },
    });
    const row = events.get(res.json().id as string);
    expect((row?.startTime as Date).toISOString()).toBe("2027-06-01T00:00:00.000Z");
    expect((row?.endTime as Date).toISOString()).toBe("2027-06-02T00:00:00.000Z");
    await app.close();
  });
});

describe("insertUserCalendarRow (D1, every write path)", () => {
  it("normalizes all-day instants a provider returned to UTC midnight", async () => {
    const { insertUserCalendarRow } = await import("../routes/calendar.js");
    const row = await insertUserCalendarRow(
      "user-1",
      { title: "x", startTime: "2027-06-01", endTime: "2027-06-02", allDay: true },
      "g-1",
      { start: new Date("2027-06-01T07:00:00Z"), end: new Date("2027-06-02T07:00:00Z") },
    );
    expect(row.startTime.toISOString()).toBe("2027-06-01T00:00:00.000Z");
    expect(row.endTime.toISOString()).toBe("2027-06-02T00:00:00.000Z");
  });

  it("leaves a timed row's instants alone", async () => {
    const { insertUserCalendarRow } = await import("../routes/calendar.js");
    const row = await insertUserCalendarRow(
      "user-1",
      {
        title: "x",
        startTime: "2027-06-01T09:00:00-07:00",
        endTime: "2027-06-01T10:00:00-07:00",
        allDay: false,
      },
      null,
    );
    expect(row.startTime.toISOString()).toBe("2027-06-01T16:00:00.000Z");
  });
});

describe("GET /api/calendar overlap (R11)", () => {
  it("asks for events that start in the range or started before it and still run", async () => {
    const app = await buildApp();
    await app.inject({
      method: "GET",
      url: "/api/calendar?start=2027-06-01T00:00:00.000Z&end=2027-07-01T00:00:00.000Z",
      headers: auth(),
    });
    const where = (findMany.mock.calls[0]?.[0] as { where: Record<string, unknown> }).where;
    const start = new Date("2027-06-01T00:00:00.000Z");
    const end = new Date("2027-07-01T00:00:00.000Z");
    expect(where.OR).toEqual([
      { startTime: { gte: start, lt: end } },
      { startTime: { lt: start }, endTime: { gt: start } },
    ]);
    expect(where.startTime).toBeUndefined();
    await app.close();
  });
});

describe("allDayRangeIn", () => {
  it("fixes an end on or before the start and counts a late end's day", async () => {
    const { allDayRangeIn } = await import("../routes/calendar.js");
    const LA = "America/Los_Angeles";
    expect(allDayRangeIn("2027-06-01", "2027-06-01", LA)).toEqual({
      startDate: "2027-06-01",
      endDate: "2027-06-02",
    });
    expect(allDayRangeIn("2027-06-01", "2027-06-03T23:59:00-07:00", LA)?.endDate).toBe(
      "2027-06-04",
    );
    expect(allDayRangeIn("2027-06-01", "2027-06-03T00:00:00-07:00", LA)?.endDate).toBe(
      "2027-06-03",
    );
    expect(allDayRangeIn("nope", "2027-06-03", LA)).toBeNull();
  });
});
