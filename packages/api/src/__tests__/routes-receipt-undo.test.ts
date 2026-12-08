/**
 * Undo on the daily receipt really takes the action back, or is not offered
 * (routes/receipt.ts POST /undo/:pendingActionId, agentcore/receipt-undo.ts).
 *
 * Before: /undo wrote a chat message and a NEW PendingAction `undo_<tool>` that
 * nothing could execute (tool-executor answered "Unknown function"), so the
 * user's click reversed nothing. Pinned here: the click runs a dedicated
 * inverse at once (mark_read → unread, create_event → the created event is
 * deleted), once; anything without an inverse is refused and shown as not
 * undoable; another user's id is the not-found 404; no proposal is written.
 */

import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeDb, FakeDbHooks, Row } from "./helpers/fake-db.js";
import { createFakeDb } from "./helpers/fake-db.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown }));
const spies = vi.hoisted(() => ({
  toggleRead: vi.fn(),
  mailActionsFor: vi.fn(),
  deleteEvent: vi.fn(),
  deleteAttention: vi.fn(async () => {}),
}));

vi.mock("../db.js", async () => {
  const { fakePrismaClient } = await import("./helpers/fake-db.js");
  const prisma = fakePrismaClient(() => dbHolder.current as FakeDb);
  return { prisma, db: prisma };
});
vi.mock("../auth.js", () => ({
  // mail/gmail.js (loaded for its 404/410 check) derives keys from it at import.
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: vi.fn(async () => {}),
  getUserId: vi.fn(
    (request: { headers: Record<string, string | undefined> }) =>
      request.headers["x-test-user"] ?? "user-1",
  ),
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: vi.fn(async () => {}),
  requireEntitled: vi.fn(async () => {}),
}));
vi.mock("../mail/providers/dispatch.js", () => ({
  mailActionsFor: (...args: unknown[]) => spies.mailActionsFor(...args),
}));
vi.mock("../pim/calendar.js", () => ({
  deleteEvent: (...args: unknown[]) => spies.deleteEvent(...args),
}));
vi.mock("../judge/attention-mirror.js", () => ({
  deleteAttentionForCalendarEvents: (...args: unknown[]) => spies.deleteAttention(...args),
}));
vi.mock("../user-timezone.js", () => ({ getUserTimeZone: vi.fn(async () => "UTC") }));

import { receiptRoutes } from "../routes/receipt.js";

const NOON = new Date("2026-12-08T12:00:00.000Z");
const EXECUTED_AT = new Date("2026-12-08T09:30:00.000Z");

function action(id: string, toolName: string, over: Row = {}): Row {
  return {
    id,
    conversationId: "conv-1",
    messageId: `msg-${id}`,
    userId: "user-1",
    status: "EXECUTED",
    toolName,
    toolArgs: {},
    reasoning: `Did ${toolName}`,
    result: null,
    createdAt: EXECUTED_AT,
    updatedAt: EXECUTED_AT,
    ...over,
  };
}

function outbox(pendingActionId: string, toolName: string, result: unknown, over: Row = {}): Row {
  return {
    id: `ob-${pendingActionId}`,
    pendingActionId,
    userId: "user-1",
    conversationId: "conv-1",
    toolName,
    toolArgs: {},
    idempotencyKey: `key-${pendingActionId}`,
    status: "COMPLETED",
    attempts: 1,
    result: JSON.stringify(result),
    ...over,
  };
}

const MARK_READ = action("pa-read", "mark_read", { toolArgs: { email_id: "em-1" } });
// The forward mark_read records that the mail was unread before (tool-executor.ts).
const MARK_READ_DONE = outbox("pa-read", "mark_read", { success: true, wasUnread: true });
const EMAIL = { id: "em-1", userId: "user-1", gmailId: "g-1", linkedInboxAccountId: null };
const CREATE_EVENT = action("pa-event", "create_event", {
  toolArgs: {
    summary: "Sync",
    start_time: "2026-12-09T10:00:00Z",
    end_time: "2026-12-09T11:00:00Z",
  },
});
const CREATE_EVENT_DONE = outbox("pa-event", "create_event", {
  success: true,
  eventId: "gev-1",
  htmlLink: "https://calendar.google.com/x",
});
const LOCAL_EVENT = {
  id: "ce-1",
  userId: "user-1",
  googleId: "gev-1",
  sourceAccountId: null,
  title: "Sync",
  startTime: new Date("2026-12-09T10:00:00Z"),
  endTime: new Date("2026-12-09T11:00:00Z"),
};

let db: FakeDb;
let app: FastifyInstance;

function seed(tables: Record<string, Row[]>, hooks: FakeDbHooks = {}): void {
  db = createFakeDb(
    {
      pendingAction: [],
      actionOutbox: [],
      emailMessage: [],
      calendarEvent: [],
      message: [],
      attentionItem: [],
      pushDeliveryLog: [],
      emailProcessingLog: [],
      ...tables,
    },
    hooks,
  );
  dbHolder.current = db;
}

function undo(id: string, user = "user-1") {
  return app.inject({
    method: "POST",
    url: `/api/inbox/receipt/undo/${id}`,
    headers: { "x-test-user": user },
  });
}

const row = (id: string) => db.tables.pendingAction.find((r) => r.id === id) as Row;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
  spies.toggleRead.mockReset().mockResolvedValue({ success: true });
  spies.mailActionsFor.mockReset().mockResolvedValue({ toggleRead: spies.toggleRead });
  spies.deleteEvent.mockReset().mockResolvedValue({ success: true });
  spies.deleteAttention.mockClear();
  app = Fastify();
  await app.register(receiptRoutes, { prefix: "/api/inbox/receipt" });
});

afterEach(async () => {
  await app.close();
  vi.useRealTimers();
});

describe("POST /api/inbox/receipt/undo/:id — a real reversal", () => {
  it("takes back mark_read: the same mail goes unread at the provider and in Klorn", async () => {
    seed({
      pendingAction: [MARK_READ],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });

    const res = await undo("pa-read");

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, code: "UNDONE" });
    expect(spies.mailActionsFor).toHaveBeenCalledWith("user-1", null);
    expect(spies.toggleRead).toHaveBeenCalledWith("user-1", "g-1", false, null);
    expect(db.tables.emailMessage[0].isRead).toBe(false);
    expect(row("pa-read").undoneAt).toEqual(NOON);
    expect(row("pa-read").undoClaimedAt).toBeNull();
    // The receipt dates the action by updatedAt: an undo must not move it.
    expect(row("pa-read").updatedAt).toEqual(EXECUTED_AT);
  });

  it("takes back mark_read in the linked inbox the mail came from", async () => {
    seed({
      pendingAction: [MARK_READ],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true, linkedInboxAccountId: "li-2" }],
    });

    const res = await undo("pa-read");

    expect(res.statusCode).toBe(200);
    expect(spies.mailActionsFor).toHaveBeenCalledWith("user-1", "li-2");
    expect(spies.toggleRead).toHaveBeenCalledWith("user-1", "g-1", false, "li-2");
  });

  it("takes back create_event: the event Klorn created leaves Google and Klorn", async () => {
    seed({
      pendingAction: [CREATE_EVENT],
      actionOutbox: [CREATE_EVENT_DONE],
      calendarEvent: [
        LOCAL_EVENT,
        // Another user's row with the same Google id is never touched.
        { ...LOCAL_EVENT, id: "ce-other", userId: "user-2" },
      ],
    });

    const res = await undo("pa-event");

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, code: "UNDONE" });
    expect(spies.deleteEvent).toHaveBeenCalledWith("user-1", "gev-1");
    expect(db.tables.calendarEvent.map((e) => e.id)).toEqual(["ce-other"]);
    expect(spies.deleteAttention).toHaveBeenCalledWith(["ce-1"], "user-1");
    expect(row("pa-event").undoneAt).toEqual(NOON);
  });

  it("treats an event already gone at Google (410) as taken back", async () => {
    seed({
      pendingAction: [CREATE_EVENT],
      actionOutbox: [CREATE_EVENT_DONE],
      calendarEvent: [LOCAL_EVENT],
    });
    spies.deleteEvent.mockRejectedValue(Object.assign(new Error("gone"), { code: 410 }));

    const res = await undo("pa-event");

    expect(res.statusCode).toBe(200);
    expect(res.json().code).toBe("UNDONE");
    expect(db.tables.calendarEvent).toEqual([]);
  });

  it("writes no chat message and no new proposal", async () => {
    seed({
      pendingAction: [MARK_READ],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });

    await undo("pa-read");

    expect(db.writes.message ?? []).toEqual([]);
    expect((db.writes.pendingAction ?? []).filter((w) => w.op !== "updateMany")).toEqual([]);
    expect(db.tables.pendingAction).toHaveLength(1);
  });
});

describe("POST /api/inbox/receipt/undo/:id — once only", () => {
  it("answers a second click as already undone without running the inverse again", async () => {
    seed({
      pendingAction: [MARK_READ],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });

    const first = await undo("pa-read");
    const second = await undo("pa-read");

    expect(first.json().code).toBe("UNDONE");
    expect(second.statusCode).toBe(200);
    expect(second.json()).toMatchObject({ ok: true, code: "ALREADY_UNDONE" });
    expect(spies.toggleRead).toHaveBeenCalledTimes(1);
  });

  it("refuses while another undo holds a fresh claim", async () => {
    seed({
      pendingAction: [{ ...MARK_READ, undoClaimedAt: new Date(NOON.getTime() - 10_000) }],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });

    const res = await undo("pa-read");

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ ok: false, code: "UNDO_RUNNING" });
    expect(spies.toggleRead).not.toHaveBeenCalled();
  });

  it("takes over a claim left by a run that died", async () => {
    seed({
      pendingAction: [{ ...MARK_READ, undoClaimedAt: new Date(NOON.getTime() - 10 * 60_000) }],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });

    const res = await undo("pa-read");

    expect(res.statusCode).toBe(200);
    expect(res.json().code).toBe("UNDONE");
  });

  it("gives the claim back when the provider fails, so a retry runs", async () => {
    seed({
      pendingAction: [MARK_READ],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });
    spies.toggleRead.mockResolvedValueOnce({ error: "Gmail not connected" });

    const failed = await undo("pa-read");

    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ ok: false, code: "UNDO_FAILED" });
    expect(row("pa-read").undoneAt).toBeNull();
    expect(row("pa-read").undoClaimedAt).toBeNull();
    expect(db.tables.emailMessage[0].isRead).toBe(true);

    const retried = await undo("pa-read");
    expect(retried.json().code).toBe("UNDONE");
  });

  it("answers a thrown provider error as UNDO_FAILED without its text", async () => {
    seed({
      pendingAction: [CREATE_EVENT],
      actionOutbox: [CREATE_EVENT_DONE],
      calendarEvent: [LOCAL_EVENT],
    });
    spies.deleteEvent.mockRejectedValue(new Error("quota exceeded for alice@example.com"));

    const res = await undo("pa-event");

    expect(res.statusCode).toBe(502);
    expect(res.json().code).toBe("UNDO_FAILED");
    expect(res.body).not.toContain("alice@example.com");
    expect(db.tables.calendarEvent).toHaveLength(1);
    expect(row("pa-event").undoClaimedAt).toBeNull();
  });
});

describe("POST /api/inbox/receipt/undo/:id — edges", () => {
  it("still answers UNDONE when recording the undo fails after the reversal ran", async () => {
    let pendingActionWrites = 0;
    seed(
      {
        pendingAction: [MARK_READ],
        actionOutbox: [MARK_READ_DONE],
        emailMessage: [{ ...EMAIL, isRead: true }],
      },
      {
        beforeUpdateMany: (model) => {
          // The claim goes through; the settle after the reversal fails.
          if (model === "pendingAction" && ++pendingActionWrites === 2) {
            throw new Error("db down");
          }
        },
      },
    );

    const res = await undo("pa-read");

    expect(res.statusCode).toBe(200);
    expect(res.json().code).toBe("UNDONE");
    expect(db.tables.emailMessage[0].isRead).toBe(false);
  });

  it("refuses as NOT_UNDOABLE, not a retry loop, when the provider no longer supports it", async () => {
    seed({
      pendingAction: [MARK_READ],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });
    spies.toggleRead.mockResolvedValue({ unsupported: true, error: "Not supported" });

    const res = await undo("pa-read");

    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe("NOT_UNDOABLE");
    expect(row("pa-read").undoClaimedAt).toBeNull();
    expect(row("pa-read").undoneAt).toBeNull();
    expect(db.tables.emailMessage[0].isRead).toBe(true);
  });
});

describe("POST /api/inbox/receipt/undo/:id — not offered", () => {
  it.each([
    ["a sent mail", action("pa-x", "send_email"), outbox("pa-x", "send_email", { success: true })],
    [
      "a deleted event",
      action("pa-x", "delete_event"),
      outbox("pa-x", "delete_event", { success: true }),
    ],
    ["a memory write", action("pa-x", "remember"), outbox("pa-x", "remember", { success: true })],
    ["a saved skill", action("pa-x", "record_skill"), outbox("pa-x", "record_skill", { ok: true })],
    [
      "an old undo_ proposal",
      action("pa-x", "undo_create_event"),
      outbox("pa-x", "undo_create_event", { success: true, eventId: "gev-1" }),
    ],
    [
      "a create_event that created nothing (duplicate)",
      action("pa-x", "create_event"),
      outbox("pa-x", "create_event", { skipped: true, existingEventId: "ce-9" }),
    ],
    [
      "a mark_read still queued",
      action("pa-x", "mark_read", { toolArgs: { email_id: "em-1" } }),
      outbox("pa-x", "mark_read", null, { status: "QUEUED", result: null }),
    ],
    [
      "a mark_read of a mail that was already read",
      action("pa-x", "mark_read", { toolArgs: { email_id: "em-1" } }),
      outbox("pa-x", "mark_read", { success: true, wasUnread: false }),
    ],
    [
      "a mark_read from before its earlier state was recorded",
      action("pa-x", "mark_read", { toolArgs: { email_id: "em-1" } }),
      outbox("pa-x", "mark_read", { success: true }),
    ],
    [
      "a mark_read the provider could not do",
      action("pa-x", "mark_read", { toolArgs: { email_id: "em-1" } }),
      outbox("pa-x", "mark_read", { unsupported: true, error: "Not supported" }),
    ],
  ])("refuses %s as NOT_UNDOABLE and runs nothing", async (_name, pa, ob) => {
    seed({ pendingAction: [pa], actionOutbox: [ob], calendarEvent: [LOCAL_EVENT] });

    const res = await undo("pa-x");

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ ok: false, code: "NOT_UNDOABLE" });
    expect(spies.toggleRead).not.toHaveBeenCalled();
    expect(spies.deleteEvent).not.toHaveBeenCalled();
    expect(row("pa-x").undoClaimedAt ?? null).toBeNull();
    expect(db.tables.calendarEvent).toHaveLength(1);
  });

  it("answers another user's action exactly like a missing one: 404", async () => {
    seed({
      pendingAction: [MARK_READ],
      actionOutbox: [MARK_READ_DONE],
      emailMessage: [{ ...EMAIL, isRead: true }],
    });

    const foreign = await undo("pa-read", "user-2");
    const missing = await undo("no-such-id", "user-2");

    expect(foreign.statusCode).toBe(404);
    expect(foreign.json()).toEqual(missing.json());
    expect(foreign.json()).toMatchObject({ ok: false, code: "NOT_FOUND" });
    expect(spies.toggleRead).not.toHaveBeenCalled();
    expect(row("pa-read").undoClaimedAt ?? null).toBeNull();
  });

  it("answers an action that never ran (not EXECUTED) as not found", async () => {
    seed({ pendingAction: [{ ...MARK_READ, status: "FAILED" }], actionOutbox: [] });

    const res = await undo("pa-read");

    expect(res.statusCode).toBe(404);
  });
});

describe("GET /api/inbox/receipt/today — which items offer Undo", () => {
  it("marks each auto-handled item available, undone or unavailable", async () => {
    seed({
      pendingAction: [
        MARK_READ,
        { ...CREATE_EVENT, undoneAt: new Date("2026-12-08T10:00:00Z") },
        action("pa-send", "send_email"),
        action("pa-queued", "mark_read", { toolArgs: { email_id: "em-1" } }),
      ],
      actionOutbox: [
        MARK_READ_DONE,
        CREATE_EVENT_DONE,
        outbox("pa-send", "send_email", { success: true, messageId: "m-1" }),
        outbox("pa-queued", "mark_read", null, { status: "QUEUED", result: null }),
      ],
    });

    const res = await app.inject({ method: "GET", url: "/api/inbox/receipt/today" });

    expect(res.statusCode).toBe(200);
    const auto = (res.json() as { auto: Array<{ id: string; undo?: string }> }).auto;
    expect(Object.fromEntries(auto.map((i) => [i.id, i.undo]))).toEqual({
      "pa-read": "available",
      "pa-event": "undone",
      "pa-send": "unavailable",
      "pa-queued": "unavailable",
    });
  });
});
