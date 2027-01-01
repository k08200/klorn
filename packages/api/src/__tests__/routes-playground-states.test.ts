/**
 * The playground by the four states (FOUR_STATES_ENABLED on for everyone). The real route,
 * reading and rules run; only the model call is replaced.
 */
import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletion = vi.hoisted(() => vi.fn());
const judgeEmail = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", () => ({ JUDGE_MODEL: "claude-haiku-5-5", createCompletion }));
vi.mock("../judge/poc-judge.js", () => ({ judgeEmail }));
vi.mock("../db.js", () => ({
  prisma: { $executeRaw: async () => 1, $queryRaw: async () => [] },
}));
vi.mock("../config.js", async (original) => ({
  ...(await original<typeof import("../config.js")>()),
  PLAYGROUND_NO_KEY_DEMO_ENABLED: true,
  DEMO_DAILY_BUDGET_CENTS: 100,
}));

import { _resetPlaygroundDemoState, playgroundRoutes } from "../routes/playground.js";

const MAIL = {
  from: "Mina Park <mina@partner.example>",
  subject: "How many seats?",
  snippet: "Please tell me how many seats you need by tomorrow noon.",
  timeZone: "Asia/Seoul",
  language: "ko",
};
const answers = (said: object | string) =>
  createCompletion.mockResolvedValueOnce({
    model: "claude-haiku-5-5",
    choices: [{ message: { content: typeof said === "string" ? said : JSON.stringify(said) } }],
  });
const mine = { why: "asks", situation: 1, matter: null, state: "mine", send: "tap", ring: true };

async function post(path: string, payload: object) {
  const app = Fastify();
  await app.register(playgroundRoutes, { prefix: "/api/playground" });
  const res = await app.inject({ method: "POST", url: `/api/playground/${path}`, payload });
  await app.close();
  return res;
}

beforeEach(() => {
  vi.stubEnv("FOUR_STATES_ENABLED", "true");
  vi.stubEnv("PLAYGROUND_FACTS_ENABLED", "true");
  _resetPlaygroundDemoState();
  createCompletion.mockReset();
  judgeEmail.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/playground/classify by the four states", () => {
  it("one call, and the state with its reason in the visitor's language; no lane", async () => {
    answers(mine);
    const res = await post("classify", MAIL);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({
      engine: "states",
      state: "mine",
      why: "시간을 하나 골라 답하면 돼요",
      rings: true,
      model: "claude-haiku-5-5",
    });
    expect(createCompletion).toHaveBeenCalledTimes(1);
    expect(judgeEmail).not.toHaveBeenCalled();
    expect(createCompletion.mock.calls[0][1]).toMatchObject({ request: { maxRetries: 0 } });
  });

  it("an answer that cannot be used is a failure, never a guess", async () => {
    answers("sorry, no");
    expect((await post("classify", MAIL)).statusCode).toBe(502);
    createCompletion.mockRejectedValueOnce(new Error("down"));
    expect((await post("classify", MAIL)).statusCode).toBe(502);
  });

  it("nobody checked the sender, so nothing is finished", async () => {
    answers({ ...mine, situation: 2, state: "done", ring: false });
    expect((await post("classify", MAIL)).json()).toMatchObject({ state: "see", rings: false });
  });

  it("a visitor's own key and model are used, and only those", async () => {
    answers(mine);
    const key = "sk-ant-api03-made-up-key-123456";
    const res = await post("classify", { ...MAIL, apiKey: key, model: "claude-haiku-5-5" });
    expect(res.statusCode, res.body).toBe(200);
    expect(createCompletion.mock.calls[0][1].credentials).toMatchObject({
      anthropicApiKey: key,
      playgroundOnly: true,
    });
  });

  it("only a flag that is on for everyone changes the public page", async () => {
    vi.stubEnv("FOUR_STATES_ENABLED", "cohort");
    vi.stubEnv("PLAYGROUND_FACTS_ENABLED", "false");
    judgeEmail.mockResolvedValueOnce({ tier: "QUEUE", reason: "r", features: {}, source: "llm" });
    expect((await post("classify", MAIL)).json()).toMatchObject({ tier: "QUEUE" });
  });

  it("takes which state was right", async () => {
    const pair = { predictedState: "see", correctState: "mine", source: "states" };
    expect((await post("feedback", pair)).statusCode).toBe(200);
    expect((await post("feedback", { predictedState: "see" })).statusCode).toBe(400);
  });
});
