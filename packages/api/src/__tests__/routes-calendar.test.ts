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
  isGoogleNotFoundError: (err: { status?: number }) => err.status === 404 || err.status === 410,
  markGoogleTokenForReconnect: vi.fn(async () => {}),
  getGoogleUserInfo: vi.fn(),
  getOAuth2Client: vi.fn(),
}));
vi.mock("../pim/calendar.js", () => ({
  createEvent: vi.fn(async () => ({ eventId: null })),
  updateEvent: vi.fn(async () => ({ success: true })),
  deleteEvent: vi.fn(async () => ({ success: true })),
}));

const parseEventText = vi.fn(
  async (): Promise<Record<string, unknown> | null> => ({
    title: "김대표 미팅",
    startTime: "2026-07-07T15:00:00+09:00",
    endTime: "2026-07-07T16:00:00+09:00",
  }),
);
vi.mock("../event-parse.js", () => ({
  parseEventText: (...args: unknown[]) => parseEventText(...args),
}));

type Ev = {
  id: string;
  userId: string;
  title: string;
  startTime: Date;
  endTime: Date;
  googleId: string | null;
  [k: string]: unknown;
};
const store = new Map<string, Ev>();
let nextId = 1;

vi.mock("../db.js", () => {
  const prisma = {
    calendarEvent: {
      findMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const r: Ev[] = [];
        for (const e of store.values()) if (e.userId === where.userId) r.push(e);
        return r;
      }),
      findUnique: vi.fn(
        async ({ where }: { where: { id: string } }) => store.get(where.id) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const id = `ev-${nextId++}`;
        const ev = { id, ...data } as Ev;
        store.set(id, ev);
        return ev;
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const ev = store.get(where.id);
          if (!ev) throw new Error("Not found");
          const u = { ...ev, ...data };
          store.set(where.id, u as Ev);
          return u;
        },
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => store.delete(where.id)),
    },
    userToken: { findFirst: vi.fn(async () => ({ id: "tok-1" })) },
    user: { findUnique: vi.fn(async () => ({ id: "user-1", plan: "FREE", role: "USER" })) },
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

describe("calendar routes", () => {
  beforeEach(() => {
    store.clear();
    nextId = 1;
  });

  it("rejects unauthenticated with 401", async () => {
    const app = await buildApp();
    expect((await app.inject({ method: "GET", url: "/api/calendar" })).statusCode).toBe(401);
    await app.close();
  });

  it("creates and lists events", async () => {
    const app = await buildApp();
    const c = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Meeting",
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    expect(c.statusCode).toBe(200);
    expect(c.json().title).toBe("Meeting");

    const list = await app.inject({ method: "GET", url: "/api/calendar", headers: auth() });
    expect(list.json().events).toHaveLength(1);
    await app.close();
  });

  it("gets single event", async () => {
    const app = await buildApp();
    const c = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Ev",
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/calendar/${c.json().id}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("answers another user's read of an event with the not-found 404", async () => {
    const app = await buildApp();
    const c = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Mine",
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const res = await app.inject({
      method: "GET",
      url: `/api/calendar/${c.json().id}`,
      headers: auth(OTHER),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Event not found" });
    await app.close();
  });

  it("answers another user's update of an event with the not-found 404", async () => {
    const app = await buildApp();
    const c = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Mine",
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/api/calendar/${c.json().id}`,
      headers: auth(OTHER),
      payload: { title: "Taken over" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Event not found" });
    const own = await app.inject({
      method: "GET",
      url: `/api/calendar/${c.json().id}`,
      headers: auth(),
    });
    expect(own.json().title).toBe("Mine");
    await app.close();
  });

  it("updates own event", async () => {
    const app = await buildApp();
    const c = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Old",
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/api/calendar/${c.json().id}`,
      headers: auth(),
      payload: { description: "Updated" },
    });
    expect(res.statusCode).toBe(200);
    await app.close();
  });

  it("deletes own event", async () => {
    const app = await buildApp();
    const c = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Del",
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const res = await app.inject({
      method: "DELETE",
      url: `/api/calendar/${c.json().id}`,
      headers: auth(),
    });
    expect(res.statusCode).toBe(204);
    await app.close();
  });

  it("answers another user's delete of an event with the not-found 404", async () => {
    const app = await buildApp();
    const c = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Mine",
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600_000).toISOString(),
      },
    });
    const res = await app.inject({
      method: "DELETE",
      url: `/api/calendar/${c.json().id}`,
      headers: auth(OTHER),
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Event not found" });
    await app.close();
  });
});

describe("POST stores only an https meetingLink (#1348 server follow-up)", () => {
  beforeEach(() => {
    store.clear();
  });

  async function storedLink(meetingLink: unknown) {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Sync",
        startTime: "2026-08-01T09:00:00Z",
        endTime: "2026-08-01T10:00:00Z",
        meetingLink,
      },
    });
    await app.close();
    expect(res.statusCode).toBe(200);
    return res.json().meetingLink;
  }

  it.each([
    "https://meet.google.com/abc-defg-hij",
    "https://zoom.us/j/123?pwd=x",
  ])("keeps %s", async (link) => {
    expect(await storedLink(link)).toBe(link);
  });

  it.each([
    ["javascript:", "javascript:alert(1)"],
    ["http:", "http://meet.google.com/abc-defg-hij"],
    ["userinfo", "https://u:p@meet.google.com/abc-defg-hij"],
    ["a non-string", 42],
  ])("stores null for %s", async (_label, link) => {
    expect(await storedLink(link)).toBeNull();
  });
});

describe("calendar write validation + Google update (2026-09-11)", () => {
  beforeEach(() => {
    store.clear();
  });

  it("POST refuses an empty title, a garbage time, and an end before the start", async () => {
    const app = await buildApp();
    const post = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/api/calendar", headers: auth(), payload });
    expect(
      (
        await post({
          title: " ",
          startTime: "2026-08-01T09:00:00Z",
          endTime: "2026-08-01T10:00:00Z",
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await post({ title: "x", startTime: "yesterday", endTime: "2026-08-01T10:00:00Z" }))
        .statusCode,
    ).toBe(400);
    const backwards = await post({
      title: "x",
      startTime: "2026-08-01T10:00:00Z",
      endTime: "2026-08-01T09:00:00Z",
    });
    expect(backwards.statusCode).toBe(400);
    expect(backwards.json().error).toBe("endTime must be after startTime");
    expect(store.size).toBe(0);
    await app.close();
  });

  it("POST passes allDay through to the Google create (a date, not an instant)", async () => {
    const { createEvent } = await import("../pim/calendar.js");
    vi.mocked(createEvent).mockClear();
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar",
      headers: auth(),
      payload: {
        title: "Offsite",
        startTime: "2026-08-01T00:00:00Z",
        endTime: "2026-08-02T00:00:00Z",
        allDay: true,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(vi.mocked(createEvent).mock.calls[0]?.[7]).toBe(true);
    await app.close();
  });

  it("PATCH pushes the edit to Google when the event is synced — the next sync would revert a local-only edit", async () => {
    const { updateEvent } = await import("../pim/calendar.js");
    vi.mocked(updateEvent).mockClear();
    store.set("ev-g", {
      id: "ev-g",
      userId: "user-1",
      title: "Old",
      startTime: new Date("2026-08-01T09:00:00Z"),
      endTime: new Date("2026-08-01T10:00:00Z"),
      allDay: false,
      googleId: "goog-1",
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-g",
      headers: auth(),
      payload: { title: "New", startTime: "2026-08-01T08:00:00Z" },
    });
    expect(res.statusCode).toBe(200);
    // Only the start moved: the merged pair goes out so Google stays ordered.
    expect(updateEvent).toHaveBeenCalledWith("user-1", "goog-1", {
      summary: "New",
      startTime: "2026-08-01T08:00:00.000Z",
      endTime: "2026-08-01T10:00:00.000Z",
      allDay: false,
    });
    await app.close();
  });

  it("PATCH refuses a move that lands the end before the existing start", async () => {
    store.set("ev-h", {
      id: "ev-h",
      userId: "user-1",
      title: "T",
      startTime: new Date("2026-08-01T09:00:00Z"),
      endTime: new Date("2026-08-01T10:00:00Z"),
      allDay: false,
      googleId: null,
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-h",
      headers: auth(),
      payload: { endTime: "2026-08-01T08:00:00Z" },
    });
    expect(res.statusCode).toBe(400);
    expect(store.get("ev-h")?.endTime.toISOString()).toBe("2026-08-01T10:00:00.000Z");
    await app.close();
  });

  it("PATCH on an unsynced event never calls Google; one Google refuses is not saved here either", async () => {
    const { updateEvent } = await import("../pim/calendar.js");
    vi.mocked(updateEvent).mockClear();
    store.set("ev-l", {
      id: "ev-l",
      userId: "user-1",
      title: "T",
      startTime: new Date("2026-08-01T09:00:00Z"),
      endTime: new Date("2026-08-01T10:00:00Z"),
      allDay: false,
      googleId: null,
    });
    store.set("ev-f", {
      id: "ev-f",
      userId: "user-1",
      title: "T",
      startTime: new Date("2026-08-01T09:00:00Z"),
      endTime: new Date("2026-08-01T10:00:00Z"),
      allDay: false,
      googleId: "goog-f",
    });
    const app = await buildApp();
    const local = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-l",
      headers: auth(),
      payload: { title: "L2" },
    });
    expect(local.statusCode).toBe(200);
    expect(updateEvent).not.toHaveBeenCalled();
    vi.mocked(updateEvent).mockRejectedValueOnce(new Error("quota"));
    const failed = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-f",
      headers: auth(),
      payload: { title: "F2" },
    });
    expect(failed.statusCode).toBe(502);
    expect(store.get("ev-f")?.title).toBe("T");
    await app.close();
  });

  const synced = (id: string) =>
    store.set(id, {
      id,
      userId: "user-1",
      title: "T",
      startTime: new Date("2026-08-01T09:00:00Z"),
      endTime: new Date("2026-08-01T10:00:00Z"),
      allDay: false,
      googleId: `goog-${id}`,
    });

  it("an expired Google token changes nothing and says so, for an edit and a delete", async () => {
    const { updateEvent, deleteEvent } = await import("../pim/calendar.js");
    const expired = { error: "x", code: "PROVIDER_AUTH_FAILED" } as never;
    synced("ev-x");
    const app = await buildApp();
    vi.mocked(updateEvent).mockResolvedValueOnce(expired);
    const edit = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-x",
      headers: auth(),
      payload: { title: "N" },
    });
    vi.mocked(deleteEvent).mockResolvedValueOnce(expired);
    const del = await app.inject({
      method: "DELETE",
      url: "/api/calendar/ev-x",
      headers: auth(),
    });
    for (const res of [edit, del]) {
      expect(res.statusCode).toBe(502);
      expect(res.json()).toEqual({
        error: "Google Calendar is not connected. Reconnect it in Settings.",
        code: "PROVIDER_AUTH_FAILED",
      });
    }
    expect(store.get("ev-x")?.title).toBe("T");
    await app.close();
  });

  it("with Google disconnected altogether, a delete goes through and an edit does not", async () => {
    const { updateEvent, deleteEvent } = await import("../pim/calendar.js");
    const { prisma } = await import("../db.js");
    const none = { error: "x", code: "PROVIDER_AUTH_FAILED" } as never;
    synced("ev-n");
    const app = await buildApp();
    vi.mocked(updateEvent).mockResolvedValueOnce(none);
    const edit = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-n",
      headers: auth(),
      payload: { title: "N" },
    });
    expect(edit.statusCode).toBe(502);
    vi.mocked(prisma.userToken.findFirst).mockResolvedValueOnce(null);
    vi.mocked(deleteEvent).mockResolvedValueOnce(none);
    const del = await app.inject({
      method: "DELETE",
      url: "/api/calendar/ev-n",
      headers: auth(),
    });
    expect(del.statusCode).toBe(204);
    expect(store.has("ev-n")).toBe(false);
    await app.close();
  });

  it("an event already gone at Google: a delete succeeds, an edit answers 404", async () => {
    const { updateEvent, deleteEvent } = await import("../pim/calendar.js");
    synced("ev-y");
    const app = await buildApp();
    vi.mocked(updateEvent).mockResolvedValueOnce({
      error: "x",
      code: "PROVIDER_NOT_FOUND",
    } as never);
    const edit = await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-y",
      headers: auth(),
      payload: { title: "N" },
    });
    expect(edit.statusCode).toBe(404);
    expect(store.get("ev-y")?.title).toBe("T");
    for (const status of [404, 410]) {
      synced("ev-y");
      vi.mocked(deleteEvent).mockRejectedValueOnce(Object.assign(new Error("gone"), { status }));
      const del = await app.inject({
        method: "DELETE",
        url: "/api/calendar/ev-y",
        headers: auth(),
      });
      expect(del.statusCode).toBe(204);
      expect(store.has("ev-y")).toBe(false);
    }
    await app.close();
  });

  it("an event written to another calendar is edited and deleted there", async () => {
    const { updateEvent, deleteEvent } = await import("../pim/calendar.js");
    synced("ev-s");
    Object.assign(store.get("ev-s") as object, { calendarId: "work@corp.com" });
    const app = await buildApp();
    await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-s",
      headers: auth(),
      payload: { title: "N" },
    });
    expect(updateEvent).toHaveBeenLastCalledWith("user-1", "goog-ev-s", {
      summary: "N",
      calendarId: "work@corp.com",
    });
    await app.inject({ method: "DELETE", url: "/api/calendar/ev-s", headers: auth() });
    expect(deleteEvent).toHaveBeenLastCalledWith("user-1", "goog-ev-s", "work@corp.com");
    await app.close();
  });

  it("switching all-day off without new times still tells Google the times", async () => {
    const { updateEvent } = await import("../pim/calendar.js");
    synced("ev-t");
    Object.assign(store.get("ev-t") as object, {
      allDay: true,
      startTime: new Date("2026-08-01T00:00:00Z"),
      endTime: new Date("2026-08-02T00:00:00Z"),
    });
    const app = await buildApp();
    await app.inject({
      method: "PATCH",
      url: "/api/calendar/ev-t",
      headers: auth(),
      payload: { allDay: false },
    });
    expect(updateEvent).toHaveBeenLastCalledWith("user-1", "goog-ev-t", {
      startTime: "2026-08-01T00:00:00.000Z",
      endTime: "2026-08-02T00:00:00.000Z",
      allDay: false,
    });
    await app.close();
  });
});

describe("POST /api/calendar/parse-event", () => {
  it("rejects missing or blank text with 400", async () => {
    const app = await buildApp();
    for (const payload of [{}, { text: "" }, { text: "   " }]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/calendar/parse-event",
        headers: auth(),
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
  });

  it("rejects oversized text with 400", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/parse-event",
      headers: auth(),
      payload: { text: "x".repeat(501) },
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });

  it("returns the parsed draft for the caller", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/parse-event",
      headers: auth(),
      payload: { text: "내일 3시 김대표 미팅" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      event: {
        title: "김대표 미팅",
        startTime: "2026-07-07T15:00:00+09:00",
        endTime: "2026-07-07T16:00:00+09:00",
      },
    });
    expect(parseEventText).toHaveBeenCalledWith("user-1", "내일 3시 김대표 미팅");
    await app.close();
  });

  it("returns event: null when nothing is extractable", async () => {
    parseEventText.mockResolvedValueOnce(null);
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/parse-event",
      headers: auth(),
      payload: { text: "으으음" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ event: null });
    await app.close();
  });

  it("answers 502 when the parser transport fails", async () => {
    parseEventText.mockRejectedValueOnce(new Error("provider down"));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/parse-event",
      headers: auth(),
      payload: { text: "내일 미팅" },
    });
    expect(res.statusCode).toBe(502);
    await app.close();
  });

  it("answers the daily cost cap with 429 + its code, not a 'try again' 502", async () => {
    // Free-tier reachable: a FREE user past the free cap must see the cap
    // (and that upgrading helps), not "Could not parse the text right now".
    parseEventText.mockRejectedValueOnce(
      Object.assign(new Error("Free quota used for today."), {
        name: "DailyCostCapExceededError",
        code: "DAILY_COST_CAP_FREE",
      }),
    );
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/calendar/parse-event",
      headers: auth(),
      payload: { text: "내일 미팅" },
    });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({
      error: "Free quota used for today.",
      code: "DAILY_COST_CAP_FREE",
    });
    await app.close();
  });
});
