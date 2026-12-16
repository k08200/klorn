/**
 * The Schedule panel (SCHEDULING_PANEL): GET /api/email/:id/scheduling reads
 * the times a mail proposes and checks them against the user's calendar and the
 * sender's free/busy — through the mail's own inbox account when it is linked.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";
import { readProposedTimes } from "../routes/email-scheduling.js";

type Row = Record<string, unknown>;
const emails: Row[] = [];
const inboxes: Row[] = [];
const linkedCalendars: Row[] = [];
const conflicts: Array<{ start: Date; end: Date; title: string }> = [];

const primaryBusy = vi.fn(async (_u: string, emails: string[]) =>
  emails.map((email) => ({ email, blocks: null as Array<{ start: string; end: string }> | null })),
);
vi.mock("../pim/calendar.js", () => ({
  getAttendeeBusyByMember: (...a: unknown[]) => primaryBusy(...(a as [string, string[]])),
}));
const linkedFreeBusy = vi.fn(async (emails: readonly string[]) =>
  emails.map((email) => ({
    email,
    blocks: [{ start: "2026-12-22T06:00:00.000Z", end: "2026-12-22T07:00:00.000Z" }],
    anyBusy: true,
  })),
);
const primarySession = {
  listCalendars: vi.fn(async () => [
    {
      id: "work@corp.com",
      name: "Work",
      color: null,
      foregroundColor: null,
      primary: false,
      timeZone: null,
      writable: true,
    },
  ]),
};
vi.mock("../pim/calendar-providers/dispatch.js", () => ({
  connectPrimaryCalendar: vi.fn(async () => primarySession),
  listLinkedCalendarAccounts: vi.fn(async (userId: string) =>
    linkedCalendars.filter((c) => c.userId === userId),
  ),
  calendarActionsForProvider: vi.fn(() => ({
    connect: async () => ({ peopleFreeBusy: (e: readonly string[]) => linkedFreeBusy(e) }),
  })),
}));
vi.mock("../pim/calendar-read.js", () => ({
  readOverlappingTimedEvents: vi.fn(async (_u: string, w: { start: Date; end: Date }) =>
    conflicts
      .filter((c) => c.start < w.end && w.start < c.end)
      .map((c, i) => ({ id: `c${i}`, title: c.title, startTime: c.start, endTime: c.end })),
  ),
}));
vi.mock("../db.js", () => {
  const prisma = {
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
    linkedInboxAccount: {
      findFirst: vi.fn(
        async ({ where }: { where: { id: string; userId: string } }) =>
          inboxes.find((i) => i.id === where.id && i.userId === where.userId) ?? null,
      ),
    },
    linkedCalendarAccount: {
      findFirst: vi.fn(
        async ({ where }: { where: { userId: string; email: { equals: string } } }) =>
          linkedCalendars.find(
            (c) =>
              c.userId === where.userId &&
              String(c.email).toLowerCase() === where.email.equals.toLowerCase(),
          ) ?? null,
      ),
    },
    automationConfig: { findUnique: vi.fn(async () => ({ timezone: "Asia/Seoul" })) },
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
  const { emailSchedulingRoutes } = await import("../routes/email-scheduling.js");
  const app = Fastify();
  await app.register(emailSchedulingRoutes, { prefix: "/api/email" });
  return app;
}

const MAIL = {
  subject: "Meeting next week",
  body: "Hi! Could we meet on December 22 at 3pm? If not, December 23 at 10am works too.",
  receivedAt: new Date("2026-12-15T01:00:00Z"),
};

beforeEach(() => {
  vi.stubEnv("SCHEDULING_PANEL", "true");
  emails.length = 0;
  inboxes.length = 0;
  linkedCalendars.length = 0;
  conflicts.length = 0;
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

describe("readProposedTimes (pure)", () => {
  it("reads every proposed time with the sentence it came from", () => {
    const { times } = readProposedTimes(MAIL, "Asia/Seoul", 60);
    expect(times.map((t) => [t.date, t.time])).toEqual([
      ["2026-12-22", "15:00"],
      ["2026-12-23", "10:00"],
    ]);
    expect(times[0].start.toISOString()).toBe("2026-12-22T06:00:00.000Z");
    expect(times[0].end.toISOString()).toBe("2026-12-22T07:00:00.000Z");
    expect(times[0].quote).toContain("December 22 at 3pm");
  });

  it("lists wording without a clock time as unresolved, never guessed", () => {
    const { times, unresolved } = readProposedTimes(
      { ...MAIL, body: "Are you free on December 22?" },
      "Asia/Seoul",
      60,
    );
    expect(times).toEqual([]);
    expect(unresolved[0]).toMatchObject({ question: "time" });
  });
});

describe("GET /api/email/:id/scheduling", () => {
  it("answers the default 404 while SCHEDULING_PANEL is off, even unauthenticated", async () => {
    vi.stubEnv("SCHEDULING_PANEL", "");
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/email/em-1/scheduling" });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe("Route GET:/api/email/em-1/scheduling not found");
    await app.close();
  });

  it("404s another user's mail", async () => {
    emails.push({ id: "em-x", userId: "user-2", ...MAIL, from: "a@b.com", fromAddress: "a@b.com" });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/em-x/scheduling",
      headers: auth,
    });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("checks each proposed time against my calendar; an unseen sender is unknown", async () => {
    emails.push({
      id: "em-1",
      gmailId: "gm-1",
      userId: "user-1",
      ...MAIL,
      from: "Ana <ana@corp.com>",
      fromAddress: "ana@corp.com",
      linkedInboxAccountId: null,
    });
    conflicts.push({
      start: new Date("2026-12-23T01:00:00Z"),
      end: new Date("2026-12-23T01:30:00Z"),
      title: "Standup",
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/gm-1/scheduling",
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      emailId: "em-1",
      inboxAccount: "primary",
      timeZone: "Asia/Seoul",
      durationMin: 60,
      senderEmail: "ana@corp.com",
      defaultRef: { account: "primary", calendarId: "primary" },
      calendarFallback: false,
    });
    expect(body.slots).toHaveLength(2);
    expect(body.slots[0]).toMatchObject({
      start: "2026-12-22T06:00:00.000Z",
      mine: { status: "free", conflicts: [] },
      sender: { status: "unknown" },
    });
    expect(body.slots[1].mine.status).toBe("conflict");
    expect(body.slots[1].mine.conflicts[0].title).toBe("Standup");
    // The primary login was asked about the sender (primary inbox).
    expect(primaryBusy).toHaveBeenCalledWith(
      "user-1",
      ["ana@corp.com"],
      expect.any(String),
      expect.any(String),
    );
    await app.close();
  });

  it("threads a linked inbox through: its calendar account answers the sender's free/busy and picks the default calendar", async () => {
    inboxes.push({ id: "ib-1", userId: "user-1", email: "work@corp.com" });
    linkedCalendars.push({
      id: "lc-1",
      userId: "user-1",
      email: "Work@Corp.com",
      provider: "GOOGLE",
      needsReconnect: false,
    });
    emails.push({
      id: "em-2",
      gmailId: "gm-2",
      userId: "user-1",
      ...MAIL,
      from: "ana@corp.com",
      fromAddress: "ana@corp.com",
      linkedInboxAccountId: "ib-1",
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/em-2/scheduling?durationMin=30",
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.inboxAccount).toBe("ib-1");
    expect(body.durationMin).toBe(30);
    expect(linkedFreeBusy).toHaveBeenCalledWith(["ana@corp.com"]);
    expect(primaryBusy).not.toHaveBeenCalled();
    expect(body.slots[0].sender.status).toBe("busy");
    expect(body.slots[1].sender.status).toBe("free");
    expect(body.defaultRef).toEqual({ account: "primary", calendarId: "work@corp.com" });
    expect(body.calendarFallback).toBe(false);
    await app.close();
  });

  it("400s a bad durationMin", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/email/em-1/scheduling?durationMin=1",
      headers: auth,
    });
    expect(res.statusCode).toBe(400);
    await app.close();
  });
});
