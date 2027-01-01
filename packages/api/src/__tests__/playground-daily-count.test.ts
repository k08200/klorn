import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const executeRaw = vi.hoisted(() => vi.fn());
const judgeEmail = vi.hoisted(() => vi.fn());
const logDbFailure = vi.hoisted(() => vi.fn());
const config = vi.hoisted(() => ({ budget: 50 }));
// $queryRaw is the day's spending (playground-demo-budget.ts): nothing yet.
vi.mock("../db.js", () => ({ prisma: { $executeRaw: executeRaw, $queryRaw: async () => [] } }));
vi.mock("../report-db-failure.js", () => ({ logDbFailure }));
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail }));
vi.mock("../llm/openai.js", () => ({ JUDGE_MODEL: "claude-haiku-5-5" }));
vi.mock("../config.js", () => ({
  fourStatesForAll: () => false,
  PLAYGROUND_NO_KEY_DEMO_ENABLED: true,
  get DEMO_DAILY_BUDGET_CENTS() {
    return config.budget;
  },
}));

import { ANALYTICS_EVENTS } from "../analytics.js";
import { _resetPlaygroundDemoState, playgroundRoutes } from "../routes/playground.js";
import {
  countPlaygroundTry,
  flushPlaygroundCounts,
  PLAYGROUND_DAY_EVENT,
} from "../routes/playground-daily-count.js";

const MAIL = { from: "Dana <dana@example.com>", subject: "Secret plan", snippet: "Private words" };
const VERDICT = { tier: "QUEUE", reason: "x", features: {}, source: "llm" };

/** What was written: [day, key, count] per statement. */
const written = () =>
  executeRaw.mock.calls.map(([, id, , key, n]) => [String(id).split(":")[1], key, n]);

async function post(payloads: object[]) {
  const app = Fastify();
  await app.register(playgroundRoutes);
  const statuses: number[] = [];
  for (const payload of payloads) {
    statuses.push((await app.inject({ method: "POST", url: "/classify", payload })).statusCode);
  }
  await app.close();
  return statuses;
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-24T23:59:30Z"), toFake: ["Date", "setTimeout"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  executeRaw.mockReset().mockResolvedValue(1);
  judgeEmail.mockReset().mockResolvedValue(VERDICT);
  logDbFailure.mockReset();
  config.budget = 50;
  _resetPlaygroundDemoState();
});
afterEach(async () => {
  await flushPlaygroundCounts();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("playground daily count", () => {
  it("counts free and own-key sorts apart, and a failed one as failed", async () => {
    judgeEmail.mockRejectedValueOnce(new Error("down"));
    const own = { ...MAIL, provider: "anthropic", apiKey: "sk-ant-visitor-key-123" };
    expect(await post([MAIL, MAIL, own])).toEqual([502, 200, 200]);
    await flushPlaygroundCounts();
    expect(written()).toEqual([
      ["2026-12-24", "free_failed", 1],
      ["2026-12-24", "free_sorted", 1],
      ["2026-12-24", "ownKey_sorted", 1],
    ]);
  });

  it("tells the visitor's own limit from the day's budget running out", async () => {
    expect(await post([MAIL, MAIL, MAIL, MAIL])).toEqual([200, 200, 200, 429]);
    _resetPlaygroundDemoState();
    config.budget = 0;
    expect(await post([MAIL])).toEqual([429]);
    await flushPlaygroundCounts();
    expect(written().map(([, key]) => key)).toEqual([
      "free_sorted",
      "free_visitorLimit",
      "free_budgetSpent",
    ]);
  });

  it("does not count a form the server refused", async () => {
    expect(await post([{ from: "a@example.com" }])).toEqual([400]);
    await flushPlaygroundCounts();
    expect(executeRaw).not.toHaveBeenCalled();
  });

  it("stores nothing the visitor typed", async () => {
    await post([MAIL]);
    await flushPlaygroundCounts();
    const stored = JSON.stringify(executeRaw.mock.calls);
    for (const text of ["Secret", "Private", "dana", "127.0.0.1"]) {
      expect(stored).not.toContain(text);
    }
  });

  it("writes once a minute, and splits the days at midnight UTC", async () => {
    for (let i = 0; i < 500; i++) countPlaygroundTry("free", "sorted");
    vi.setSystemTime(new Date("2026-12-25T00:00:10Z"));
    countPlaygroundTry("free", "sorted");
    expect(executeRaw).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    await vi.waitFor(() => expect(executeRaw).toHaveBeenCalledTimes(2));
    expect(written()).toEqual([
      ["2026-12-24", "free_sorted", 500],
      ["2026-12-25", "free_sorted", 1],
    ]);
  });

  it("logs a failed write and does not throw", async () => {
    executeRaw.mockRejectedValueOnce(new Error("db down"));
    countPlaygroundTry("free", "sorted");
    await expect(flushPlaygroundCounts()).resolves.toBeUndefined();
    expect(logDbFailure).toHaveBeenCalledOnce();
  });

  it("is not an event a client may post", () => {
    expect(ANALYTICS_EVENTS as readonly string[]).not.toContain(PLAYGROUND_DAY_EVENT);
  });
});
