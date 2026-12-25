/**
 * createCompletion's ownDailyLimit, through the real call counter: the call is
 * left out of the daily count mail sorting draws on.
 */

import { beforeEach, expect, it, vi } from "vitest";

vi.mock("../providers/index.js", () => ({
  getProvider: () => null,
  getProviderChain: () => [
    {
      name: "anthropic",
      quotaKey: "anthropic:env",
      client: null,
      defaultModel: "m",
      supportsTools: true,
      resolveModel: () => "m",
      call: async () => ({
        id: "x",
        object: "chat.completion",
        created: 0,
        model: "m",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: '{"sender": "other", "request": false, "sentence": ""}',
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
    },
  ],
}));
vi.mock("../llm/background-pacer.js", () => {
  const run = <T>(fn: () => Promise<T>) => fn();
  return { backgroundLlmPacer: { run, tryRun: run } };
});
vi.mock("../db.js", () => ({
  prisma: {
    globalCostLedger: { findUnique: async () => null, upsert: async () => ({ cents: 0 }) },
    llmCostLedger: {
      findUnique: async () => null,
      upsert: async () => ({ cents: 0 }),
      update: async () => ({ cents: 0 }),
    },
    llmUsageLog: { create: async () => ({}) },
  },
  db: {},
}));

import { _resetAllUserWindowsForTests, getUserUsage } from "../billing/quota-limiter.js";
import { createCompletion } from "../llm/openai.js";
import { modelReadQuoteRequest } from "../mail/quote-request-model-read.js";

const mail = {
  id: "m1",
  from: "Pat <pat@example.com>",
  subject: "Fence",
  body: "The fence blew over.",
  snippet: null,
};

beforeEach(() => _resetAllUserWindowsForTests());

it("a model read leaves the count of mail sorting at 0, and is in the per-minute window", async () => {
  const read = { userId: "u1", credentials: {}, noWait: true, ownDailyLimit: true };
  for (let i = 0; i < 3; i++) expect(await modelReadQuoteRequest(mail, read)).toBeNull();
  expect(getUserUsage("u1")).toMatchObject({ backgroundDailyUsed: 0, rpmUsed: 3 });
});

it("any other background call is counted", async () => {
  await createCompletion({ model: "m", messages: [] }, { priority: "background", userId: "u1" });
  expect(getUserUsage("u1")).toMatchObject({ backgroundDailyUsed: 1, rpmUsed: 1 });
});
