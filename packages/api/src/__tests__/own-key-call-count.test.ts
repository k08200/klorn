/**
 * Calls the user's own provider key serves cost Klorn nothing, so they take
 * nothing from the daily call count (docs/design/pricing-tiers.md). Once
 * Klorn's key stands in for a broken one, the call is an ordinary call: it is
 * counted, gated and pre-billed like anyone's.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ENV = [
  "LLM_USER_FOREGROUND_DAILY_CAP",
  "LLM_USER_BACKGROUND_DAILY_CAP",
  "LLM_OWN_KEY_DAILY_BRAKE",
  "LLM_USER_RPM",
  "LLM_USAGE_LOG_DISABLED",
  "DAILY_COST_CAP_CENTS",
  "GLOBAL_DAILY_COST_CAP_CENTS",
  "PAYWALL_ENABLED",
] as const;
const original = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

const ledger = { user: 0, global: 0 };
const captured = vi.fn();

function provider(scope: string, ownedByUser: boolean, call: () => Promise<unknown>) {
  return {
    name: "anthropic",
    quotaKey: `anthropic:${scope}`,
    client: null,
    defaultModel: "claude-haiku-5-5",
    supportsTools: true,
    resolveModel: (m: string) => m,
    call: vi.fn(call),
    ownedByUser,
  };
}

const answer = async () => ({ choices: [{ message: { content: "ok" } }] });
const rejected = async () => {
  throw Object.assign(new Error("invalid x-api-key"), { status: 401 });
};

let chain: ReturnType<typeof provider>[] = [];

beforeEach(() => {
  vi.resetModules();
  ledger.user = 0;
  ledger.global = 0;
  captured.mockClear();
  process.env.LLM_USER_FOREGROUND_DAILY_CAP = "2";
  process.env.LLM_USER_BACKGROUND_DAILY_CAP = "2";
  process.env.LLM_OWN_KEY_DAILY_BRAKE = "5";
  process.env.LLM_USER_RPM = "1000";
  process.env.LLM_USAGE_LOG_DISABLED = "true";
  process.env.DAILY_COST_CAP_CENTS = "100";
  process.env.GLOBAL_DAILY_COST_CAP_CENTS = "5000";
  delete process.env.PAYWALL_ENABLED;
  vi.doMock("../sentry.js", () => ({ captureError: captured }));
  vi.doMock("../billing/cost-trip-alert.js", () => ({ notifyCostCapTrip: vi.fn() }));
  vi.doMock("../providers/index.js", () => ({
    getProvider: () => null,
    getProviderChain: () => chain,
  }));
  vi.doMock("../db.js", () => ({
    prisma: {
      user: { findUnique: async () => null },
      llmCostLedger: {
        findUnique: async () => ({ cents: ledger.user }),
        upsert: async () => ({ cents: ledger.user }),
      },
      globalCostLedger: {
        findUnique: async () => ({ microCents: ledger.global * 10_000 }),
        upsert: vi.fn(async () => ({ microCents: ledger.global * 10_000 })),
      },
    },
    db: {},
  }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const k of ENV) {
    if (original[k] === undefined) delete process.env[k];
    else process.env[k] = original[k];
  }
  vi.restoreAllMocks();
});

const params = {
  model: "claude-haiku-5-5",
  messages: [{ role: "user" as const, content: "hi" }],
};

async function load() {
  const { createCompletion, createVisionCompletion } = await import("../llm/openai.js");
  const { getUserUsage } = await import("../billing/quota-limiter.js");
  return {
    ask: (priority: "foreground" | "background" = "foreground") =>
      createCompletion(params, { userId: "u1", priority }),
    look: () => createVisionCompletion(params, { userId: "u1" }),
    usage: () => getUserUsage("u1"),
  };
}

describe("a call the user's own key serves", () => {
  it.each([
    "foreground",
    "background",
  ] as const)("takes nothing from the daily %s count", async (priority) => {
    chain = [provider("user:u1", true, answer), provider("env", false, answer)];
    const { ask, usage } = await load();
    for (let i = 0; i < 4; i++) await ask(priority);
    expect(usage().dailyUsed).toBe(0);
    expect(chain[1].call).not.toHaveBeenCalled();
  });

  it("takes nothing from the count for pictures either", async () => {
    chain = [provider("user:u1", true, answer), provider("env", false, answer)];
    const { look, usage } = await load();
    for (let i = 0; i < 4; i++) await look();
    expect(usage().dailyUsed).toBe(0);
  });

  it("is stopped only by the high brake, which is reported once", async () => {
    chain = [provider("user:u1", true, answer)];
    const { ask } = await load();
    for (let i = 0; i < 5; i++) await ask();
    for (let i = 0; i < 3; i++) {
      await expect(ask()).rejects.toMatchObject({ name: "UserRateLimitedError", reason: "daily" });
    }
    // The other kind of work has its own brake.
    await expect(ask("background")).resolves.toBeDefined();
    const trips = captured.mock.calls.filter(
      ([, ctx]) => (ctx as { tags?: { scope?: string } })?.tags?.scope === "quota.own_key_brake",
    );
    expect(trips).toHaveLength(1);
  });
});

describe("Klorn's key standing in for a broken own key", () => {
  beforeEach(() => {
    chain = [provider("user:u1", true, rejected), provider("env", false, answer)];
  });

  it("is counted once and stops at the plan's daily count", async () => {
    const { ask, usage } = await load();
    await ask();
    await ask();
    expect(usage().foregroundDailyUsed).toBe(2);
    await expect(ask()).rejects.toMatchObject({ name: "UserRateLimitedError", reason: "daily" });
    expect(chain[1].call).toHaveBeenCalledTimes(2);
  });

  it("counts a call that waited its turn in the background once", async () => {
    const { ask, usage } = await load();
    await ask("background");
    expect(usage().backgroundDailyUsed).toBe(1);
  });

  it("does not run past Klorn's ceiling for everyone", async () => {
    ledger.global = 5000;
    const { ask } = await load();
    await expect(ask()).rejects.toMatchObject({ name: "DailyCostCapExceededError" });
    expect(chain[1].call).not.toHaveBeenCalled();
  });

  it("counts from the start while the key is known to be cooling down", async () => {
    chain[0] = provider("user:u1", true, answer);
    const { markKeyLimited } = await import("../llm/model-fallback.js");
    markKeyLimited("anthropic:user:u1");
    const { ask, usage } = await load();
    await ask();
    expect(usage().foregroundDailyUsed).toBe(1);
    expect(chain[0].call).not.toHaveBeenCalled();
    expect(chain[1].call).toHaveBeenCalledTimes(1);
  });
});

it("leaves a user without a key exactly as before", async () => {
  chain = [provider("env", false, answer)];
  const { ask, usage } = await load();
  await ask();
  await ask();
  expect(usage().foregroundDailyUsed).toBe(2);
  await expect(ask()).rejects.toMatchObject({ name: "UserRateLimitedError" });
});
