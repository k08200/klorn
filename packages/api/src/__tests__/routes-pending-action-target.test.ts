import Fastify from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../auth.js", () => ({
  resolveEffectiveJwtSecret: () => "test-secret",
  requireAuth: async () => {},
  getUserId: () => "test-user-id",
}));
vi.mock("../agentcore/tool-executor.js", () => ({ executeToolCall: vi.fn() }));
vi.mock("../judge/attention-mirror.js", () => ({
  upsertAttentionForPendingAction: vi.fn(async () => {}),
}));
vi.mock("../learning/feedback.js", () => ({
  recordFeedback: vi.fn(async () => {}),
  recipientFromToolArgs: () => null,
}));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));
vi.mock("../learning/pattern-learner.js", () => ({
  learnFromApproval: vi.fn(async () => {}),
  learnFromRejection: vi.fn(async () => {}),
}));
vi.mock("../learning/memory.js", () => ({ remember: vi.fn(async () => {}) }));

const emailFindMany = vi.hoisted(() => vi.fn());
// NOTE: ../agentcore/action-target.js is deliberately NOT mocked here.
vi.mock("../db.js", () => {
  const prisma = {
    pendingAction: {
      findMany: vi.fn(async () => [
        {
          id: "pa-1",
          conversationId: "c-1",
          status: "PENDING",
          toolName: "send_email",
          // JSONB column: arrives as an object.
          toolArgs: {
            to: "alice@example.com",
            subject: "Q3 contract",
            body: "SECRET",
            in_reply_to_email_id: "gmail-9",
          },
          reasoning: null,
          result: null,
          createdAt: new Date("2026-12-08T00:00:00Z"),
          conversation: { id: "c-1", title: "Thread" },
        },
        {
          id: "pa-2",
          conversationId: "c-1",
          status: "PENDING",
          toolName: "send_email",
          // Legacy string row.
          toolArgs: JSON.stringify({ to: "bob@example.com", subject: "Old" }),
          reasoning: null,
          result: null,
          createdAt: new Date("2026-12-08T00:00:00Z"),
          conversation: null,
        },
        {
          id: "pa-3",
          conversationId: "c-1",
          status: "PENDING",
          toolName: "send_email",
          toolArgs: "{not json",
          reasoning: null,
          result: null,
          createdAt: new Date("2026-12-08T00:00:00Z"),
          conversation: null,
        },
      ]),
    },
  };
  Object.assign(prisma, { emailMessage: { findMany: emailFindMany } });
  return { prisma, db: prisma, INTERACTIVE_TX_OPTIONS: { maxWait: 10_000, timeout: 15_000 } };
});

beforeEach(() => {
  emailFindMany.mockReset();
  emailFindMany.mockResolvedValue([]);
});

describe("GET /api/chat/pending-actions targetLabel", () => {
  it("fills the recipient and subject for a pending send_email, without the body", async () => {
    const { chatRoutes } = await import("../routes/chat-pending-actions.js");
    const app = Fastify();
    await app.register(chatRoutes, { prefix: "/api/chat" });
    const res = await app.inject({ method: "GET", url: "/api/chat/pending-actions" });
    expect(res.statusCode).toBe(200);
    const { actions } = res.json() as {
      actions: Array<{ id: string; targetLabel: string | null }>;
    };
    expect(actions.find((a) => a.id === "pa-1")?.targetLabel).toBe(
      "alice@example.com · Q3 contract",
    );
    expect(actions.find((a) => a.id === "pa-2")?.targetLabel).toBe("bob@example.com · Old");
    expect(actions.find((a) => a.id === "pa-3")?.targetLabel).toBeNull();
    expect(actions.every((a) => !(a.targetLabel ?? "").includes("SECRET"))).toBe(true);
  });

  it("marks a send that may already have left, and only that one", async () => {
    const { db } = await import("../db.js");
    const base = {
      conversationId: "c-1",
      status: "FAILED",
      toolName: "send_email",
      toolArgs: {},
      reasoning: null,
      createdAt: new Date(),
    };
    vi.mocked(db.pendingAction.findMany).mockResolvedValueOnce([
      {
        ...base,
        id: "maybe",
        result: "The message may already have been sent. Check Sent Items before retrying.",
      },
      { ...base, id: "failed", result: "Tool failed: service temporarily unavailable" },
    ] as never);
    const { chatRoutes } = await import("../routes/chat-pending-actions.js");
    const app = Fastify();
    await app.register(chatRoutes, { prefix: "/api/chat" });
    const res = await app.inject({ method: "GET", url: "/api/chat/pending-actions?status=all" });
    const { actions } = res.json() as { actions: Array<{ id: string; outcome?: string }> };
    expect(actions.map((a) => [a.id, a.outcome])).toEqual([
      ["maybe", "UNKNOWN"],
      ["failed", "FAILED"],
    ]);
  });
});

describe("GET /api/chat/pending-actions — what the client shows", () => {
  async function list() {
    const { chatRoutes } = await import("../routes/chat-pending-actions.js");
    const app = Fastify();
    await app.register(chatRoutes, { prefix: "/api/chat" });
    const res = await app.inject({ method: "GET", url: "/api/chat/pending-actions" });
    await app.close();
    return (res.json() as { actions: Array<Record<string, unknown>> }).actions;
  }

  it("names the account a reply leaves from, and the outcome and version of each", async () => {
    emailFindMany.mockResolvedValueOnce([
      { id: "email-9", gmailId: "gmail-9", linkedInboxAccountId: "inbox-work" },
    ]);
    const actions = await list();
    expect(emailFindMany.mock.calls.at(-1)?.[0].where.userId).toBe("test-user-id");
    expect(actions.map((a) => a.fromInbox)).toEqual(["inbox-work", "primary", "primary"]);
    expect(actions.every((a) => a.outcome === "PENDING")).toBe(true);
    expect(actions[0]?.draftVersion).toMatch(/^[0-9a-f]{64}$/);
  });

  it("names the account the server chose for a mail with no stored row, and none when it is unknown", async () => {
    const { db } = await import("../db.js");
    const base = {
      conversationId: "c-1",
      status: "PENDING",
      toolName: "send_email",
      reasoning: null,
      result: null,
      createdAt: new Date(),
    };
    const mail = { to: "a@example.com", subject: "S", body: "B" };
    vi.mocked(db.pendingAction.findMany).mockResolvedValueOnce([
      { ...base, id: "chosen", toolArgs: { ...mail, from_inbox: "inbox-work" } },
      { ...base, id: "gone", toolArgs: { ...mail, in_reply_to_email_id: "gone" } },
    ] as never);
    emailFindMany.mockResolvedValueOnce([]);
    expect((await list()).map((a) => a.fromInbox)).toEqual(["inbox-work", null]);
  });

  it("still lists everything when the account cannot be read", async () => {
    emailFindMany.mockRejectedValueOnce(new Error("down"));
    const actions = await list();
    expect(actions.map((a) => a.fromInbox)).toEqual([null, "primary", "primary"]);
  });
});
