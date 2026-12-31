// S1 (R6): the chat route mints a stable draftId for every event draft it stores,
// and the same draft (with that id) is what the client gets back.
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

describe("event draft id", () => {
  it("stores and returns the draft with one minted draftId", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const draft = {
      title: "Rent",
      startTime: "2027-06-01",
      endTime: "2027-06-02",
      allDay: true,
      reminderMinutes: 900,
      timeZone: "America/Los_Angeles",
    };
    runChatTurn.mockResolvedValueOnce({ reply: "카드를 확인해 주세요.", eventDraft: draft });

    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "6월 1일 월세" },
    });
    expect(res.statusCode).toBe(200);
    const returned = res.json().eventDraft as Record<string, unknown>;
    expect(returned).toMatchObject(draft);
    expect(returned.draftId).toMatch(/^[0-9a-f-]{36}$/);

    const assistantCall = messageCreate.mock.calls[1]?.[0] as unknown as {
      data: { metadata: { eventDraft: Record<string, unknown> } };
    };
    expect(assistantCall.data.metadata.eventDraft).toEqual({ ...draft, draftId: returned.draftId });
    await app.close();
  });

  it("mints a different id for each draft", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    const draft = { title: "x", startTime: "2027-06-01", endTime: "2027-06-02", allDay: true };
    runChatTurn.mockResolvedValue({ reply: "ok", eventDraft: draft });
    const app = await buildApp();
    const send = () =>
      app.inject({
        method: "POST",
        url: "/api/chat/conversations/conv-1/messages",
        headers: auth(),
        payload: { text: "again" },
      });
    const a = (await send()).json().eventDraft.draftId;
    const b = (await send()).json().eventDraft.draftId;
    expect(a).not.toBe(b);
    await app.close();
  });

  it("stores no eventDraft when the turn made none", async () => {
    conversationFindFirst.mockResolvedValue({ id: "conv-1", userId: "user-1", title: "t" });
    runChatTurn.mockResolvedValueOnce({ reply: "hi", eventDraft: null });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hi" },
    });
    expect(res.json().eventDraft).toBeNull();
    const assistantCall = messageCreate.mock.calls[1]?.[0] as unknown as {
      data: { metadata: Record<string, unknown> };
    };
    expect(assistantCall.data.metadata.eventDraft).toBeUndefined();
    await app.close();
  });
});
