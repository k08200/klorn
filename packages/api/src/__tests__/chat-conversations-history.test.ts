import Fastify from "fastify";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

// Conversation history (A5) and question context (A7):
// - GET /conversations: search (titles + message text), keyset paging, pinned
//   filter — read-only and additive, unflagged; the default call is unchanged;
// - PATCH / DELETE /conversations/:id behind CHAT_PANEL_V2, owner-scoped;
// - the automatic title is the first 60 characters of the first question;
// - context: emailIds (≤ 20), threadId, eventId, briefing; emailId still works.

const runChatTurn = vi.fn(async (_opts: Record<string, unknown>) => ({
  reply: "ok",
  eventDraft: null,
}));
vi.mock("../agentcore/chat-engine.js", () => ({
  runChatTurn: (opts: Record<string, unknown>) => runChatTurn(opts),
}));
vi.mock("../agentcore/chat-mail-send.js", () => ({ persistSendProposals: vi.fn(async () => []) }));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: vi.fn(async () => {}),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../mail/thread-brief.js", () => ({
  cachedThreadBrief: vi.fn(async () => null),
  threadBriefFacts: vi.fn(() => null),
}));

const db = vi.hoisted(() => ({
  conversationFindMany: vi.fn(),
  conversationFindFirst: vi.fn(),
  conversationUpdate: vi.fn(),
  conversationUpdateMany: vi.fn(),
  conversationDeleteMany: vi.fn(),
  pendingActionFindMany: vi.fn(),
  attentionDeleteMany: vi.fn(),
  transaction: vi.fn(),
  messageCreate: vi.fn(),
  emailFindFirst: vi.fn(),
  emailFindMany: vi.fn(),
  eventFindFirst: vi.fn(),
}));

vi.mock("../db.js", () => {
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ id: "user-1", sessionsInvalidatedAt: null })) },
    device: { findUnique: vi.fn(async () => ({ id: "d1" })), update: vi.fn(async () => ({})) },
    conversation: {
      findMany: db.conversationFindMany,
      findFirst: db.conversationFindFirst,
      update: db.conversationUpdate,
      updateMany: db.conversationUpdateMany,
      deleteMany: db.conversationDeleteMany,
    },
    pendingAction: { findMany: db.pendingActionFindMany },
    attentionItem: { deleteMany: db.attentionDeleteMany },
    message: { findMany: vi.fn(async () => []), create: db.messageCreate },
    emailMessage: { findFirst: db.emailFindFirst, findMany: db.emailFindMany },
    calendarEvent: { findFirst: db.eventFindFirst },
    $transaction: db.transaction,
  };
  return { prisma, db: prisma };
});

import { AUTO_TITLE_MAX_CHARS, autoTitle } from "../agentcore/chat-title.js";
import { beginTurn, resetTurnsForTest } from "../agentcore/chat-turn-events.js";

const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
const auth = () => ({ authorization: `Bearer ${TOKEN}` });

// Cold-importing the route pulls in most of the api; under load that alone can
// pass the 60 s test timeout, so the first test would fail for no reason of
// its own. Pay it once here with room to spare.
beforeAll(async () => {
  await import("../routes/chat-conversations.js");
}, 180_000);

async function buildApp() {
  const { chatConversationRoutes } = await import("../routes/chat-conversations.js");
  const app = Fastify();
  await app.register(chatConversationRoutes, { prefix: "/api/chat" });
  return app;
}

function convRow(i: number) {
  return {
    id: `conv-${String(i).padStart(3, "0")}`,
    title: `Chat ${i}`,
    pinned: false,
    updatedAt: new Date(Date.UTC(2026, 11, 15, 0, 0, 0) - i * 60_000),
  };
}

beforeEach(() => {
  resetTurnsForTest();
  for (const fn of Object.values(db)) fn.mockReset();
  db.conversationFindMany.mockResolvedValue([]);
  db.conversationFindFirst.mockImplementation(
    async (args: { where: { id: string; userId: string } }) =>
      args.where.userId === "user-1" && args.where.id.startsWith("conv")
        ? {
            id: args.where.id,
            userId: "user-1",
            title: null,
            pinned: false,
            updatedAt: new Date(0),
          }
        : null,
  );
  db.conversationUpdate.mockResolvedValue({});
  db.conversationUpdateMany.mockImplementation(
    async (args: { where: { id: string; userId: string } }) => ({
      count: args.where.userId === "user-1" && args.where.id.startsWith("conv") ? 1 : 0,
    }),
  );
  db.conversationDeleteMany.mockResolvedValue({ count: 1 });
  db.pendingActionFindMany.mockResolvedValue([{ id: "pa-1" }, { id: "pa-2" }]);
  db.attentionDeleteMany.mockResolvedValue({ count: 2 });
  db.transaction.mockImplementation(async (ops: unknown[]) => Promise.all(ops));
  db.messageCreate.mockResolvedValue({ id: "m1" });
  db.emailFindFirst.mockResolvedValue(null);
  db.emailFindMany.mockResolvedValue([]);
  db.eventFindFirst.mockResolvedValue(null);
  runChatTurn.mockClear();
  delete process.env.CHAT_PANEL_V2;
  delete process.env.ROLLOUT_COHORT_USER_IDS;
});

describe("autoTitle", () => {
  it("is the first 60 characters of the first question, whitespace collapsed", () => {
    expect(autoTitle("  what did\n\nAna   say? ")).toBe("what did Ana say?");
    const long = "x".repeat(100);
    expect(autoTitle(long)).toHaveLength(AUTO_TITLE_MAX_CHARS);
  });

  it("never splits an emoji or a Hangul syllable", () => {
    const title = autoTitle(`${"가".repeat(59)}😀😀`);
    expect(Array.from(title)).toHaveLength(60);
    expect(title.endsWith("😀")).toBe(true);
  });
});

describe("GET /conversations", () => {
  it("keeps the default call: the caller's chat conversations, newest first, plus pinned and nextCursor", async () => {
    db.conversationFindMany.mockResolvedValueOnce([convRow(1), convRow(2)]);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/chat/conversations",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      conversations: [
        {
          id: "conv-001",
          title: "Chat 1",
          pinned: false,
          updatedAt: convRow(1).updatedAt.toISOString(),
        },
        {
          id: "conv-002",
          title: "Chat 2",
          pinned: false,
          updatedAt: convRow(2).updatedAt.toISOString(),
        },
      ],
      nextCursor: null,
    });
    const args = db.conversationFindMany.mock.calls[0]?.[0];
    expect(args.where).toEqual({ userId: "user-1", source: "chat" });
    expect(args.orderBy).toEqual([{ updatedAt: "desc" }, { id: "desc" }]);
    await app.close();
  });

  it("matches % and _ in the query literally", async () => {
    const app = await buildApp();
    await app.inject({
      method: "GET",
      url: "/api/chat/conversations?q=50%25_off",
      headers: auth(),
    });
    const where = db.conversationFindMany.mock.calls[0]?.[0].where;
    expect(where.AND[0].OR[0]).toEqual({ title: { contains: "50\\%\\_off", mode: "insensitive" } });
    await app.close();
  });

  it("searches titles and USER/ASSISTANT message text, case-insensitively", async () => {
    const app = await buildApp();
    await app.inject({
      method: "GET",
      url: "/api/chat/conversations?q=%20invoice%20",
      headers: auth(),
    });
    const where = db.conversationFindMany.mock.calls[0]?.[0].where;
    expect(where.userId).toBe("user-1");
    expect(where.AND).toEqual([
      {
        OR: [
          { title: { contains: "invoice", mode: "insensitive" } },
          {
            messages: {
              some: {
                role: { in: ["USER", "ASSISTANT"] },
                content: { contains: "invoice", mode: "insensitive" },
              },
            },
          },
        ],
      },
    ]);
    await app.close();
  });

  it("pages with a keyset cursor that round-trips", async () => {
    const rows = Array.from({ length: 31 }, (_, i) => convRow(i));
    db.conversationFindMany.mockResolvedValueOnce(rows);
    const app = await buildApp();
    const first = await app.inject({
      method: "GET",
      url: "/api/chat/conversations",
      headers: auth(),
    });
    const body = first.json() as { conversations: unknown[]; nextCursor: string };
    expect(body.conversations).toHaveLength(30);
    expect(body.nextCursor).toEqual(expect.any(String));

    await app.inject({
      method: "GET",
      url: `/api/chat/conversations?cursor=${encodeURIComponent(body.nextCursor)}`,
      headers: auth(),
    });
    const last = rows[29];
    expect(db.conversationFindMany.mock.calls[1]?.[0].where.AND).toEqual([
      {
        OR: [
          { updatedAt: { lt: last?.updatedAt } },
          { updatedAt: last?.updatedAt, id: { lt: last?.id } },
        ],
      },
    ]);
    await app.close();
  });

  it("filters to pinned conversations with pinned=true", async () => {
    const app = await buildApp();
    await app.inject({
      method: "GET",
      url: "/api/chat/conversations?pinned=true",
      headers: auth(),
    });
    expect(db.conversationFindMany.mock.calls[0]?.[0].where).toMatchObject({ pinned: true });
    await app.close();
  });

  it("rejects a bad cursor and an overlong query", async () => {
    const app = await buildApp();
    const bad = await app.inject({
      method: "GET",
      url: "/api/chat/conversations?cursor=not-a-cursor",
      headers: auth(),
    });
    expect(bad.statusCode).toBe(400);
    const long = await app.inject({
      method: "GET",
      url: `/api/chat/conversations?q=${"a".repeat(201)}`,
      headers: auth(),
    });
    expect(long.statusCode).toBe(400);
    expect(db.conversationFindMany).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("PATCH /conversations/:id (CHAT_PANEL_V2)", () => {
  it("is 404 while the flag is closed", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/chat/conversations/conv-1",
      headers: auth(),
      payload: { pinned: true },
    });
    expect(res.statusCode).toBe(404);
    expect(db.conversationUpdateMany).not.toHaveBeenCalled();
    await app.close();
  });

  it("renames and pins, scoped to the owner", async () => {
    process.env.CHAT_PANEL_V2 = "true";
    const app = await buildApp();
    const res = await app.inject({
      method: "PATCH",
      url: "/api/chat/conversations/conv-1",
      headers: auth(),
      payload: { title: "  Q4   invoices ", pinned: true },
    });
    expect(res.statusCode).toBe(200);
    expect(db.conversationUpdateMany).toHaveBeenCalledWith({
      where: { id: "conv-1", userId: "user-1", source: "chat" },
      data: { title: "Q4 invoices", pinned: true },
    });
    expect(res.json()).toMatchObject({ id: "conv-1" });
    await app.close();
  });

  it("clears the title with null", async () => {
    process.env.CHAT_PANEL_V2 = "true";
    const app = await buildApp();
    await app.inject({
      method: "PATCH",
      url: "/api/chat/conversations/conv-1",
      headers: auth(),
      payload: { title: null },
    });
    expect(db.conversationUpdateMany.mock.calls[0]?.[0].data).toEqual({ title: null });
    await app.close();
  });

  it("rejects bad input and answers 404 for another user's conversation", async () => {
    process.env.CHAT_PANEL_V2 = "true";
    const app = await buildApp();
    const cases = [{}, { title: "" }, { title: "x".repeat(121) }, { title: 3 }, { pinned: "yes" }];
    for (const payload of cases) {
      const res = await app.inject({
        method: "PATCH",
        url: "/api/chat/conversations/conv-1",
        headers: auth(),
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    const foreign = await app.inject({
      method: "PATCH",
      url: "/api/chat/conversations/other-1",
      headers: auth(),
      payload: { pinned: true },
    });
    expect(foreign.statusCode).toBe(404);
    await app.close();
  });
});

describe("DELETE /conversations/:id (CHAT_PANEL_V2)", () => {
  it("is 404 while the flag is closed", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "DELETE",
      url: "/api/chat/conversations/conv-1",
      headers: auth(),
    });
    expect(res.statusCode).toBe(404);
    expect(db.conversationDeleteMany).not.toHaveBeenCalled();
    await app.close();
  });

  it("deletes now and for good, with the Approvals rows of its actions", async () => {
    process.env.CHAT_PANEL_V2 = "true";
    const app = await buildApp();
    const res = await app.inject({
      method: "DELETE",
      url: "/api/chat/conversations/conv-1",
      headers: auth(),
    });
    expect(res.statusCode).toBe(204);
    expect(db.attentionDeleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", source: "PENDING_ACTION", sourceId: { in: ["pa-1", "pa-2"] } },
    });
    expect(db.conversationDeleteMany).toHaveBeenCalledWith({
      where: { id: "conv-1", userId: "user-1" },
    });
    expect(db.transaction).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("refuses while a turn is running, and 404s another user's conversation", async () => {
    process.env.CHAT_PANEL_V2 = "true";
    const handle = beginTurn("conv-1", "user-1");
    const app = await buildApp();
    const busy = await app.inject({
      method: "DELETE",
      url: "/api/chat/conversations/conv-1",
      headers: auth(),
    });
    expect(busy.statusCode).toBe(409);
    handle?.finish();
    const foreign = await app.inject({
      method: "DELETE",
      url: "/api/chat/conversations/other-1",
      headers: auth(),
    });
    expect(foreign.statusCode).toBe(404);
    expect(db.conversationDeleteMany).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("automatic title", () => {
  it("names an untitled conversation after its first question", async () => {
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: `What did   Ana say\nabout ${"the invoice ".repeat(10)}` },
    });
    const data = db.conversationUpdate.mock.calls[0]?.[0].data;
    expect(data.title).toBe(autoTitle(`What did Ana say about ${"the invoice ".repeat(10)}`));
    expect(Array.from(data.title as string).length).toBeLessThanOrEqual(60);
    await app.close();
  });

  it("never overwrites an existing (or renamed) title", async () => {
    db.conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "Mine" });
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hello" },
    });
    expect(db.conversationUpdate.mock.calls[0]?.[0].data).not.toHaveProperty("title");
    await app.close();
  });
});

describe("context (A7)", () => {
  async function send(context: unknown) {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "about these", context },
    });
    await app.close();
    return res;
  }

  it("still accepts the single emailId", async () => {
    db.emailFindFirst.mockResolvedValueOnce({
      id: "e1",
      from: "Ana",
      subject: "Invoice",
      summary: null,
      snippet: "pay",
      threadId: "t1",
    });
    const res = await send({ emailId: "e1" });
    expect(res.statusCode).toBe(200);
    const opts = runChatTurn.mock.calls[0]?.[0] as { viewContext: string; mail: unknown };
    expect(opts.viewContext).toContain("- email id: e1");
    expect(opts.mail).toMatchObject({ currentEmailId: "e1" });
  });

  it("describes up to 20 selected mails, owner-scoped, as untrusted data", async () => {
    db.emailFindMany.mockResolvedValueOnce([
      { id: "e1", from: "Ana", subject: "Invoice", receivedAt: new Date("2026-12-10T00:00:00Z") },
      { id: "e2", from: "Bo", subject: "Lunch", receivedAt: new Date("2026-12-09T00:00:00Z") },
    ]);
    const res = await send({ emailIds: ["e1", "e2", "e1"] });
    expect(res.statusCode).toBe(200);
    expect(db.emailFindMany.mock.calls[0]?.[0].where).toEqual({
      userId: "user-1",
      OR: [{ id: { in: ["e1", "e2"] } }, { gmailId: { in: ["e1", "e2"] } }],
    });
    const opts = runChatTurn.mock.calls[0]?.[0] as { viewContext: string; mail: unknown };
    expect(opts.viewContext).toContain("### Selected emails (2)");
    expect(opts.viewContext).toContain('<untrusted_content source="email-subject">Invoice');
    // Several mails: none is "this mail" for a clean-up.
    expect(opts.mail).toMatchObject({ currentEmailId: null });
  });

  it("rejects more than 20 emailIds or a non-string id", async () => {
    const many = await send({ emailIds: Array.from({ length: 21 }, (_, i) => `e${i}`) });
    expect(many.statusCode).toBe(400);
    const wrong = await send({ emailIds: ["e1", 2] });
    expect(wrong.statusCode).toBe(400);
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  it("adds the thread, the event and the briefing", async () => {
    db.emailFindFirst.mockResolvedValueOnce({ id: "e9", subject: "Plan" });
    db.eventFindFirst.mockResolvedValueOnce({
      id: "ev1",
      title: "Board",
      startTime: new Date("2026-12-16T01:00:00Z"),
      endTime: new Date("2026-12-16T02:00:00Z"),
      location: null,
    });
    await send({ threadId: "t1", eventId: "ev1", briefing: true });
    expect(db.emailFindFirst.mock.calls[0]?.[0].where).toEqual({
      userId: "user-1",
      threadId: "t1",
    });
    expect(db.eventFindFirst.mock.calls[0]?.[0].where).toMatchObject({
      userId: "user-1",
      id: "ev1",
    });
    const ctx = (runChatTurn.mock.calls[0]?.[0] as { viewContext: string }).viewContext;
    expect(ctx).toContain("newest email id: e9");
    expect(ctx).toContain("### Calendar event");
    expect(ctx).toContain("generate_briefing");
  });

  it("a failed lookup degrades to no context instead of failing the message", async () => {
    db.eventFindFirst.mockRejectedValueOnce(new Error("db down"));
    const res = await send({ eventId: "ev1" });
    expect(res.statusCode).toBe(200);
    expect((runChatTurn.mock.calls[0]?.[0] as { viewContext: unknown }).viewContext).toBeNull();
  });
});

describe("GET /features (the chat flags a client reads)", () => {
  const FLAGS = [
    "CHAT_PANEL_V2",
    "CHAT_STEPS_ENABLED",
    "CHAT_SOURCES_ENABLED",
    "CHAT_DRAFT_EDIT_ENABLED",
  ] as const;
  const clear = () => {
    for (const flag of FLAGS) delete process.env[flag];
  };

  it("is all false while the flags are off", async () => {
    clear();
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/chat/features", headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ panelV2: false, steps: false, sources: false, draftEdit: false });
  });

  it("reports each flag as the routes read it, per call", async () => {
    clear();
    process.env.CHAT_PANEL_V2 = "true";
    process.env.CHAT_DRAFT_EDIT_ENABLED = "true";
    try {
      const app = await buildApp();
      const res = await app.inject({ method: "GET", url: "/api/chat/features", headers: auth() });
      expect(res.json()).toEqual({ panelV2: true, steps: false, sources: false, draftEdit: true });
    } finally {
      clear();
    }
  });

  it("needs a session", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/chat/features" });
    expect(res.statusCode).toBe(401);
  });
});
