/**
 * AGENT_SKIP_UNCHANGED_ENABLED (#2119): a run whose inputs the last completed
 * run already saw makes no model call; anything new, due or near still does.
 * Drives the real runAgentForUser and gatherAgentContext over a faked database.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("../agentcore/tool-executor.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../agentcore/tool-executor.js")>()),
  executeToolCall: mocks.executeToolCall,
}));
vi.mock("../billing/token-usage.js", () => ({ trackTokenUsage: vi.fn(async () => undefined) }));
vi.mock("../websocket.js", () => ({ pushNotification: vi.fn() }));
vi.mock("../notify/push.js", () => ({ sendPushNotification: vi.fn(async () => ({})) }));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { runAgentForUser } from "../agentcore/autonomous-agent.js";

const START = new Date("2026-12-24T01:00:00Z"); // 10:00 in Seoul
const MIN = 60_000;
const at = (minutes: number) => new Date(START.getTime() + minutes * MIN);
const DONE = { choices: [{ message: { role: "assistant", content: "Done." } }], usage: {} };

const mail = (id: string, over: object = {}) => ({
  id,
  gmailId: id,
  threadId: null,
  from: "Mina <mina@example.com>",
  subject: "Contract",
  snippet: "",
  body: "Please confirm",
  summary: null,
  category: null,
  priority: "NORMAL",
  actionItems: null,
  isRead: false,
  receivedAt: START,
  createdAt: START,
  ...over,
});
const task = (dueDate: Date | null) => ({
  id: "t1",
  title: "File taxes",
  description: null,
  status: "TODO",
  priority: "HIGH",
  dueDate,
});
const meeting = (startTime: Date) => ({
  id: "ev1",
  title: "Review",
  description: null,
  startTime,
  endTime: new Date(startTime.getTime() + 30 * MIN),
  location: null,
  meetingLink: null,
});

let user = "";
let run = 0;
const rows = (model: string, value: unknown[]) =>
  mocks.overrides.set(`${model}.findMany`, () => value);
/** Run at START + minutes; how many model calls it made. */
async function callsAt(minutes: number, opts?: { force?: boolean }): Promise<number> {
  vi.setSystemTime(at(minutes));
  const before = mocks.createCompletion.mock.calls.length;
  await runAgentForUser(user, "SUGGEST", opts);
  return mocks.createCompletion.mock.calls.length - before;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  mocks.createCompletion.mockReset().mockResolvedValue(DONE);
  mocks.overrides.clear();
  vi.stubEnv("AGENT_SKIP_UNCHANGED_ENABLED", "true");
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  user = `user-skip-${++run}`;
  rows("emailMessage", [mail("m1")]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("a run with nothing new", () => {
  it("makes no model call, although the clock and the agent's own log moved on", async () => {
    expect(await callsAt(0)).toBe(1);
    rows("agentLog", [{ action: "skip", summary: "Done.", createdAt: at(0) }]);
    expect(await callsAt(10)).toBe(0);
    expect(await callsAt(20)).toBe(0);
  });

  it("still runs with the flag off, and when the user asks for it", async () => {
    await callsAt(0);
    expect(await callsAt(10, { force: true })).toBe(1);
    vi.stubEnv("AGENT_SKIP_UNCHANGED_ENABLED", "");
    expect(await callsAt(20)).toBe(1);
  });

  it("a mail that was read or is gone is not news; one that comes back is", async () => {
    await callsAt(0);
    rows("emailMessage", [mail("m1", { isRead: true })]);
    expect(await callsAt(10)).toBe(0);
    rows("emailMessage", [mail("m1")]);
    expect(await callsAt(20)).toBe(1);
  });

  it("looks again on a new local day", async () => {
    await callsAt(0);
    expect(await callsAt(13 * 60)).toBe(0); // 23:00 in Seoul
    expect(await callsAt(14 * 60 + 5)).toBe(1);
  });

  it("with quiet hours, that daily look waits until they end, when a push can ring", async () => {
    mocks.overrides.set("automationConfig.findUnique", () => ({
      timezone: "Asia/Seoul",
      quietHoursStart: "22:00",
      quietHoursEnd: "08:00",
    }));
    await callsAt(0);
    expect(await callsAt(14 * 60 + 5)).toBe(0); // 00:05
    expect(await callsAt(21 * 60 + 50)).toBe(0); // 07:50
    expect(await callsAt(22 * 60 + 5)).toBe(1); // 08:05
    expect(await callsAt(22 * 60 + 15)).toBe(0);
  });
});

describe("what still triggers a run", () => {
  it.each<[string, () => void]>([
    ["a new mail", () => rows("emailMessage", [mail("m2"), mail("m1")])],
    ["a mail that got its summary", () => rows("emailMessage", [mail("m1", { summary: "S" })])],
    ["a new task", () => rows("task", [task(null)])],
    ["a new event", () => rows("calendarEvent", [meeting(at(3000))])],
    [
      "a new reminder",
      () => rows("reminder", [{ id: "r1", title: "Call", description: null, remindAt: at(500) }]),
    ],
    [
      "a rejected proposal",
      () =>
        rows("pendingAction", [
          { id: "p1", toolName: "send_email", status: "REJECTED", createdAt: START },
        ]),
    ],
    [
      "a new memory",
      () => rows("memory", [{ type: "FACT", key: "tone", content: "short replies" }]),
    ],
  ])("%s", async (_name, change) => {
    await callsAt(0);
    change();
    expect(await callsAt(10)).toBe(1);
    expect(await callsAt(20)).toBe(0);
  });

  it("a task coming due, then overdue", async () => {
    rows("task", [task(at(25 * 60))]);
    vi.stubEnv("AGENT_SKIP_UNCHANGED_ENABLED", "true");
    await callsAt(0);
    expect(await callsAt(50)).toBe(0);
    expect(await callsAt(70)).toBe(1); // under 24h away
    expect(await callsAt(80)).toBe(0);
    await callsAt(24 * 60); // the new local day
    expect(await callsAt(25 * 60 + 10)).toBe(1); // overdue
  });

  it("a meeting getting close", async () => {
    rows("calendarEvent", [meeting(at(120))]);
    await callsAt(0);
    expect(await callsAt(80)).toBe(0);
    expect(await callsAt(100)).toBe(1); // 20 minutes away
    expect(await callsAt(110)).toBe(0);
  });

  it("a failed run is retried", async () => {
    mocks.createCompletion.mockRejectedValueOnce(new Error("provider down"));
    expect(await callsAt(0)).toBe(1);
    expect(await callsAt(10)).toBe(1);
    expect(await callsAt(20)).toBe(0);
  });

  it.each([
    ["cut off", { finish_reason: "length", message: { role: "assistant", content: "The mo" } }],
    ["empty", { finish_reason: "stop", message: { role: "assistant", content: "" } }],
  ])("a run whose answer was %s is retried", async (_name, choice) => {
    mocks.createCompletion.mockResolvedValueOnce({ choices: [choice], usage: {} });
    expect(await callsAt(0)).toBe(1);
    expect(await callsAt(10)).toBe(1);
    expect(await callsAt(20)).toBe(0);
  });

  it("a run whose tool failed is retried; one whose tool worked is not", async () => {
    const listEvents = {
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "c1", type: "function", function: { name: "list_events", arguments: "{}" } },
            ],
          },
        },
      ],
      usage: {},
    };
    mocks.executeToolCall.mockResolvedValueOnce(JSON.stringify({ error: "Calendar is down" }));
    mocks.createCompletion.mockResolvedValueOnce(listEvents);
    expect(await callsAt(0)).toBe(2);
    mocks.createCompletion.mockResolvedValueOnce(listEvents);
    expect(await callsAt(10)).toBe(2);
    expect(await callsAt(20)).toBe(0);
  });
});

/** The figures in the pull request: npx vitest run <this file> -t "one day" */
it("one day of 10-minute ticks costs a fraction of the calls", async () => {
  const arrivals = [5, 40, 95, 130, 200, 260, 310, 385, 430, 505, 560, 700];
  rows(
    "task",
    [600, 1200, 1800].map((due) => ({ ...task(at(due)), id: `t${due}` })),
  );
  const day = async (flag: string) => {
    vi.stubEnv("AGENT_SKIP_UNCHANGED_ENABLED", flag);
    user = `user-day-${flag || "off"}`;
    mocks.createCompletion.mockClear();
    for (let m = -600; m < 840; m += 10) {
      const mails = arrivals
        .filter((a) => a <= m && (m <= a + 60 || a > m - 30))
        .map((a) => mail(`m${a}`, { receivedAt: at(a), summary: m > a + 10 ? "s" : null }));
      rows("emailMessage", mails);
      rows(
        "calendarEvent",
        [60, 240, 420].filter((s) => s > m).map((s) => ({ ...meeting(at(s)), id: `e${s}` })),
      );
      await callsAt(m);
    }
    const requests = mocks.createCompletion.mock.calls.map(
      ([params]) => params as { tools: unknown; messages: { content: string }[] },
    );
    const chars = requests.reduce(
      (sum, r) =>
        sum +
        JSON.stringify(r.tools).length +
        r.messages.reduce((n, message) => n + message.content.length, 0),
      0,
    );
    return { calls: requests.length, chars };
  };
  const off = await day("");
  const on = await day("true");
  process.stdout.write(`${JSON.stringify({ off, on })}\n`);
  expect(off.calls).toBe(144);
  expect(on.calls).toBeLessThan(off.calls / 4);
});

it("sends the fixed instructions as their own first message, without user text", async () => {
  rows("memory", [{ type: "FACT", key: "tone", content: "short replies" }]);
  await callsAt(0);
  const { messages } = mocks.createCompletion.mock.calls[0][0] as {
    messages: { role: string; content: string }[];
  };
  expect(messages.map((m) => m.role)).toEqual(["system", "system", "user"]);
  expect(messages[0].content).not.toContain("short replies");
  expect(messages[1].content).toContain("short replies");
});
