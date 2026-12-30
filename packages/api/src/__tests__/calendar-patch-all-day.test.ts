/**
 * D1 on the plain edit (plan 2026-12-18 audit): PATCH /api/calendar/:id
 * without a card stores an all-day event at UTC midnight of its dates with an
 * exclusive end, as create does — whether the edit moves the dates, sends a
 * full ISO, echoes the stored value, or turns a timed event all-day.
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
const auth = () => ({ authorization: `Bearer ${TOKEN}` });

async function buildApp() {
  const { calendarRoutes } = await import("../routes/calendar.js");
  const app = Fastify();
  await app.register(calendarRoutes, { prefix: "/api/calendar" });
  return app;
}

function row(overrides: Partial<Row>): Row {
  return {
    id: "ev-1",
    userId: "user-1",
    title: "Rent",
    description: null,
    location: null,
    startTime: new Date("2027-06-01T00:00:00Z"),
    endTime: new Date("2027-06-02T00:00:00Z"),
    allDay: true,
    googleId: "g-1",
    provider: "GOOGLE",
    sourceAccountId: null,
    calendarId: "primary",
    ...overrides,
  };
}

async function patch(payload: Record<string, unknown>) {
  const app = await buildApp();
  const res = await app.inject({
    method: "PATCH",
    url: "/api/calendar/ev-1",
    headers: auth(),
    payload,
  });
  await app.close();
  return res;
}

const stored = () => {
  const r = events.get("ev-1") as Row;
  return [(r.startTime as Date).toISOString(), (r.endTime as Date).toISOString()];
};

beforeEach(() => {
  events.clear();
  googleUpdate.mockClear();
  eventUpdate.mockClear();
});

describe("PATCH /api/calendar/:id keeps all-day rows on D1 (LA user)", () => {
  it("stores a full-ISO all-day move as UTC midnight of its local dates", async () => {
    events.set("ev-1", row({}));
    // LA local midnight of Jun 3 → Jun 4.
    const res = await patch({
      allDay: true,
      startTime: "2027-06-03T07:00:00.000Z",
      endTime: "2027-06-04T07:00:00.000Z",
    });
    expect(res.statusCode).toBe(200);
    expect(stored()).toEqual(["2027-06-03T00:00:00.000Z", "2027-06-04T00:00:00.000Z"]);
    const sent = googleUpdate.mock.calls[0]?.[2] as Record<string, unknown>;
    expect(sent).toMatchObject({
      startTime: "2027-06-03T00:00:00.000Z",
      endTime: "2027-06-04T00:00:00.000Z",
      allDay: true,
    });
  });

  it("stores date-only values as is", async () => {
    events.set("ev-1", row({}));
    await patch({ startTime: "2027-06-05", endTime: "2027-06-07" });
    expect(stored()).toEqual(["2027-06-05T00:00:00.000Z", "2027-06-07T00:00:00.000Z"]);
  });

  it("reads an echoed UTC-midnight value as its D1 date, not the day before in LA", async () => {
    events.set("ev-1", row({}));
    await patch({
      title: "Rent due",
      startTime: "2027-06-01T00:00:00.000Z",
      endTime: "2027-06-02T00:00:00.000Z",
    });
    expect(stored()).toEqual(["2027-06-01T00:00:00.000Z", "2027-06-02T00:00:00.000Z"]);
  });

  it("moves only the start of a stored all-day row and keeps a valid end", async () => {
    events.set("ev-1", row({ endTime: new Date("2027-06-04T00:00:00Z") }));
    await patch({ startTime: "2027-06-02" });
    expect(stored()).toEqual(["2027-06-02T00:00:00.000Z", "2027-06-04T00:00:00.000Z"]);
  });

  it("turns a timed event all-day on its local date", async () => {
    // 10:00–11:00 on Jan 12 in LA.
    events.set(
      "ev-1",
      row({
        allDay: false,
        startTime: new Date("2027-01-12T18:00:00Z"),
        endTime: new Date("2027-01-12T19:00:00Z"),
      }),
    );
    await patch({ allDay: true });
    expect(stored()).toEqual(["2027-01-12T00:00:00.000Z", "2027-01-13T00:00:00.000Z"]);
    expect(events.get("ev-1")?.allDay).toBe(true);
  });

  it("leaves a timed edit's instants alone", async () => {
    events.set(
      "ev-1",
      row({
        allDay: false,
        startTime: new Date("2027-01-12T18:00:00Z"),
        endTime: new Date("2027-01-12T19:00:00Z"),
      }),
    );
    await patch({ startTime: "2027-01-12T20:00:00.000Z", endTime: "2027-01-12T21:00:00.000Z" });
    expect(stored()).toEqual(["2027-01-12T20:00:00.000Z", "2027-01-12T21:00:00.000Z"]);
  });

  it("touches no time on a title-only edit of an all-day row", async () => {
    events.set("ev-1", row({}));
    await patch({ title: "Rent (paid)" });
    const data = eventUpdate.mock.calls[0]?.[0].data as Record<string, unknown>;
    expect(data).toEqual({ title: "Rent (paid)" });
  });
});
