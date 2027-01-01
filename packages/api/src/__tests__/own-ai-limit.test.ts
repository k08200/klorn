/**
 * The weekly AI limit a user sets for themselves. When it is reached chat waits
 * and mail sorting goes on in the recommended sorting model: for people on
 * Klorn's key as a share of their plan's limit, for people with their own key
 * in dollars or tokens on that key.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ownKeyLimitFrom,
  parseAiShare,
  shareChoices,
  typedLimit,
} from "../../../web/src/lib/ai-share";
import { signToken } from "../auth.js";

const NOW = new Date("2026-12-31T15:00:00.000Z");
const DEAR = "claude-opus-4-8";
const SORTING = "claude-haiku-5-5";

let account: Record<string, unknown> = {};
let used = { week: 0, keyCents: 0, keyTokens: 0 };
const update = vi.fn();
const aggregate = vi.fn();
const call = vi.fn(async (_params: unknown, _model: string) => ({
  choices: [{ message: { content: "ok" } }],
}));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("AI_WEEKLY_LIMIT_ENABLED", "true");
  vi.stubEnv("PAYWALL_ENABLED", "true");
  vi.stubEnv("LLM_USAGE_LOG_DISABLED", "");
  account = { id: "u1", plan: "PRO", role: "USER", anthropicApiKey: null, geminiApiKey: null };
  used = { week: 0, keyCents: 0, keyTokens: 0 };
  update.mockImplementation(async (q: { data: Record<string, unknown> }) =>
    Object.assign(account, q.data),
  );
  aggregate.mockImplementation(async () => ({
    _sum: { costMicroCents: used.keyCents * 10_000, totalTokens: used.keyTokens },
  }));
  const prisma = {
    user: { findUnique: async () => account, update },
    llmCostLedger: {
      findMany: async () => [{ dayKey: "2026-12-28", cents: used.week }],
      upsert: async () => ({ cents: 0 }),
    },
    llmUsageLog: { aggregate, create: async () => ({}) },
    globalCostLedger: {
      findUnique: async () => ({ microCents: 0 }),
      upsert: async () => ({ microCents: 0 }),
    },
  };
  vi.doMock("../db.js", () => ({ prisma, db: prisma }));
  vi.doMock("../sentry.js", () => ({ captureError: vi.fn() }));
  vi.doMock("../crypto-tokens.js", () => ({ decryptOptional: (v: string | null) => v }));
  vi.doMock("../billing/cost-trip-alert.js", () => ({ notifyCostCapTrip: vi.fn() }));
  vi.doMock("../providers/index.js", () => ({
    getProvider: () => null,
    getProviderChain: (credentials?: { anthropicApiKey?: string | null }) =>
      [credentials?.anthropicApiKey ? "user:u1" : null, "env"]
        .filter((scope): scope is string => scope !== null)
        .map((scope) => ({
          name: "anthropic",
          quotaKey: `anthropic:${scope}`,
          supportsTools: true,
          resolveModel: (m: string) => m,
          call: (params: unknown, model: string) => call(params, `${scope} ${model}`),
          ownedByUser: scope !== "env",
        })),
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function ask(model: string, reserved: boolean) {
  const { createCompletion } = await import("../llm/openai.js");
  const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
  await createCompletion(
    { model, messages: [{ role: "user", content: "hi" }] },
    { userId: "u1", reserved, credentials: await getUserLlmCredentials("u1") },
  );
  return call.mock.calls.at(-1)?.[1];
}
const chat = () => ask(DEAR, false);
const sort = (model = SORTING) => ask(model, true);

describe("a share of the plan's limit", () => {
  it("changes nothing until it is reached", async () => {
    account.aiOwnSharePercent = 50;
    used.week = 349;
    expect(await sort(DEAR)).toBe(`env ${DEAR}`);
  });

  it("makes chat wait and lets sorting go on in the recommended model", async () => {
    account.aiOwnSharePercent = 50;
    used.week = 350;
    await expect(chat()).rejects.toMatchObject({ code: "OWN_AI_LIMIT" });
    expect(await sort(DEAR)).toBe(`env ${SORTING}`);
  });

  it("does not let sorting past the plan's own limit", async () => {
    account.aiOwnSharePercent = 50;
    used.week = 700;
    await expect(sort()).rejects.toMatchObject({ code: "WEEKLY_COST_CAP" });
  });

  it("is not read while the flag is off", async () => {
    vi.stubEnv("AI_WEEKLY_LIMIT_ENABLED", "");
    account.aiOwnSharePercent = 1;
    const { checkCostGate } = await import("../billing/cost-guard.js");
    const { prisma } = await import("../db.js");
    Object.assign(prisma.llmCostLedger, { findUnique: async () => ({ cents: 90 }) });
    expect(await checkCostGate("u1")).toMatchObject({ allowed: true, capCents: 100 });
  });
});

describe("a limit on the user's own key", () => {
  beforeEach(() => {
    account.anthropicApiKey = "sk-own";
  });

  it.each([
    ["dollars", { aiOwnKeyWeeklyCents: 200 }, { keyCents: 199.9 }, { keyCents: 200 }],
    ["tokens", { aiOwnKeyWeeklyTokens: 5_000 }, { keyTokens: 4_999 }, { keyTokens: 5_000 }],
  ])("in %s: the key is used up to it and not past it", async (_unit, limit, before, after) => {
    Object.assign(account, limit);
    Object.assign(used, before);
    expect(await chat()).toBe(`user:u1 ${DEAR}`);
    const { __resetOwnKeyUseForTest } = await import("../billing/own-ai-limit.js");
    __resetOwnKeyUseForTest();
    Object.assign(used, after);
    call.mockClear();
    await expect(chat()).rejects.toMatchObject({ code: "OWN_AI_LIMIT" });
    expect(call).not.toHaveBeenCalled();
    // Sorting never stops: on Klorn's key, in the recommended model.
    expect(await sort(DEAR)).toBe(`env ${SORTING}`);
  });

  it("counts this week's calls on that key only, and asks once for many calls", async () => {
    account.aiOwnKeyWeeklyCents = 200;
    await chat();
    await chat();
    expect(aggregate).toHaveBeenCalledTimes(1);
    expect(aggregate.mock.calls[0]?.[0].where).toEqual({
      userId: "u1",
      ownedByUser: true,
      createdAt: { gte: new Date("2026-12-28T00:00:00.000Z") },
    });
  });

  it("holds the key back when its use cannot be read", async () => {
    account.aiOwnKeyWeeklyCents = 200;
    aggregate.mockRejectedValue(new Error("db down"));
    await expect(chat()).rejects.toMatchObject({ code: "OWN_AI_LIMIT" });
  });
});

describe("the setting", () => {
  const headers = { authorization: `Bearer ${signToken({ userId: "u1", email: "u@e.com" })}` };
  async function request(method: "GET" | "PATCH", payload?: Record<string, unknown>) {
    vi.doMock("../auth.js", async (original) => ({
      ...(await original<typeof import("../auth.js")>()),
      requireAuth: async () => {},
      getUserId: () => "u1",
    }));
    const { tokenUsageRoutes } = await import("../routes/token-usage.js");
    const app = Fastify();
    await app.register(tokenUsageRoutes, { prefix: "/api/usage" });
    const url = method === "GET" ? "/api/usage/share" : "/api/usage/limit";
    const res = await app.inject({ method, url, headers, ...(payload ? { payload } : {}) });
    await app.close();
    return res;
  }

  it("keeps a share, shows the bar against it, and takes it away again", async () => {
    used.week = 175;
    const set = await request("PATCH", { sharePercent: 50 });
    expect(set.json().share).toMatchObject({ percent: 50, ownSharePercent: 50, state: "open" });
    used.week = 350;
    expect((await request("GET")).json().share).toMatchObject({ percent: 100, state: "own_limit" });
    const removed = await request("PATCH", { sharePercent: null });
    expect(removed.json().share).toMatchObject({ percent: 50, ownSharePercent: null });
  });

  it("says nothing waits while the user's own key works past Klorn's limit", async () => {
    used.week = 700;
    expect((await request("GET")).json().share.state).toBe("used_up");
    account.anthropicApiKey = "sk-own";
    expect((await request("GET")).json().share.state).toBe("open");
    account.aiKeyFailingSince = new Date("2026-12-30T00:00:00.000Z");
    expect((await request("GET")).json().share.state).toBe("used_up");
    account.aiKeyFailingSince = null;
    Object.assign(account, { aiOwnKeyWeeklyCents: 200 });
    used = { week: 0, keyCents: 200, keyTokens: 0 };
    expect((await request("GET")).json().share.state).toBe("own_limit");
  });

  it("keeps one unit for the key, never both", async () => {
    account.anthropicApiKey = "sk-own";
    used.keyCents = 100;
    const usd = await request("PATCH", { ownKey: { unit: "usd", amount: 400 } });
    expect(usd.json().share.ownKeyUse).toEqual({
      limit: { unit: "usd", amount: 400 },
      percent: 25,
    });
    await request("PATCH", { ownKey: { unit: "tokens", amount: 5_000 } });
    expect(account).toMatchObject({ aiOwnKeyWeeklyCents: null, aiOwnKeyWeeklyTokens: 5_000 });
    await request("PATCH", { ownKey: null });
    expect(account).toMatchObject({ aiOwnKeyWeeklyCents: null, aiOwnKeyWeeklyTokens: null });
  });

  it.each([
    {},
    { sharePercent: 0 },
    { sharePercent: 100 },
    { ownKey: { unit: "usd", amount: 0 } },
    { ownKey: { unit: "tokens", amount: 10 } },
    { ownKey: { unit: "euro", amount: 500 } },
  ])("refuses %o", async (body) => {
    expect((await request("PATCH", body)).statusCode).toBe(400);
    expect(update).not.toHaveBeenCalled();
  });

  it("is not there while the flag is off", async () => {
    vi.stubEnv("AI_WEEKLY_LIMIT_ENABLED", "");
    expect((await request("PATCH", { sharePercent: 50 })).statusCode).toBe(404);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("the form", () => {
  it("reads what the user types, in dollars or tokens", () => {
    expect(ownKeyLimitFrom("usd", "12.50")).toEqual({ unit: "usd", amount: 1_250 });
    expect(ownKeyLimitFrom("tokens", "2,000,000")).toEqual({ unit: "tokens", amount: 2_000_000 });
    for (const typed of ["", "abc", "0", "-3", "1001"]) {
      expect(ownKeyLimitFrom("usd", typed), typed).toBeNull();
    }
    expect(typedLimit({ unit: "usd", amount: 1_250 })).toBe("12.5");
  });

  it("offers the share in force even when it is not a usual one", () => {
    expect(shareChoices(null)).toEqual([75, 50, 25, 10]);
    expect(shareChoices(40)).toEqual([75, 50, 40, 25, 10]);
  });

  it("ignores junk about the key", () => {
    const share = { percent: 1, resetsAt: NOW.toISOString(), state: "open", ownKey: true };
    expect(parseAiShare({ ...share, ownKeyUse: { limit: { unit: "x" } } })?.ownKeyUse).toBeNull();
  });
});
