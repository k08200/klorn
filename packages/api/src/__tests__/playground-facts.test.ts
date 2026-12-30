import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../llm/openai.js", () => ({
  JUDGE_MODEL: "claude-haiku-5-5",
  createCompletion: () => {
    throw new Error("the test must inject its own model");
  },
}));

import { CLASSIFY_TIMEOUT_SECONDS } from "../../../web/src/app/playground/classify-wire";
import {
  isPlaygroundFactsEnabled,
  judgePlaygroundFacts,
  PLAYGROUND_FACTS_TIMEOUT_MS,
} from "../judge/v3/playground-facts.js";
import { POLICY_VERSION } from "../judge/v3/policy.js";

const NOW = new Date("2026-12-24T17:00:00Z");
const MAIL = {
  from: "Dana Lee <dana@example.com>",
  subject: "Contract for today",
  body: "Can you sign the contract by 5pm today? Thanks, Dana",
  timeZone: "America/Los_Angeles",
};
const FACTS = {
  asks: [
    {
      kind: "decide",
      object: "sign the contract",
      due: "2026-12-24T17:00:00-08:00",
      evidence: "sign the contract by 5pm today",
    },
  ],
  addressedTo: "me_direct",
  threadTurn: "mine_to_reply",
  event: null,
  transaction: null,
  risk: [] as string[],
  kind: "work_thread",
  ambiguous: false,
};

const answering = (content: string) =>
  vi.fn(async (_params: { messages: Array<{ content?: unknown }> }) => ({
    model: "claude-haiku-5-5",
    choices: [{ message: { content } }],
  }));
const judge = (
  complete: unknown,
  mail: Partial<Record<keyof typeof MAIL, string | undefined>> = {},
  signal?: AbortSignal,
) =>
  judgePlaygroundFacts({ ...MAIL, ...mail } as never, {
    now: NOW,
    complete: complete as never,
    ...(signal ? { signal } : {}),
  });
const run = async (complete: unknown, mail: Partial<typeof MAIL> = {}) =>
  (await judge(complete, mail)).verdict;
const promptOf = (complete: ReturnType<typeof answering>) =>
  JSON.stringify(complete.mock.calls[0]?.[0].messages);

afterEach(() => vi.unstubAllEnvs());

describe("the playground on facts and policy v3", () => {
  it("is off unless the flag is set", () => {
    expect(isPlaygroundFactsEnabled({})).toBe(false);
    expect(isPlaygroundFactsEnabled({ PLAYGROUND_FACTS_ENABLED: "false" })).toBe(false);
    expect(isPlaygroundFactsEnabled({ PLAYGROUND_FACTS_ENABLED: "true" })).toBe(true);
  });

  it("shows the facts already read when the deadline question is slow, at an unknown cost", async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const facts = { ...FACTS, asks: [{ ...FACTS.asks[0], due: null }] };
      const usage = { prompt_tokens: 1000, completion_tokens: 100 };
      const complete = vi
        .fn()
        .mockResolvedValueOnce({
          model: "claude-haiku-5-5",
          choices: [{ message: { content: JSON.stringify(facts) } }],
          usage,
        })
        .mockReturnValueOnce(new Promise(() => {}));
      const pending = judgePlaygroundFacts(MAIL, {
        now: NOW,
        complete: complete as never,
        deadlineQuestion: true,
        signal: new AbortController().signal,
      });
      await vi.advanceTimersByTimeAsync(PLAYGROUND_FACTS_TIMEOUT_MS - 1);
      const r = await pending;
      expect(complete).toHaveBeenCalledTimes(2);
      expect(r.verdict?.source).toBe("facts");
      expect(r.costUsd).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns the lane, the deciding reason with its quote, and no made-up relationship", async () => {
    const verdict = await run(answering(JSON.stringify(FACTS)));
    expect(verdict).toMatchObject({
      engine: "facts",
      tier: "PUSH",
      source: "facts",
      model: "claude-haiku-5-5",
      policyVersion: POLICY_VERSION,
      timeZone: "America/Los_Angeles",
      timeZoneFallback: false,
    });
    expect(verdict?.reasons[0]).toMatchObject({
      code: "ask_due_soon",
      evidence: "sign the contract by 5pm today",
      evidenceIn: "body",
    });
    expect(verdict?.reasons.map((r) => r.code)).not.toContain("relationship");
  });

  it("never interrupts for a suspected scam", async () => {
    const verdict = await run(answering(JSON.stringify({ ...FACTS, risk: ["phishing_suspect"] })));
    expect(verdict?.tier).toBe("QUEUE");
    expect(verdict?.reasons.some((r) => r.params.risk === "phishing_suspect")).toBe(true);
  });

  it("reads the policy version from the live judge's setting", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.0");
    expect((await run(answering(JSON.stringify(FACTS))))?.policyVersion).toBe("v3.0");
  });

  it("gives the model the visitor's zone", async () => {
    const complete = answering(JSON.stringify(FACTS));
    await run(complete);
    expect(promptOf(complete)).toContain("America/Los_Angeles");
  });

  it.each([
    undefined,
    "",
    "Mars/Base",
    "+09:00",
    "UTC\nzone injection",
  ])("falls back to UTC for the zone %j and says so", async (timeZone) => {
    const complete = answering(JSON.stringify(FACTS));
    const { verdict } = await judge(complete, { timeZone });
    expect(verdict).toMatchObject({ timeZone: "UTC", timeZoneFallback: true });
    expect(promptOf(complete)).not.toContain("zone injection");
  });

  it("gives no verdict when the model never answers usably, after at most four calls", async () => {
    const malformed = answering("not json");
    expect(await run(malformed)).toBeNull();
    expect(malformed).toHaveBeenCalledTimes(2);
    const down = vi.fn(async () => {
      throw new Error("down");
    });
    expect(await run(down)).toBeNull();
    expect(down.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it("files clear marketing without a model and names none", async () => {
    const complete = answering("{}");
    const verdict = await run(complete, { subject: "(광고) 주말 할인" });
    expect(verdict).toMatchObject({ tier: "SILENT", source: "fast-path", model: null });
    expect(complete).not.toHaveBeenCalled();
  });

  it("runs in the foreground, with the SDK's own retries off", async () => {
    const complete = answering(JSON.stringify(FACTS));
    await run(complete);
    expect(complete.mock.calls[0]?.[1 as never]).toMatchObject({
      priority: "foreground",
      request: { maxRetries: 0, signal: expect.any(AbortSignal) },
    });
  });

  it("ends when its time is up, even if the model never answers, and starts no retry", async () => {
    expect(PLAYGROUND_FACTS_TIMEOUT_MS / 1000).toBeLessThan(CLASSIFY_TIMEOUT_SECONDS);
    const stop = new AbortController();
    const hanging = vi.fn(() => new Promise(() => {}));
    const sort = judge(hanging, {}, stop.signal);
    stop.abort();
    expect(await sort).toEqual({ verdict: null, costUsd: null });
    expect(hanging).toHaveBeenCalledOnce();
  });

  describe("cost", () => {
    const usage = { prompt_tokens: 3000, completion_tokens: 200 };
    const answer = (content: string, withUsage = true) => ({
      model: "claude-haiku-5-5",
      choices: [{ message: { content } }],
      ...(withUsage ? { usage } : {}),
    });
    // createCompletion reports the serving model; the price is looked up by it.
    const serving = (...answers: Array<ReturnType<typeof answer> | Error>) => {
      const queue = [...answers];
      return async () => {
        const next = queue.shift();
        if (!next || next instanceof Error) throw next ?? new Error("none left");
        return next;
      };
    };
    const good = answer(JSON.stringify(FACTS));

    it("is the real token cost, both answers included", async () => {
      const one = (await judge(serving(good))).costUsd;
      const two = (await judge(serving(answer("not json"), good))).costUsd;
      expect(one).toBeGreaterThan(0);
      expect(two).toBeCloseTo((one ?? 0) * 2, 10);
    });

    it("is unknown when any call has no token count", async () => {
      expect((await judge(serving(answer(JSON.stringify(FACTS), false)))).costUsd).toBeNull();
      expect((await judge(serving(new Error("timeout"), good))).costUsd).toBeNull();
      expect((await judge(serving(answer("no"), answer("no")))).costUsd).toBeNull();
    });

    it("is nothing when a rule decided", async () => {
      expect((await judge(serving(), { subject: "(광고) 주말 할인" })).costUsd).toBe(0);
    });
  });
});
