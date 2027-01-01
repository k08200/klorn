import Fastify from "fastify";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

// The chat conversation surface: free-tier accessible (requireAppAccess, not
// requireEntitled), strictly userId-scoped (no IDOR), one LLM turn per POST.

const runChatTurn = vi.fn(async () => ({
  reply: "assistant says hi",
  eventDraft: null as unknown,
}));
vi.mock("../agentcore/chat-engine.js", () => ({
  runChatTurn: (...args: unknown[]) => runChatTurn(...args),
}));

const readerLanguage = vi.hoisted(() => vi.fn());
vi.mock("../notify/request-language.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../notify/request-language.js")>();
  readerLanguage.mockImplementation(original.resolveReaderLanguage);
  return { ...original, resolveReaderLanguage: readerLanguage };
});

const persistSendProposals = vi.fn(async (): Promise<string[]> => []);
vi.mock("../agentcore/chat-mail-send.js", () => ({
  persistSendProposals: (...args: unknown[]) => persistSendProposals(...(args as [])),
}));

const requireAppAccess = vi.fn(async () => {});
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: (...args: unknown[]) => requireAppAccess(...args),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));

const conversationFindMany = vi.fn(async () => []);
const conversationFindFirst = vi.fn(async (): Promise<unknown> => null);
const conversationCreate = vi.fn(async () => ({
  id: "conv-1",
  title: null,
  updatedAt: new Date(),
}));
const conversationUpdate = vi.fn(async () => ({}));
const messageFindMany = vi.fn(async () => [] as unknown[]);
const messageCreate = vi.fn(async () => ({ id: "msg-1" }));
const emailFindFirst = vi.fn(async (): Promise<unknown> => null);

vi.mock("../db.js", () => {
  const prisma = {
    // requireAuth session checks: a valid device row + no global revocation.
    user: {
      findUnique: vi.fn(async () => ({ id: "user-1", sessionsInvalidatedAt: null })),
    },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      update: vi.fn(async () => ({})),
    },
    conversation: {
      findMany: (...a: unknown[]) => conversationFindMany(...a),
      findFirst: (...a: unknown[]) => conversationFindFirst(...a),
      create: (...a: unknown[]) => conversationCreate(...a),
      update: (...a: unknown[]) => conversationUpdate(...a),
    },
    message: {
      findMany: (...a: unknown[]) => messageFindMany(...a),
      create: (...a: unknown[]) => messageCreate(...a),
    },
    emailMessage: {
      findFirst: (...a: unknown[]) => emailFindFirst(...a),
    },
  };
  return { prisma, db: prisma };
});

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

beforeEach(() => {
  runChatTurn.mockClear();
  requireAppAccess.mockClear();
  conversationFindMany.mockClear();
  conversationFindFirst.mockReset();
  conversationFindFirst.mockResolvedValue(null);
  conversationCreate.mockClear();
  conversationUpdate.mockClear();
  messageFindMany.mockClear();
  messageCreate.mockClear();
  emailFindFirst.mockReset();
  emailFindFirst.mockResolvedValue(null);
  persistSendProposals.mockReset();
  persistSendProposals.mockResolvedValue([]);
});

describe("chat conversation routes", () => {
  it("rejects unauthenticated requests with 401", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/chat/conversations" });
    expect(res.statusCode).toBe(401);
    await app.close();
  });

  it("wires requireAppAccess (free tier allowed, hard paywall respected)", async () => {
    const app = await buildApp();
    await app.inject({ method: "GET", url: "/api/chat/conversations", headers: auth() });
    expect(requireAppAccess).toHaveBeenCalled();
    await app.close();
  });

  it("lists only the caller's chat conversations", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/chat/conversations",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(conversationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "user-1", source: "chat" }),
      }),
    );
    await app.close();
  });

  it("creates a chat conversation owned by the caller", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: "conv-1" });
    expect(conversationCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ userId: "user-1", source: "chat" }),
      }),
    );
    await app.close();
  });

  it("404s messages of a conversation the caller does not own (IDOR)", async () => {
    conversationFindFirst.mockResolvedValue(null); // scoped lookup finds nothing
    const app = await buildApp();

    const get = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/other-users-conv/messages",
      headers: auth(),
    });
    expect(get.statusCode).toBe(404);

    const post = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/other-users-conv/messages",
      headers: auth(),
      payload: { text: "hi" },
    });
    expect(post.statusCode).toBe(404);
    expect(runChatTurn).not.toHaveBeenCalled();
    await app.close();
  });

  it("rejects empty or oversized text with 400", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const app = await buildApp();

    for (const payload of [{}, { text: "" }, { text: "   " }, { text: "x".repeat(4001) }]) {
      const res = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(runChatTurn).not.toHaveBeenCalled();
    await app.close();
  });

  it("runs a turn: persists both messages and returns reply + eventDraft", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: null });
    // findMany is called with orderBy createdAt DESC — newest first.
    messageFindMany.mockResolvedValue([
      { role: "ASSISTANT", content: "earlier answer" },
      { role: "USER", content: "earlier question" },
    ]);
    const draft = {
      title: "김대표 미팅",
      startTime: "2026-07-07T15:00:00+09:00",
      endTime: "2026-07-07T16:00:00+09:00",
    };
    runChatTurn.mockResolvedValueOnce({ reply: "카드를 확인해 주세요.", eventDraft: draft });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "내일 3시 김대표 미팅" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ reply: "카드를 확인해 주세요.", eventDraft: draft });

    // history handed to the engine uses lowercase roles
    expect(runChatTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        userText: "내일 3시 김대표 미팅",
        history: [
          { role: "user", content: "earlier question" },
          { role: "assistant", content: "earlier answer" },
        ],
      }),
    );

    // user message + assistant message persisted
    expect(messageCreate).toHaveBeenCalledTimes(2);
    const assistantCall = messageCreate.mock.calls[1]?.[0] as {
      data: { role: string; metadata: Record<string, unknown> };
    };
    expect(assistantCall.data.role).toBe("ASSISTANT");
    expect(assistantCall.data.metadata).toMatchObject({ source: "chat", eventDraft: draft });

    // first message titles the conversation
    expect(conversationUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "conv-1" },
        data: expect.objectContaining({ title: expect.stringContaining("김대표") }),
      }),
    );
    await app.close();
  });

  it("still delivers the reply when persisting the assistant message fails", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    runChatTurn.mockResolvedValueOnce({ reply: "expensive answer", eventDraft: null });
    // user message persists fine, assistant persist blows up (DB blip)
    messageCreate
      .mockResolvedValueOnce({ id: "msg-user" })
      .mockRejectedValueOnce(new Error("db down"));

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hi" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ reply: "expensive answer" });
    await app.close();
  });

  it("passes the open mail to the engine as untrusted view context", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1" });
    emailFindFirst.mockResolvedValue({
      id: "email-1",
      from: "Sarah <sarah@acme.com>",
      subject: "Contract review",
      summary: "Needs sign-off before 17:00",
      snippet: null,
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "이 메일 어떻게 답장하지?", context: { emailId: "email-1" } },
    });

    expect(res.statusCode).toBe(200);
    const turnArgs = runChatTurn.mock.calls[0][0] as { viewContext?: string | null };
    expect(turnArgs.viewContext).toContain("email id: email-1");
    // Mail-derived text is DATA: it must reach the model wrapped.
    expect(turnArgs.viewContext).toContain('<untrusted_content source="email-subject">');
    expect(turnArgs.viewContext).toContain("Needs sign-off before 17:00");
    // Ownership is enforced in the lookup itself, never post-hoc.
    const where = (emailFindFirst.mock.calls[0][0] as { where: { userId: string } }).where;
    expect(where.userId).toBe("user-1");
    await app.close();
  });

  it("degrades to a normal turn for a foreign or missing email id", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1" });
    emailFindFirst.mockResolvedValue(null); // not the caller's mail

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hi", context: { emailId: "someone-elses" } },
    });

    expect(res.statusCode).toBe(200);
    const turnArgs = runChatTurn.mock.calls[0][0] as {
      viewContext?: string | null;
      mail?: { currentEmailId: string | null };
    };
    expect(turnArgs.viewContext).toBeNull();
    // A clean-up proposal can't target a mail the caller doesn't own.
    expect(turnArgs.mail?.currentEmailId).toBeNull();
    await app.close();
  });

  describe("mail clean-up cards (PR6)", () => {
    const planDraft = {
      type: "plan",
      planId: "11111111-1111-4111-8111-111111111111",
      idsHash: "a".repeat(64),
      expiresAt: "2026-12-08T10:15:00.000Z",
      kind: "trash",
      count: 3,
      accounts: ["me@example.com"],
      topSenders: [{ address: "news@shop.example", count: 3 }],
      sample: [],
      undoable: true,
    };

    it("gives the engine the owner-resolved open mail and the conversation", async () => {
      conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1" });
      emailFindFirst.mockResolvedValue({
        id: "email-1",
        from: "a",
        subject: "b",
        summary: null,
        snippet: null,
        threadId: null,
      });

      const app = await buildApp();
      await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        // The client may name the mail by its provider id; the engine gets ours.
        payload: { text: "delete this", context: { emailId: "gmail-abc" } },
      });

      const turnArgs = runChatTurn.mock.calls[0][0] as { mail?: unknown };
      expect(turnArgs.mail).toEqual({
        source: "CHAT",
        currentEmailId: "email-1",
        conversationId: "conv-1",
      });
      await app.close();
    });

    it("returns and persists the card for a client that renders cards", async () => {
      conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
      runChatTurn.mockResolvedValueOnce({
        reply: "Check the card.",
        eventDraft: null,
        mailActionDraft: planDraft,
      } as never);

      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload: { text: "trash the shop mail", cards: ["mailAction"] },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        reply: "Check the card.",
        eventDraft: null,
        mailActionDraft: planDraft,
        pendingActionIds: [],
      });
      const assistantCall = messageCreate.mock.calls[1]?.[0] as {
        data: { content: string; metadata: Record<string, unknown> };
      };
      expect(assistantCall.data.content).toBe("Check the card.");
      expect(assistantCall.data.metadata).toMatchObject({
        source: "chat",
        mailActionDraft: planDraft,
      });
      await app.close();
    });

    it("tells a client without cards (the Mac app) to confirm in Klorn", async () => {
      conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
      runChatTurn.mockResolvedValue({
        reply: "Check the card.",
        eventDraft: null,
        mailActionDraft: planDraft,
      } as never);

      const app = await buildApp();
      const en = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload: { text: "trash the shop mail" },
      });
      const ko = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: { ...auth(), "accept-language": "ko-KR,ko;q=0.9" },
        payload: { text: "trash the shop mail", cards: ["somethingElse"] },
      });
      runChatTurn.mockReset();
      runChatTurn.mockResolvedValue({ reply: "assistant says hi", eventDraft: null });

      const enReply = (en.json() as { reply: string }).reply;
      expect(enReply.startsWith("Check the card.\n\n")).toBe(true);
      expect(enReply).toContain("Open Klorn on the web");
      expect((ko.json() as { reply: string }).reply).toContain("웹에서 Klorn");
      await app.close();
    });

    it("hands an edit / delete calendar card only to a client that names eventChange", async () => {
      conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
      const change = {
        kind: "update",
        eventId: "evt-1",
        before: {
          title: "Team sync",
          startTime: "2027-06-01T09:00:00+09:00",
          endTime: "2027-06-01T10:00:00+09:00",
          allDay: false,
        },
        changes: { startTime: "2027-06-01T10:00:00+09:00", endTime: "2027-06-01T11:00:00+09:00" },
        timeZone: "Asia/Seoul",
      };
      runChatTurn.mockResolvedValue({ reply: "Moved it.", eventDraft: change } as never);

      const app = await buildApp();
      // The shipped Mac app: mail cards only.
      const mac = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload: { text: "move team sync to 10", cards: ["mailAction"] },
      });
      const web = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: { ...auth(), "accept-language": "ko-KR,ko;q=0.9" },
        payload: { text: "move team sync to 10", cards: ["mailAction", "eventChange"] },
      });
      const koMac = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: { ...auth(), "accept-language": "ko-KR,ko;q=0.9" },
        payload: { text: "move team sync to 10" },
      });
      runChatTurn.mockReset();
      runChatTurn.mockResolvedValue({ reply: "assistant says hi", eventDraft: null });

      const macBody = mac.json() as { reply: string; eventDraft: unknown };
      expect(macBody.eventDraft).toBeNull();
      expect(macBody.reply.startsWith("Moved it.\n\n")).toBe(true);
      expect(macBody.reply).toContain("open Klorn on the web");
      expect((koMac.json() as { reply: string }).reply).toContain("웹에서 Klorn");

      const webBody = web.json() as { reply: string; eventDraft: Record<string, unknown> };
      expect(webBody.reply).toBe("Moved it.");
      expect(webBody.eventDraft).toMatchObject({ kind: "update", eventId: "evt-1" });
      expect(typeof webBody.eventDraft.draftId).toBe("string");

      // Stored with the card either way: the web history shows it.
      const stored = messageCreate.mock.calls
        .map(
          (c) =>
            (c as unknown as [{ data: { role: string; metadata?: { eventDraft?: unknown } } }])[0]
              .data,
        )
        .filter((d) => d.role === "ASSISTANT");
      expect(stored).toHaveLength(3);
      for (const row of stored) expect(row.metadata?.eventDraft).toMatchObject({ kind: "update" });
      await app.close();
    });

    it("still hands a create draft to every client", async () => {
      conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
      runChatTurn.mockResolvedValue({
        reply: "Drafted it.",
        eventDraft: {
          title: "Team sync",
          startTime: "2027-06-01T09:00:00+09:00",
          endTime: "2027-06-01T10:00:00+09:00",
          timeZone: "Asia/Seoul",
        },
      } as never);
      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload: { text: "team sync at 9" },
      });
      runChatTurn.mockReset();
      runChatTurn.mockResolvedValue({ reply: "assistant says hi", eventDraft: null });
      const body = res.json() as { reply: string; eventDraft: Record<string, unknown> };
      expect(body.reply).toBe("Drafted it.");
      expect(body.eventDraft).toMatchObject({ title: "Team sync" });
      await app.close();
    });

    it("still answers the paid-for turn when the reader's language can't be read", async () => {
      conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
      runChatTurn.mockResolvedValueOnce({
        reply: "Check the card.",
        eventDraft: null,
        mailActionDraft: planDraft,
      } as never);
      readerLanguage.mockRejectedValueOnce(new Error("db down"));

      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload: { text: "trash the shop mail" },
      });

      expect(res.statusCode).toBe(200);
      expect((res.json() as { reply: string }).reply).toContain("Open Klorn on the web");
      await app.close();
    });

    it("leaves the turn response unchanged when there is no card (flag off)", async () => {
      conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });

      const app = await buildApp();
      const res = await app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload: { text: "hi" },
      });

      expect(res.json()).toEqual({
        reply: "assistant says hi",
        eventDraft: null,
        pendingActionIds: [],
      });
      const assistantCall = messageCreate.mock.calls[1]?.[0] as {
        data: { metadata: Record<string, unknown> };
      };
      expect(assistantCall.data.metadata).toEqual({ source: "chat" });
      await app.close();
    });
  });

  it("still answers 200 with the engine's honest error reply", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    runChatTurn.mockResolvedValueOnce({
      reply: "Sorry — I couldn't process that right now. Please try again in a moment.",
      eventDraft: null,
      error: "provider down",
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hi" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ error: "provider down" });
    // No code for an ordinary failure — only the cap carries one.
    expect(res.json()).not.toHaveProperty("errorCode");
    const assistantCall = messageCreate.mock.calls[1]?.[0] as {
      data: { metadata: Record<string, unknown> };
    };
    expect(assistantCall.data.metadata).not.toHaveProperty("turnErrorCode");
    await app.close();
  });

  it("returns stored message metadata as-is, so turnErrorCode survives a reload", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const metadata = {
      source: "chat",
      turnError: "Free quota used for today.",
      turnErrorCode: "DAILY_COST_CAP_FREE",
    };
    messageFindMany.mockResolvedValueOnce([
      {
        id: "m1",
        role: "ASSISTANT",
        content: "Free quota used for today.",
        metadata,
        createdAt: new Date("2026-10-30T00:00:00.000Z"),
      },
    ]);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().messages[0].metadata).toEqual(metadata);
    await app.close();
  });

  it("returns and persists the cost-cap code so clients can tell the cap from an outage", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const message = "You've used today's free AI quota.";
    runChatTurn.mockResolvedValueOnce({
      reply: message,
      eventDraft: null,
      error: message,
      errorCode: "DAILY_COST_CAP_FREE",
    });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hi" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      reply: message,
      eventDraft: null,
      pendingActionIds: [],
      error: message,
      errorCode: "DAILY_COST_CAP_FREE",
    });
    const assistantCall = messageCreate.mock.calls[1]?.[0] as {
      data: { content: string; metadata: Record<string, unknown> };
    };
    expect(assistantCall.data.content).toBe(message);
    expect(assistantCall.data.metadata).toMatchObject({
      turnError: message,
      turnErrorCode: "DAILY_COST_CAP_FREE",
    });
    await app.close();
  });
});

describe("send proposals (CHAT_MAIL_SEND_ENABLED)", () => {
  const proposal = {
    toolName: "send_email",
    toolArgs: { to: "kim@acme.com", subject: "Re: Contract", body: "Signed." },
    description: "Reply to kim@acme.com: Re: Contract",
  };

  it("offers sends to the engine (web route only) and stores proposals as pending actions", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    runChatTurn.mockResolvedValueOnce({
      reply: "Ready — approve the card to send.",
      eventDraft: null,
      proposals: [proposal],
    } as never);
    persistSendProposals.mockResolvedValueOnce(["pa-1"]);

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "reply to kim" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      reply: "Ready — approve the card to send.",
      pendingActionIds: ["pa-1"],
    });
    expect(runChatTurn).toHaveBeenCalledWith(expect.objectContaining({ mailSend: true }));
    expect(persistSendProposals).toHaveBeenCalledWith({
      userId: "user-1",
      conversationId: "conv-1",
      proposals: [proposal],
    });
    const assistantCall = messageCreate.mock.calls[1]?.[0] as {
      data: { role: string; metadata: Record<string, unknown> };
    };
    expect(assistantCall.data.role).toBe("ASSISTANT");
    expect(assistantCall.data.metadata).toMatchObject({ pendingActionIds: ["pa-1"] });
    await app.close();
  });

  it("says so in the reply when a proposal could not be saved", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    runChatTurn.mockResolvedValueOnce({
      reply: "Ready.",
      eventDraft: null,
      proposals: [proposal],
    } as never);
    persistSendProposals.mockResolvedValueOnce([]);

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "reply to kim" },
    });

    expect(res.json().pendingActionIds).toEqual([]);
    expect(res.json().reply).toContain("could not be saved");
    const assistantCall = messageCreate.mock.calls[1]?.[0] as {
      data: { metadata: Record<string, unknown> };
    };
    expect(assistantCall.data.metadata).not.toHaveProperty("pendingActionIds");
    await app.close();
  });

  it("does not create pending actions for a turn without proposals", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hi" },
    });
    expect(res.json().pendingActionIds).toEqual([]);
    expect(persistSendProposals).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("turn continuity", () => {
  it("GET reports turnInFlight while a turn runs, and a second POST gets 409", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    let finish: (v: unknown) => void = () => {};
    runChatTurn.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }) as never,
    );

    const app = await buildApp();
    const pending = app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "long question" },
    });
    await vi.waitFor(() => expect(runChatTurn).toHaveBeenCalled());

    const during = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
    });
    expect(during.json().turnInFlight).toBe(true);

    const second = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "again" },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe("TURN_IN_FLIGHT");

    finish({ reply: "done", eventDraft: null });
    expect((await pending).statusCode).toBe(200);

    messageFindMany.mockResolvedValueOnce([
      { id: "a", role: "ASSISTANT", content: "done", metadata: {}, createdAt: new Date() },
    ]);
    const after = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
    });
    expect(after.json().turnInFlight).toBe(false);
    await app.close();
  });

  it("falls back to an unanswered USER message under 3 minutes old (e.g. after a restart)", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const app = await buildApp();

    messageFindMany.mockResolvedValueOnce([
      { id: "u", role: "USER", content: "q", metadata: {}, createdAt: new Date() },
    ]);
    const fresh = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
    });
    expect(fresh.json().turnInFlight).toBe(true);

    messageFindMany.mockResolvedValueOnce([
      {
        id: "u",
        role: "USER",
        content: "q",
        metadata: {},
        createdAt: new Date(Date.now() - 4 * 60 * 1000),
      },
    ]);
    const stale = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
    });
    expect(stale.json().turnInFlight).toBe(false);
    await app.close();
  });

  it("GET returns the newest page oldest-first and hides proposal anchor rows", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const t = (s: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, s));
    // findMany is called newest-first.
    messageFindMany.mockResolvedValueOnce([
      {
        id: "a2",
        role: "ASSISTANT",
        content: "card",
        metadata: { pendingActionIds: ["pa-1"] },
        createdAt: t(3),
      },
      {
        id: "anchor",
        role: "SYSTEM",
        content: "Prepared for approval",
        metadata: { source: "chat", chatProposalAnchor: true },
        createdAt: t(2),
      },
      { id: "u1", role: "USER", content: "reply", metadata: null, createdAt: t(1) },
    ]);
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
    });
    expect(res.json().messages.map((m: { id: string }) => m.id)).toEqual(["u1", "a2"]);
    expect(messageFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: "desc" } }),
    );
    await app.close();
  });
});
