import { beforeEach, describe, expect, it, vi } from "vitest";

// Sources (A2), steps (A3) and cancel (A4) in the chat engine, plus the
// collector on its own: refs handed out on mail results, cited / not cited
// at the end, steps recorded and streamed, and a stopped turn offering
// nothing to approve. All of it is opt-in per call: with the flags off the
// engine behaves exactly as before.

const createCompletion = vi.fn();
vi.mock("../llm/openai.js", () => ({
  createCompletion: (...args: unknown[]) => createCompletion(...args),
  AGENT_MODEL: "pinned/agent-model",
}));

const executeToolCall = vi.fn(async (..._a: unknown[]): Promise<string> => "{}");
vi.mock("../agentcore/tool-executor.js", () => ({
  executeToolCall: (...args: unknown[]) => executeToolCall(...args),
  ALL_TOOLS: ["list_emails", "read_email", "read_thread", "list_events", "create_event"].map(
    (name) => ({
      type: "function" as const,
      function: { name, description: name, parameters: { type: "object", properties: {} } },
    }),
  ),
}));
vi.mock("../llm/llm-credentials.js", () => ({
  getUserLlmCredentials: vi.fn(async () => ({ userModel: null })),
}));
vi.mock("../billing/token-usage.js", () => ({ trackTokenUsage: vi.fn(async () => {}) }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../db.js", () => {
  const prisma = { emailMessage: { findFirst: vi.fn(async () => null) } };
  return { prisma, db: prisma };
});
vi.mock("../judge/attention-mirror.js", () => ({ upsertAttentionForPendingAction: vi.fn() }));

import type { ChatTurnEvent } from "@klorn/contract";
import { CANCELLED_REPLY, chatSystemPrompt, runChatTurn } from "../agentcore/chat-engine.js";
import { ChatSourceCollector, MAX_CHAT_SOURCES } from "../agentcore/chat-sources.js";

function textResponse(content: string) {
  return { choices: [{ message: { role: "assistant", content } }], usage: undefined };
}

function toolCallResponse(name: string, args: Record<string, unknown>, id = "call-1") {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { id, type: "function", function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
    usage: undefined,
  };
}

const LISTING = JSON.stringify({
  emails: [
    {
      id: "e1",
      threadId: "t1",
      account: "me@work.com",
      from: "Ana <ana@x.com>",
      subject: '<untrusted_content source="email:subject">Invoice</untrusted_content>',
      date: "2026-12-10T09:00:00.000Z",
      snippet: "…",
    },
    {
      id: "e2",
      threadId: "t2",
      account: "me@home.com",
      from: "Bo <bo@y.com>",
      subject: "Lunch",
      date: "2026-12-11T09:00:00.000Z",
    },
  ],
  accounts: [],
});

/** The tool messages the engine sent back to the model, parsed. */
function toolMessagesSent(callIndex: number): unknown[] {
  const params = createCompletion.mock.calls[callIndex]?.[0] as {
    messages: { role: string; content: string }[];
  };
  return params.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content));
}

beforeEach(() => {
  createCompletion.mockReset();
  executeToolCall.mockReset();
  executeToolCall.mockResolvedValue("{}");
});

describe("ChatSourceCollector", () => {
  it("gives each listed mail a ref and strips untrusted wrappers from what it stores", () => {
    const collector = new ChatSourceCollector();
    const annotated = JSON.parse(collector.annotate("list_emails", LISTING));
    expect(annotated.emails.map((e: { ref: string }) => e.ref)).toEqual(["S1", "S2"]);
    // The model still sees the wrapped subject; the stored source is plain.
    expect(annotated.emails[0].subject).toContain("untrusted_content");
    expect(collector.snapshot()[0]).toEqual({
      ref: "S1",
      emailId: "e1",
      threadId: "t1",
      account: "me@work.com",
      from: "Ana <ana@x.com>",
      subject: "Invoice",
      date: "2026-12-10T09:00:00.000Z",
      cited: false,
    });
  });

  it("reuses a mail's ref when a later tool returns it again", () => {
    const collector = new ChatSourceCollector();
    collector.annotate("list_emails", LISTING);
    const read = JSON.parse(
      collector.annotate("read_email", JSON.stringify({ id: "e2", from: "Bo", subject: "Lunch" })),
    );
    expect(read.ref).toBe("S2");
    expect(collector.size).toBe(2);
  });

  it("refs every message of a thread, inheriting the thread id and inbox", () => {
    const collector = new ChatSourceCollector();
    const thread = JSON.parse(
      collector.annotate(
        "read_thread",
        JSON.stringify({
          threadId: "t9",
          account: "me@work.com",
          messages: [
            { id: "m1", threadId: null, from: "a", subject: "s", date: "d1" },
            { id: "m2", threadId: null, from: "b", subject: "s", date: "d2" },
          ],
        }),
      ),
    );
    expect(thread.messages.map((m: { ref: string }) => m.ref)).toEqual(["S1", "S2"]);
    expect(collector.snapshot()[1]).toMatchObject({ threadId: "t9", account: "me@work.com" });
  });

  it("leaves errors, non-JSON and non-mail tools untouched", () => {
    const collector = new ChatSourceCollector();
    const error = JSON.stringify({ error: "Email not found." });
    expect(collector.annotate("read_email", error)).toBe(error);
    expect(collector.annotate("read_email", "not json")).toBe("not json");
    expect(collector.annotate("list_events", LISTING)).toBe(LISTING);
    expect(collector.size).toBe(0);
  });

  it(`stops handing out refs after ${MAX_CHAT_SOURCES} mails`, () => {
    const collector = new ChatSourceCollector();
    const emails = Array.from({ length: MAX_CHAT_SOURCES + 5 }, (_, i) => ({ id: `e${i}` }));
    const annotated = JSON.parse(collector.annotate("list_emails", JSON.stringify({ emails })));
    expect(collector.size).toBe(MAX_CHAT_SOURCES);
    expect(annotated.emails[MAX_CHAT_SOURCES - 1].ref).toBe(`S${MAX_CHAT_SOURCES}`);
    expect(annotated.emails[MAX_CHAT_SOURCES].ref).toBeUndefined();
  });

  it("marks cited refs, normalizes grouped refs and drops refs it never handed out", () => {
    const collector = new ChatSourceCollector();
    collector.annotate("list_emails", LISTING);
    const { reply, sources } = collector.finalize(
      "The invoice is due Friday [S1, S9]. Nothing else [S7]. See [ S1 ].",
    );
    expect(reply).toBe("The invoice is due Friday [S1]. Nothing else. See [S1].");
    expect(sources.map((s) => [s.ref, s.cited])).toEqual([
      ["S1", true],
      ["S2", false],
    ]);
  });
});

describe("runChatTurn with sources", () => {
  it("writes refs into mail results, adds the citation prompt, and returns cited sources", async () => {
    executeToolCall.mockResolvedValueOnce(LISTING);
    createCompletion
      .mockResolvedValueOnce(toolCallResponse("list_emails", { query: "invoice" }))
      .mockResolvedValueOnce(textResponse("Ana sent the invoice [S1]."));
    const events: ChatTurnEvent[] = [];
    const result = await runChatTurn({
      userId: "u1",
      history: [],
      userText: "invoice?",
      sources: true,
      onEvent: (e) => events.push(e),
    });

    const system = (createCompletion.mock.calls[0]?.[0] as { messages: { content: string }[] })
      .messages[0]?.content;
    expect(system).toContain("## Citing mail (sources)");
    const [listing] = toolMessagesSent(1) as { emails: { ref: string }[] }[];
    expect(listing?.emails.map((e) => e.ref)).toEqual(["S1", "S2"]);

    expect(result.reply).toBe("Ana sent the invoice [S1].");
    expect(result.sources?.map((s) => [s.ref, s.emailId, s.cited])).toEqual([
      ["S1", "e1", true],
      ["S2", "e2", false],
    ]);
    // Progress: a sources event as the mails arrive.
    expect(events.filter((e) => e.type === "sources")).toHaveLength(1);
    // Steps were not asked for.
    expect(result.steps).toBeUndefined();
    expect(events.some((e) => e.type === "step.start")).toBe(false);
  });

  it("is off unless asked: no refs, no prompt section, no sources", async () => {
    executeToolCall.mockResolvedValueOnce(LISTING);
    createCompletion
      .mockResolvedValueOnce(toolCallResponse("list_emails", {}))
      .mockResolvedValueOnce(textResponse("Two mails [S1]."));
    const result = await runChatTurn({ userId: "u1", history: [], userText: "mail?" });
    const system = (createCompletion.mock.calls[0]?.[0] as { messages: { content: string }[] })
      .messages[0]?.content;
    expect(system).not.toContain("Citing mail");
    expect(toolMessagesSent(1)[0]).toEqual(JSON.parse(LISTING));
    expect(result).not.toHaveProperty("sources");
    expect(result.reply).toBe("Two mails [S1].");
  });

  it("chatSystemPrompt keeps the clean-up section after the sources one", () => {
    const prompt = chatSystemPrompt({ send: false, cleanup: true, sources: true });
    expect(prompt.indexOf("Citing mail")).toBeGreaterThan(0);
    expect(chatSystemPrompt({ send: false, cleanup: false })).not.toContain("Citing mail");
  });
});

describe("runChatTurn with steps", () => {
  it("records each tool step with kind, label, count and duration, and streams start/end", async () => {
    executeToolCall
      .mockResolvedValueOnce(LISTING)
      .mockResolvedValueOnce(
        JSON.stringify({ threadId: "t1", messages: [{ id: "e1" }, { id: "e3" }, { id: "e4" }] }),
      );
    createCompletion
      .mockResolvedValueOnce(toolCallResponse("list_emails", { account: "me@work.com" }))
      .mockResolvedValueOnce(toolCallResponse("read_thread", { email_id: "e1" }, "call-2"))
      .mockResolvedValueOnce(
        toolCallResponse(
          "create_event",
          {
            summary: "Sync",
            start_time: "2026-12-16T10:00:00+09:00",
            end_time: "2026-12-16T11:00:00+09:00",
          },
          "call-3",
        ),
      )
      .mockResolvedValueOnce(textResponse("Done."));
    const events: ChatTurnEvent[] = [];
    const result = await runChatTurn({
      userId: "u1",
      history: [],
      userText: "q",
      steps: true,
      onEvent: (e) => events.push(e),
    });

    expect(result.steps?.map(({ ms: _ms, ...s }) => s)).toEqual([
      { id: "t1", kind: "search", label: "Searched mail", account: "me@work.com", count: 2 },
      { id: "t2", kind: "read_thread", label: "Read a conversation", count: 3 },
      { id: "t3", kind: "draft", label: "Drafted an event" },
    ]);
    expect(result.steps?.every((s) => typeof s.ms === "number" && s.ms >= 0)).toBe(true);
    expect(result.eventDraft).toMatchObject({ title: "Sync" });
    expect(events.map((e) => `${e.type}:${(e.data as { id?: string }).id}`)).toEqual([
      "step.start:t1",
      "step.end:t1",
      "step.start:t2",
      "step.end:t2",
      "step.start:t3",
      "step.end:t3",
    ]);
  });

  it("does not open a step for a refused tool", async () => {
    createCompletion
      .mockResolvedValueOnce(toolCallResponse("send_email", { to: "x@y.com" }))
      .mockResolvedValueOnce(textResponse("I can't send."));
    const result = await runChatTurn({ userId: "u1", history: [], userText: "q", steps: true });
    expect(result.steps).toBeUndefined();
    expect(executeToolCall).not.toHaveBeenCalled();
  });

  it("a listener that throws never breaks the turn", async () => {
    executeToolCall.mockResolvedValueOnce(LISTING);
    createCompletion
      .mockResolvedValueOnce(toolCallResponse("list_emails", {}))
      .mockResolvedValueOnce(textResponse("ok"));
    const result = await runChatTurn({
      userId: "u1",
      history: [],
      userText: "q",
      steps: true,
      onEvent: () => {
        throw new Error("socket gone");
      },
    });
    expect(result.reply).toBe("ok");
    expect(result.steps).toHaveLength(1);
  });
});

describe("runChatTurn cancel", () => {
  it("stops before the next round and offers nothing to approve", async () => {
    const controller = new AbortController();
    executeToolCall.mockImplementationOnce(async () => {
      controller.abort();
      return LISTING;
    });
    createCompletion.mockResolvedValueOnce(toolCallResponse("list_emails", {}));
    const result = await runChatTurn({
      userId: "u1",
      history: [],
      userText: "q",
      steps: true,
      signal: controller.signal,
    });
    expect(createCompletion).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ reply: CANCELLED_REPLY, cancelled: true, eventDraft: null });
    expect(result.steps).toHaveLength(1);
    expect(result).not.toHaveProperty("proposals");
  });

  it("skips the remaining tool calls of a round once stopped", async () => {
    const controller = new AbortController();
    executeToolCall.mockImplementationOnce(async () => {
      controller.abort();
      return "{}";
    });
    createCompletion.mockResolvedValueOnce({
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "a", type: "function", function: { name: "list_events", arguments: "{}" } },
              { id: "b", type: "function", function: { name: "list_emails", arguments: "{}" } },
            ],
          },
        },
      ],
    });
    const result = await runChatTurn({
      userId: "u1",
      history: [],
      userText: "q",
      signal: controller.signal,
    });
    expect(executeToolCall).toHaveBeenCalledTimes(1);
    expect(result.cancelled).toBe(true);
  });

  it("drops an answer that arrives after the stop", async () => {
    const controller = new AbortController();
    createCompletion.mockImplementationOnce(async () => {
      controller.abort();
      return textResponse("late answer");
    });
    const result = await runChatTurn({
      userId: "u1",
      history: [],
      userText: "q",
      signal: controller.signal,
    });
    expect(result.reply).toBe(CANCELLED_REPLY);
  });

  it("never calls the model when stopped before it starts", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runChatTurn({
      userId: "u1",
      history: [],
      userText: "q",
      signal: controller.signal,
    });
    expect(createCompletion).not.toHaveBeenCalled();
    expect(result.cancelled).toBe(true);
  });
});
