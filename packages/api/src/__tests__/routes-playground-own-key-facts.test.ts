/**
 * A visitor's own key on the facts sort (PLAYGROUND_FACTS_ENABLED): the same
 * steps, policy and question as the key-free sort. The real route and sort run;
 * only the model call is replaced.
 */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletion = vi.hoisted(() => vi.fn());
const judgeEmail = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", () => ({ JUDGE_MODEL: "claude-haiku-5-5", createCompletion }));
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail }));
// The daily counts and spending: an empty row.
vi.mock("../db.js", () => ({
  prisma: { $executeRaw: async () => 1, $queryRaw: async () => [] },
}));
vi.mock("../config.js", async (original) => ({
  ...(await original<typeof import("../config.js")>()),
  PLAYGROUND_NO_KEY_DEMO_ENABLED: true,
  DEMO_DAILY_BUDGET_CENTS: 100,
}));

import { PLAYGROUND_FACTS_TIMEOUT_MS } from "../judge/v3/playground-facts.js";
import { paramsFor } from "../judge/v3/playground-own-key.js";
import { _resetPlaygroundDemoState, playgroundRoutes } from "../routes/playground.js";

const KEY = "sk-ant-api03-supersecret-do-not-leak-1234567890";
const MAIL = {
  from: "Harbor Bank <alerts@harborbank.example>",
  subject: "Transfer on hold",
  snippet: "Review this transfer in the app by 5pm today.",
  timeZone: "Asia/Seoul",
};
const FACTS = {
  asks: [{ kind: "review", object: "transfer", due: null, evidence: "Review this transfer" }],
  addressedTo: "me_direct",
  threadTurn: "none",
  event: null,
  transaction: null,
  risk: ["security_alert"],
  kind: "notification",
  ambiguous: false,
};
const answer = (content: string | null, model = "claude-haiku-5-5") => ({
  model,
  choices: [{ message: { content } }],
  usage: { prompt_tokens: 3000, completion_tokens: 200 },
});
const refused = (status: number, message: string) => Object.assign(new Error(message), { status });

let logged: string[] = [];
const spies: Array<{ mockRestore: () => void }> = [];

beforeEach(() => {
  vi.stubEnv("PLAYGROUND_FACTS_ENABLED", "true");
  vi.stubEnv("PLAYGROUND_SENDER_QUESTION", "true");
  _resetPlaygroundDemoState();
  createCompletion.mockReset();
  judgeEmail.mockReset();
  logged = [];
  for (const level of ["log", "warn", "error"] as const) {
    spies.push(
      vi.spyOn(console, level).mockImplementation((...args) => {
        logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      }),
    );
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const spy of spies.splice(0)) spy.mockRestore();
});

async function sort(payload: Record<string, unknown>) {
  const app = Fastify();
  await app.register(playgroundRoutes, { prefix: "/api/playground" });
  const res = await app.inject({ method: "POST", url: "/api/playground/classify", payload });
  await app.close();
  return res;
}
const own = (over: Record<string, unknown> = {}) =>
  sort({ ...MAIL, provider: "anthropic", apiKey: KEY, model: "claude-opus-5-5", ...over });

describe("a sort on the visitor's own key", () => {
  it.each([
    "v3.1",
    "v3.3",
    "v3.5",
  ])("gives the same lane, reasons and question as the key-free sort (%s)", async (version) => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", version);
    createCompletion.mockResolvedValue(answer(JSON.stringify(FACTS)));
    const free = await sort(MAIL);
    const mine = await own();
    expect(free.statusCode).toBe(200);
    expect(mine.json()).toEqual(free.json());
    expect(mine.json()).toMatchObject({ engine: "facts", policyVersion: version });
    expect(mine.json().ifSenderKnown.address).toBe("alerts@harborbank.example");
    expect(judgeEmail).not.toHaveBeenCalled();
  });

  it("runs on the visitor's key and model, walled off from the server's, and names the model", async () => {
    createCompletion.mockResolvedValue(answer(JSON.stringify(FACTS), "claude-opus-5-5"));
    const res = await own();
    expect(res.json().model).toBe("claude-opus-5-5");
    const [params, options] = createCompletion.mock.calls[0];
    expect(params.model).toBe("claude-opus-5-5");
    expect(options.credentials).toEqual({
      anthropicApiKey: KEY,
      openAiApiKey: null,
      geminiApiKey: null,
      quotaScope: "playground",
      playgroundOnly: true,
    });
    expect(res.body).not.toContain(KEY);
    expect(logged.join("\n")).not.toContain(KEY);
  });

  it("does not use up the free sorts", async () => {
    createCompletion.mockResolvedValue(answer(JSON.stringify(FACTS)));
    for (let i = 0; i < 4; i++) expect((await own()).statusCode).toBe(200);
    expect((await sort(MAIL)).statusCode).toBe(200);
  });

  it("a wrong key: one call, the provider's words without the key, no lane", async () => {
    createCompletion.mockRejectedValue(refused(401, `401 invalid x-api-key ${KEY}`));
    const res = await own();
    expect(res.statusCode).toBe(502);
    expect(res.json()).toMatchObject({ error: "model_failed" });
    expect(res.json().detail).toContain("401 invalid x-api-key");
    expect(res.json()).not.toHaveProperty("tier");
    expect(createCompletion).toHaveBeenCalledOnce();
    expect(res.body + logged.join("\n")).not.toContain(KEY);
    expect(judgeEmail).not.toHaveBeenCalled();
  });

  it.each([
    ["refuses", null],
    ["writes prose", "I'm sorry, I can't help with that."],
    ["gives other JSON", '{"tier":"PUSH"}'],
  ])("a model that %s: says so, shows no lane, never asks the old judge", async (_name, content) => {
    createCompletion.mockResolvedValue(answer(content));
    const res = await own();
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "model_unreadable", model: "claude-opus-5-5" });
    expect(createCompletion.mock.calls.length).toBeLessThanOrEqual(4);
    expect(judgeEmail).not.toHaveBeenCalled();
  });

  it("a model that never answers ends in time, without a retry", async () => {
    const stop = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(stop.signal);
    createCompletion.mockImplementation(() => new Promise(() => {}));
    const pending = own();
    await vi.waitFor(() => expect(createCompletion).toHaveBeenCalledOnce());
    stop.abort();
    const res = await pending;
    expect(timeout).toHaveBeenCalledWith(PLAYGROUND_FACTS_TIMEOUT_MS);
    expect(res.statusCode).toBe(504);
    expect(res.json()).toEqual({ error: "model_timeout" });
    timeout.mockRestore();
  });

  it("makes at most five calls, whatever fails", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.3");
    const mail = { from: "Dana <dana@a.example>", subject: "Outside", snippet: "I'm at the door." };
    const person = { ...FACTS, risk: [], asks: [], kind: "personal" };
    createCompletion
      .mockRejectedValueOnce(refused(500, "upstream"))
      .mockResolvedValueOnce(answer("not json"))
      .mockRejectedValueOnce(refused(500, "upstream"))
      .mockResolvedValueOnce(answer(JSON.stringify(person)))
      .mockResolvedValue(answer("not json"));
    expect((await own(mail)).statusCode).toBe(200);
    expect(createCompletion).toHaveBeenCalledTimes(5);
  });

  it.each([
    ["empty", answer("")],
    ["unreadable", answer("sure!")],
    ["refused", refused(429, "slow down")],
  ])("a follow-up question left %s: the lane, marked incomplete", async (_name, second) => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.3");
    const mail = { from: "Dana <dana@a.example>", subject: "Outside", snippet: "I'm at the door." };
    const person = { ...FACTS, risk: [], asks: [], kind: "personal" };
    createCompletion.mockResolvedValueOnce(answer(JSON.stringify(person)));
    if (second instanceof Error) createCompletion.mockRejectedValueOnce(second);
    else createCompletion.mockResolvedValueOnce(second);
    const res = await own(mail);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ tier: "QUEUE", incomplete: true });
  });

  it("a follow-up question answered with nothing to add is complete", async () => {
    vi.stubEnv("JUDGE_V3_POLICY_VERSION", "v3.3");
    const mail = { from: "Dana <dana@a.example>", subject: "Hi", snippet: "How was the trip?" };
    const person = { ...FACTS, risk: [], asks: [], kind: "personal" };
    createCompletion
      .mockResolvedValueOnce(answer(JSON.stringify(person)))
      .mockResolvedValueOnce(answer('{"minutes":null,"evidence":""}'));
    expect((await own(mail)).json()).not.toHaveProperty("incomplete");
  });

  it("two at once for one visitor, twenty for all; a place is given back", async () => {
    const waiting: Array<(v: unknown) => void> = [];
    createCompletion.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    vi.stubEnv("CLIENT_IP_SOURCE", "x-forwarded-for");
    const app = Fastify({ trustProxy: true });
    await app.register(playgroundRoutes, { prefix: "/api/playground" });
    const from = (ip: string) =>
      app.inject({
        method: "POST",
        url: "/api/playground/classify",
        headers: { "x-forwarded-for": ip },
        payload: { ...MAIL, provider: "anthropic", apiKey: KEY, model: "claude-opus-5-5" },
      });
    const running = Array.from({ length: 20 }, (_, i) => from(`198.51.100.${i >> 1}`));
    await vi.waitFor(() => expect(waiting).toHaveLength(20));
    for (const ip of ["198.51.100.0", "203.0.113.9"]) {
      const refusedNow = await from(ip);
      expect(refusedNow.statusCode).toBe(429);
      expect(refusedNow.json()).toEqual({ error: "own_key_busy" });
    }
    for (const done of waiting.splice(0)) done(answer(JSON.stringify(FACTS)));
    for (const res of await Promise.all(running)) expect(res.statusCode).toBe(200);
    const next = from("198.51.100.0");
    await vi.waitFor(() => expect(waiting).toHaveLength(1));
    waiting[0](answer(JSON.stringify(FACTS)));
    expect((await next).statusCode).toBe(200);
    await app.close();
  });

  it("with the switch off, the own-key sort is what it was", async () => {
    vi.stubEnv("PLAYGROUND_FACTS_ENABLED", "false");
    const verdict = { tier: "QUEUE", reason: "x", features: {}, source: "llm" };
    judgeEmail.mockResolvedValue(verdict);
    const res = await own();
    expect(res.json()).toEqual(verdict);
    expect(createCompletion).not.toHaveBeenCalled();
  });
});

describe("what each provider is asked", () => {
  const params = {
    model: "m",
    messages: [{ role: "user" as const, content: "x" }],
    max_tokens: 1500,
    temperature: 0,
    response_format: {
      type: "json_schema" as const,
      json_schema: { name: "record_facts", schema: {}, strict: true },
    },
  };

  it("Anthropic: the request the key-free sort makes", () => {
    expect(paramsFor("anthropic", params)).toBe(params);
  });

  it("OpenAI: the current limit field with room for reasoning, and no temperature", () => {
    const sent = paramsFor("openai", params);
    expect(sent).not.toHaveProperty("max_tokens");
    expect(sent).not.toHaveProperty("temperature");
    expect(sent.max_completion_tokens).toBeGreaterThan(1500);
    expect(sent.response_format).toEqual(params.response_format);
  });

  it("Gemini: room for its thinking, and the schema as text: its adapter sends only messages", () => {
    const sent = paramsFor("gemini", params);
    expect(sent.max_tokens).toBeGreaterThan(1500);
    expect(sent.messages).toHaveLength(2);
    expect(sent.messages[0].content).toContain('"addressedTo"');
    const short = { ...params, response_format: { type: "json_object" as const } };
    expect(paramsFor("gemini", short)).toEqual({ ...short, max_tokens: sent.max_tokens });
  });
});
