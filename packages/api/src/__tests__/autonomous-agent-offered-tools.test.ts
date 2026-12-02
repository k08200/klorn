/**
 * The agent runs only the tools it offered the model in this run, in every
 * mode, and a calendar change is never pre-approved: in AUTO it becomes an
 * approval request like any other unapproved MEDIUM/HIGH action.
 *
 * Drives the real runAgentForUser loop with the model's reply faked; the tool
 * executor is a spy, so "not executed" means the loop never handed the call on.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createCompletion: vi.fn(),
  executeToolCall: vi.fn(async () => JSON.stringify({ success: true })),
  overrides: new Map<string, (args?: unknown) => unknown>(),
}));

vi.mock("../db.js", () => {
  // Every model answers like an empty database unless a test overrides
  // "<model>.<method>"; create echoes a row back.
  const model = (name: string) =>
    new Proxy(
      {},
      {
        get: (_target, method: string) =>
          vi.fn(async (args?: { data?: Record<string, unknown> }) => {
            const override = mocks.overrides.get(`${name}.${method}`);
            if (override) return override(args);
            if (method === "findMany" || method === "groupBy") return [];
            if (method === "count") return 0;
            if (method === "create" || method === "upsert" || method === "update") {
              return { id: `${name}-row`, createdAt: new Date(), ...(args?.data ?? {}) };
            }
            if (method === "updateMany" || method === "deleteMany" || method === "createMany") {
              return { count: 0 };
            }
            return null;
          }),
      },
    );
  const models = new Map<string, unknown>();
  const client = new Proxy(
    {},
    {
      get: (_target, name: string) => {
        if (name.startsWith("$")) return vi.fn(async () => []);
        if (!models.has(name)) models.set(name, model(name));
        return models.get(name);
      },
    },
  );
  return { prisma: client, db: client };
});
vi.mock("../llm/openai.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/openai.js")>()),
  createCompletion: mocks.createCompletion,
}));
vi.mock("../llm/llm-credentials.js", () => ({
  getUserLlmCredentials: vi.fn(async () => ({ userModel: null })),
}));
vi.mock("../agentcore/agent-context.js", () => ({
  gatherAgentContext: vi.fn(async () => ({
    text: "## Upcoming Events (1)\n- Review with Minsu, tomorrow 10:00",
    emails: [],
  })),
}));
vi.mock("../agentcore/tool-executor.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agentcore/tool-executor.js")>()),
  executeToolCall: mocks.executeToolCall,
}));
vi.mock("../billing/token-usage.js", () => ({ trackTokenUsage: vi.fn(async () => undefined) }));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));
vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn(async () => ({})) }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { runAgentForUser } from "../agentcore/autonomous-agent.js";

function toolCallReply(name: string, args: Record<string, unknown>) {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: null,
          tool_calls: [
            { id: "call-1", type: "function", function: { name, arguments: JSON.stringify(args) } },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

const DONE = { choices: [{ message: { role: "assistant", content: "Done." } }], usage: {} };

const EVENT_ARGS = {
  summary: "Review with Minsu",
  start_time: "2026-12-03T10:00:00+09:00",
  end_time: "2026-12-03T10:30:00+09:00",
};

/** Names of the tools the model was offered on its first call. */
function offeredOnFirstCall(): string[] {
  const request = mocks.createCompletion.mock.calls[0]?.[0] as
    | { tools?: { function: { name: string } }[] }
    | undefined;
  return (request?.tools ?? []).map((tool) => tool.function.name);
}

/** The tool message the loop answered call-1 with, from the second model call. */
function answerToCall1(): string | undefined {
  const request = mocks.createCompletion.mock.calls[1]?.[0] as
    | { messages?: { role: string; tool_call_id?: string; content?: string }[] }
    | undefined;
  return request?.messages?.find((m) => m.role === "tool" && m.tool_call_id === "call-1")?.content;
}

let run = 0;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.overrides.clear();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  run += 1;
});

describe("the agent runs only the tools it offered", () => {
  it.each([
    ["SUGGEST", "create_event", EVENT_ARGS],
    ["SUGGEST", "delete_event", { event_id: "evt-1" }],
    ["SHADOW", "create_event", EVENT_ARGS],
    ["SHADOW", "delete_event", { event_id: "evt-1" }],
  ])("%s: a %s call it was not offered is refused, never executed", async (mode, tool, args) => {
    mocks.createCompletion
      .mockResolvedValueOnce(toolCallReply(tool, args))
      .mockResolvedValueOnce(DONE);

    await runAgentForUser(`user-offered-${run}`, mode);

    expect(offeredOnFirstCall()).not.toContain(tool);
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
    // The call is still answered (an unanswered tool_call fails the next request).
    expect(answerToCall1()).toMatch(/not available/i);
  });

  it("SUGGEST: a tool that exists nowhere is refused the same way", async () => {
    mocks.createCompletion
      .mockResolvedValueOnce(toolCallReply("drop_all_mail", {}))
      .mockResolvedValueOnce(DONE);

    await runAgentForUser(`user-offered-${run}`, "SUGGEST");

    expect(mocks.executeToolCall).not.toHaveBeenCalled();
    expect(answerToCall1()).toMatch(/not available/i);
  });

  it("SUGGEST: an offered read tool still runs", async () => {
    mocks.createCompletion
      .mockResolvedValueOnce(toolCallReply("list_events", { max_results: 5 }))
      .mockResolvedValueOnce(DONE);

    await runAgentForUser(`user-offered-${run}`, "SUGGEST");

    expect(offeredOnFirstCall()).toContain("list_events");
    expect(mocks.executeToolCall).toHaveBeenCalledWith(expect.any(String), "list_events", {
      max_results: 5,
    });
  });
});

describe("one refused call does not stop the rest", () => {
  it("a refused call and an offered call in one turn: the offered one still runs", async () => {
    const reply = toolCallReply("create_event", EVENT_ARGS);
    reply.choices[0].message.tool_calls.push({
      id: "call-2",
      type: "function",
      function: { name: "list_events", arguments: JSON.stringify({ max_results: 3 }) },
    });
    mocks.createCompletion.mockResolvedValueOnce(reply).mockResolvedValueOnce(DONE);

    await runAgentForUser(`user-offered-${run}`, "SUGGEST");

    expect(mocks.executeToolCall).toHaveBeenCalledTimes(1);
    expect(mocks.executeToolCall).toHaveBeenCalledWith(expect.any(String), "list_events", {
      max_results: 3,
    });
    expect(answerToCall1()).toMatch(/not available/i);
  });
});

describe("AUTO calls tools directly", () => {
  it("propose_action, which AUTO does not offer, is refused and creates no proposal", async () => {
    let proposals = 0;
    mocks.overrides.set("pendingAction.create", (args) => {
      proposals += 1;
      return { id: "pa-row", ...((args as { data?: object })?.data ?? {}) };
    });
    mocks.createCompletion
      .mockResolvedValueOnce(
        toolCallReply("propose_action", {
          message: "Book a review with Minsu",
          toolName: "create_event",
          toolArgs: EVENT_ARGS,
        }),
      )
      .mockResolvedValueOnce(DONE);

    await runAgentForUser(`user-auto-${run}`, "AUTO");

    expect(offeredOnFirstCall()).not.toContain("propose_action");
    expect(proposals).toBe(0);
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
    expect(answerToCall1()).toMatch(/not available/i);
  });
});

describe("AUTO never pre-approves a calendar change", () => {
  it("create_event saved as always-allowed before this change still becomes an approval request", async () => {
    mocks.overrides.set("automationConfig.findUnique", () => ({
      alwaysAllowedTools: ["create_event"],
    }));
    mocks.createCompletion
      .mockResolvedValueOnce(toolCallReply("create_event", EVENT_ARGS))
      .mockResolvedValueOnce(DONE);

    await runAgentForUser(`user-auto-${run}`, "AUTO");

    expect(offeredOnFirstCall()).toContain("create_event");
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
    // The risk gate answered with an approval request instead.
    expect(JSON.parse(answerToCall1() ?? "{}")).toMatchObject({ proposed: true });
  });
});
