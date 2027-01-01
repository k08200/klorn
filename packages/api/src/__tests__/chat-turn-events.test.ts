import Fastify from "fastify";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

// The turn event stream (A1), stored steps (A3) and cancel (A4):
// - the registry / buffer on its own (chat-turn-events.ts);
// - POST …/messages answers SSE only with CHAT_STEPS_ENABLED open AND
//   `Accept: text/event-stream`; every other caller gets the same JSON;
// - GET …/turn/events replays a turn, POST …/turn/cancel stops it, both 404
//   while the flag is closed; the 409 TURN_IN_FLIGHT guard still holds.

type TurnOpts = {
  onEvent?: (e: unknown) => void;
  signal?: AbortSignal;
  steps?: boolean;
  sources?: boolean;
};
const runChatTurn = vi.fn(
  async (_opts: TurnOpts): Promise<Record<string, unknown>> => ({
    reply: "hi",
    eventDraft: null,
  }),
);
vi.mock("../agentcore/chat-engine.js", () => ({
  runChatTurn: (opts: TurnOpts) => runChatTurn(opts),
}));
vi.mock("../agentcore/chat-mail-send.js", () => ({
  persistSendProposals: vi.fn(async () => ["pa-1"]),
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireAppAccess: vi.fn(async () => {}),
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: async () => {},
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));

const messageCreate = vi.fn(async (_a: unknown) => ({ id: "msg-assistant" }));
vi.mock("../db.js", () => {
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ id: "user-1", sessionsInvalidatedAt: null })) },
    device: { findUnique: vi.fn(async () => ({ id: "d1" })), update: vi.fn(async () => ({})) },
    conversation: {
      findFirst: vi.fn(async (args: { where: { id: string; userId: string } }) =>
        args.where.id.startsWith("conv") && args.where.userId === "user-1"
          ? { id: args.where.id, userId: "user-1", title: "t" }
          : null,
      ),
      update: vi.fn(async () => ({})),
    },
    message: {
      findMany: vi.fn(async () => []),
      create: (a: unknown) => messageCreate(a),
    },
    emailMessage: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  };
  return { prisma, db: prisma };
});

import {
  beginTurn,
  cancelTurn,
  FINISHED_TURN_REPLAY_MS,
  replayTurn,
  resetTurnsForTest,
  sseFrame,
  stepCount,
  stepFor,
  subscribeTurn,
  TURN_IN_FLIGHT_MAX_MS,
  turnRunning,
} from "../agentcore/chat-turn-events.js";

const TOKEN = signToken({ userId: "user-1", email: "t@e.com" });
const auth = (extra: Record<string, string> = {}) => ({
  authorization: `Bearer ${TOKEN}`,
  ...extra,
});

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

/** SSE body → [{ id, event, data }]. */
function parseSse(body: string) {
  return body
    .split("\n\n")
    .filter((block) => block.trim() && !block.startsWith(":"))
    .map((block) => {
      const fields = Object.fromEntries(
        block.split("\n").map((line) => {
          const i = line.indexOf(": ");
          return [line.slice(0, i), line.slice(i + 2)];
        }),
      );
      return {
        id: Number(fields.id),
        event: fields.event,
        data: JSON.parse(fields.data ?? "null"),
      };
    });
}

beforeEach(() => {
  resetTurnsForTest();
  runChatTurn.mockReset();
  runChatTurn.mockResolvedValue({ reply: "hi", eventDraft: null });
  messageCreate.mockClear();
  delete process.env.CHAT_STEPS_ENABLED;
  delete process.env.CHAT_SOURCES_ENABLED;
  delete process.env.ROLLOUT_COHORT_USER_IDS;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("turn registry", () => {
  it("allows one running turn per conversation and frees it on finish", () => {
    const handle = beginTurn("c1", "u1");
    expect(handle).not.toBeNull();
    expect(turnRunning("c1")).toBe(true);
    expect(beginTurn("c1", "u1")).toBeNull();
    expect(beginTurn("c2", "u1")).not.toBeNull();
    handle?.finish();
    expect(turnRunning("c1")).toBe(false);
    expect(beginTurn("c1", "u1")).not.toBeNull();
  });

  it("treats a turn older than the ceiling as gone, and aborts it", () => {
    const handle = beginTurn("c1", "u1", 1_000);
    expect(turnRunning("c1", 1_000 + TURN_IN_FLIGHT_MAX_MS + 1)).toBe(false);
    expect(handle?.signal.aborted).toBe(true);
  });

  it("numbers events, replays after a seq, and follows live", () => {
    const handle = beginTurn("c1", "u1");
    handle?.emit({
      type: "step.start",
      data: { id: "t1", kind: "search", label: "Searched mail" },
    });
    handle?.emit({ type: "step.end", data: { id: "t1", ms: 3 } });
    expect(replayTurn("c1", "u1", 1)?.records.map((r) => r.seq)).toEqual([2]);
    expect(replayTurn("c1", "someone-else", 0)).toBeNull();

    const seen: number[] = [];
    const unsubscribe = subscribeTurn("c1", (r) => seen.push(r.seq));
    handle?.emit({ type: "sources", data: { items: [] } });
    unsubscribe?.();
    handle?.emit({ type: "sources", data: { items: [] } });
    expect(seen).toEqual([3]);
  });

  it("keeps a finished turn replayable for a short while, then 'nothing to replay'", () => {
    vi.useFakeTimers();
    const handle = beginTurn("c1", "u1");
    handle?.emit({ type: "done", data: { messageId: "m" } as never });
    handle?.finish();
    expect(subscribeTurn("c1", () => {})).toBeNull();
    expect(replayTurn("c1", "u1", 0)).toMatchObject({ running: false });
    expect(replayTurn("c1", "u1", 1)).toBeNull();
    expect(replayTurn("c1", "u1", 0, Date.now() + FINISHED_TURN_REPLAY_MS + 1)).toBeNull();
  });

  it("cancels only the owner's running turn", () => {
    const handle = beginTurn("c1", "u1");
    expect(cancelTurn("c1", "intruder")).toBe(false);
    expect(handle?.signal.aborted).toBe(false);
    expect(cancelTurn("c1", "u1")).toBe(true);
    expect(handle?.signal.aborted).toBe(true);
    handle?.finish();
    expect(cancelTurn("c1", "u1")).toBe(false);
  });

  it("drops a listener that throws without stopping the others", () => {
    const handle = beginTurn("c1", "u1");
    const seen: number[] = [];
    subscribeTurn("c1", () => {
      throw new Error("closed socket");
    });
    subscribeTurn("c1", (r) => seen.push(r.seq));
    handle?.emit({ type: "sources", data: { items: [] } });
    handle?.emit({ type: "sources", data: { items: [] } });
    expect(seen).toEqual([1, 2]);
  });

  it("formats an SSE frame with id, event and JSON data", () => {
    expect(sseFrame({ seq: 4, event: { type: "step.end", data: { id: "t1", ms: 2 } } })).toBe(
      'id: 4\nevent: step.end\ndata: {"id":"t1","ms":2}\n\n',
    );
  });

  it("maps tools to step kinds and counts results", () => {
    expect(stepFor("list_emails", { account: " a@b.com " }, 1)).toEqual({
      id: "t1",
      kind: "search",
      label: "Searched mail",
      account: "a@b.com",
    });
    expect(stepFor("something_new", {}, 2)).toMatchObject({ id: "t2", kind: "other" });
    expect(stepCount(JSON.stringify({ emails: [1, 2] }))).toBe(2);
    expect(stepCount(JSON.stringify([1, 2, 3]))).toBe(3);
    expect(stepCount(JSON.stringify({ error: "x", emails: [] }))).toBeUndefined();
    expect(stepCount("nope")).toBeUndefined();
  });
});

describe("POST …/messages event stream", () => {
  it("answers the exact JSON shape when the flag is closed, even if the client asks for SSE", async () => {
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth({ accept: "text/event-stream" }),
      payload: { text: "hello" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.json()).toEqual({ reply: "hi", eventDraft: null, pendingActionIds: [] });
    expect(runChatTurn.mock.calls[0]?.[0]).toMatchObject({ steps: false, sources: false });
    expect(runChatTurn.mock.calls[0]?.[0].onEvent).toBeUndefined();
    await app.close();
  });

  it("answers JSON to a client that does not ask for SSE, with the steps stored", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    runChatTurn.mockResolvedValueOnce({
      reply: "hi",
      eventDraft: null,
      steps: [{ id: "t1", kind: "search", label: "Searched mail", ms: 5, count: 2 }],
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hello" },
    });
    expect(res.json()).toMatchObject({ reply: "hi", steps: [{ id: "t1" }] });
    const stored = messageCreate.mock.calls.at(-1)?.[0] as { data: { metadata: unknown } };
    expect(stored.data.metadata).toMatchObject({ steps: [{ id: "t1", count: 2 }] });
    await app.close();
  });

  it("streams steps, sources, cards and done as SSE when the flag is open and asked for", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    process.env.CHAT_SOURCES_ENABLED = "true";
    runChatTurn.mockImplementationOnce(async (opts) => {
      opts.onEvent?.({
        type: "step.start",
        data: { id: "t1", kind: "search", label: "Searched mail" },
      });
      opts.onEvent?.({ type: "step.end", data: { id: "t1", ms: 4, count: 1 } });
      return {
        reply: "Due Friday [S1].",
        eventDraft: null,
        proposals: [{ toolName: "send_email", toolArgs: {}, description: "x" }],
        sources: [
          {
            ref: "S1",
            emailId: "e1",
            threadId: null,
            account: null,
            from: "a",
            subject: "s",
            date: "d",
            cited: true,
          },
        ],
        steps: [{ id: "t1", kind: "search", label: "Searched mail", ms: 4, count: 1 }],
      };
    });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth({ accept: "text/event-stream" }),
      payload: { text: "hello" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.headers["cache-control"]).toBe("no-store");
    const frames = parseSse(res.body);
    expect(frames.map((f) => f.event)).toEqual([
      "step.start",
      "step.end",
      "card",
      "sources",
      "done",
    ]);
    expect(frames.map((f) => f.id)).toEqual([1, 2, 3, 4, 5]);
    expect(frames[2]?.data).toEqual({ kind: "send", id: "pa-1" });
    expect(frames[4]?.data).toMatchObject({
      messageId: "msg-assistant",
      reply: "Due Friday [S1].",
      pendingActionIds: ["pa-1"],
      sources: [{ ref: "S1", cited: true }],
    });
    expect(runChatTurn.mock.calls[0]?.[0]).toMatchObject({ steps: true, sources: true });
    const stored = messageCreate.mock.calls.at(-1)?.[0] as { data: { metadata: unknown } };
    expect(stored.data.metadata).toMatchObject({
      sources: [{ ref: "S1" }],
      steps: [{ id: "t1" }],
      pendingActionIds: ["pa-1"],
    });
    // The conversation is free again.
    expect(turnRunning("conv-1")).toBe(false);
    await app.close();
  });

  it("ends the stream with an error event when the turn throws, and frees the conversation", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    runChatTurn.mockRejectedValueOnce(new Error("boom"));
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth({ accept: "text/event-stream" }),
      payload: { text: "hello" },
    });
    const frames = parseSse(res.body);
    expect(frames.at(-1)).toMatchObject({ event: "error", data: { code: "TURN_FAILED" } });
    expect(turnRunning("conv-1")).toBe(false);
    await app.close();
  });

  it("validation errors stay JSON before any stream opens", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth({ accept: "text/event-stream" }),
      payload: { text: "" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "text is required" });
    await app.close();
  });

  it("keeps the 409 TURN_IN_FLIGHT guard for a second message while a turn runs", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    const handle = beginTurn("conv-1", "user-1");
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth({ accept: "text/event-stream" }),
      payload: { text: "again" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: "TURN_IN_FLIGHT" });
    // And GET …/messages reports it.
    const get = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
    });
    expect(get.json()).toMatchObject({ turnInFlight: true });
    handle?.finish();
    await app.close();
  });

  it("stores cancelled on the reply of a stopped turn", async () => {
    runChatTurn.mockResolvedValueOnce({ reply: "Stopped.", eventDraft: null, cancelled: true });
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "hello" },
    });
    expect(res.json()).toMatchObject({ cancelled: true });
    const stored = messageCreate.mock.calls.at(-1)?.[0] as { data: { metadata: unknown } };
    expect(stored.data.metadata).toMatchObject({ cancelled: true });
    await app.close();
  });
});

describe("GET …/turn/events and POST …/turn/cancel", () => {
  it("are 404 while CHAT_STEPS_ENABLED is closed", async () => {
    const app = await buildApp();
    const events = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/turn/events",
      headers: auth(),
    });
    const cancel = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/turn/cancel",
      headers: auth(),
    });
    expect(events.statusCode).toBe(404);
    expect(cancel.statusCode).toBe(404);
    await app.close();
  });

  it("follows the cohort: open only to cohort users", async () => {
    process.env.CHAT_STEPS_ENABLED = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "someone-else";
    const app = await buildApp();
    const cancel = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/turn/cancel",
      headers: auth(),
    });
    expect(cancel.statusCode).toBe(404);
    process.env.ROLLOUT_COHORT_USER_IDS = "user-1";
    const open = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/turn/cancel",
      headers: auth(),
    });
    expect(open.statusCode).toBe(200);
    await app.close();
  });

  it("answers 204 when there is no turn to replay, 404 for another user's conversation", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    const app = await buildApp();
    const none = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/turn/events",
      headers: auth(),
    });
    expect(none.statusCode).toBe(204);
    const foreign = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/other-1/turn/events",
      headers: auth(),
    });
    expect(foreign.statusCode).toBe(404);
    const bad = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/turn/events?after=-3",
      headers: auth(),
    });
    expect(bad.statusCode).toBe(400);
    await app.close();
  });

  it("replays a finished turn's events after the given seq", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    const handle = beginTurn("conv-1", "user-1");
    handle?.emit({ type: "step.start", data: { id: "t1", kind: "read", label: "Read an email" } });
    handle?.emit({ type: "step.end", data: { id: "t1", ms: 1 } });
    handle?.emit({ type: "done", data: { messageId: "m1" } as never });
    handle?.finish();
    const app = await buildApp();
    const res = await app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/turn/events?after=1",
      headers: auth(),
    });
    expect(res.statusCode).toBe(200);
    expect(parseSse(res.body).map((f) => [f.id, f.event])).toEqual([
      [2, "step.end"],
      [3, "done"],
    ]);
    await app.close();
  });

  it("replays a running turn, then follows it live until done (Last-Event-ID works too)", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    const handle = beginTurn("conv-1", "user-1");
    handle?.emit({ type: "step.start", data: { id: "t1", kind: "read", label: "Read an email" } });
    const app = await buildApp();
    const pending = app.inject({
      method: "GET",
      url: "/api/chat/conversations/conv-1/turn/events",
      headers: auth({ "last-event-id": "0" }),
    });
    // Let the route subscribe before the turn moves on.
    await vi.waitFor(() => {
      expect(replayTurn("conv-1", "user-1", 0)?.running).toBe(true);
    });
    await new Promise((r) => setTimeout(r, 50));
    handle?.emit({ type: "step.end", data: { id: "t1", ms: 2 } });
    handle?.emit({ type: "done", data: { messageId: "m1" } as never });
    handle?.finish();
    const res = await pending;
    expect(parseSse(res.body).map((f) => f.event)).toEqual(["step.start", "step.end", "done"]);
    await app.close();
  });

  it("cancel aborts the running turn and reports whether one was running", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    const handle = beginTurn("conv-1", "user-1");
    const app = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/turn/cancel",
      headers: auth(),
    });
    expect(res.json()).toEqual({ cancelled: true });
    expect(handle?.signal.aborted).toBe(true);
    handle?.finish();
    const again = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/turn/cancel",
      headers: auth(),
    });
    expect(again.json()).toEqual({ cancelled: false });
    await app.close();
  });

  it("a cancel reaches the engine through the signal the route passes", async () => {
    process.env.CHAT_STEPS_ENABLED = "true";
    let seenSignal: AbortSignal | undefined;
    let release: () => void = () => {};
    runChatTurn.mockImplementationOnce(async (opts) => {
      seenSignal = opts.signal;
      await new Promise<void>((r) => {
        release = r;
      });
      return { reply: "Stopped.", eventDraft: null, cancelled: opts.signal?.aborted === true };
    });
    const app = await buildApp();
    const pending = app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/messages",
      headers: auth(),
      payload: { text: "long question" },
    });
    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    const cancel = await app.inject({
      method: "POST",
      url: "/api/chat/conversations/conv-1/turn/cancel",
      headers: auth(),
    });
    expect(cancel.json()).toEqual({ cancelled: true });
    release();
    const res = await pending;
    expect(res.json()).toMatchObject({ cancelled: true });
    await app.close();
  });
});
