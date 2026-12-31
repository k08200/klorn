/**
 * Every paid plan may pick the dearest model, so one request can cost more than a
 * week has left. Its highest cost is held against the rest before the call: what a
 * person waits for is refused kindly, the rest goes on in the simplest model, and
 * sorting keeps its own share.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dailyCapNotice } from "../../../web/src/lib/daily-cap";
import { estimateCallCents } from "../billing/llm-usage.js";
import { costCapRefusal } from "../llm/cost-cap-refusal.js";
import { CURATED_MODEL_IDS } from "../llm/model-catalog.js";
import type { WorkKind } from "../llm/work-models.js";

const NOW = new Date("2026-12-31T15:00:00.000Z");
const HAIKU = "claude-haiku-5-5";
const DEAREST = "claude-fable-5-2";
/** Pro's week in cents (PLAN_WEEKLY_CENTS_PRO). */
const WEEK = 200;
/** 4096 tokens asked for and as many for thinking, at $40 a million: 32.8 cents. */
const ONE_CALL = 33;
const NONE = { sorting: null, summaries: null, chat: null, drafts: null, agent: null };

let account: Record<string, unknown> = {};
let used = 0;
let refusing: string | null = null;
const served: string[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("PLANS_V2_ENABLED", "true");
  vi.stubEnv("AI_MODEL_CHOICE_ENABLED", "true");
  vi.stubEnv("PAYWALL_ENABLED", "true");
  vi.stubEnv("SORTING_SHARE_PERCENT", "10");
  vi.stubEnv("LLM_USAGE_LOG_DISABLED", "true");
  account = { id: "u1", plan: "PRO", role: "USER", chatModel: "" };
  account.aiModels = { ...NONE, all: DEAREST };
  used = 0;
  refusing = null;
  served.length = 0;
  const prisma = {
    user: { findUnique: async () => account },
    llmCostLedger: {
      findMany: async () => [{ dayKey: "2026-12-28", cents: used }],
      upsert: async () => ({ cents: 0 }),
    },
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
    hasLlmProvider: () => true,
    getProviderChain: (credentials?: { anthropicApiKey?: string | null }) =>
      [credentials?.anthropicApiKey ? "own" : "klorn"].map((scope) => ({
        name: "anthropic",
        quotaKey: `anthropic:${scope}`,
        supportsTools: true,
        resolveModel: (m: string) => m,
        ownedByUser: scope === "own",
        call: async (_params: unknown, model: string) => {
          served.push(model);
          return model === refusing
            ? { choices: [{ finish_reason: "content_filter", message: { content: "" } }] }
            : { choices: [{ finish_reason: "stop", message: { content: "ok" } }] };
        },
      })),
  }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Extra = { priority?: "background"; reserved?: boolean; begun?: boolean; text?: string };
async function run(work: WorkKind, { priority, reserved, begun, text = "hi" }: Extra = {}) {
  const { createCompletion } = await import("../llm/openai.js");
  const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
  const tool = { role: "tool" as const, tool_call_id: "t1", content: "mail" };
  await createCompletion(
    { model: HAIKU, messages: [{ role: "user", content: text }, ...(begun ? [tool] : [])] },
    {
      userId: "u1",
      work,
      priority,
      reserved,
      useUserModel: work === "chat" || work === "agent",
      credentials: await getUserLlmCredentials("u1"),
    },
  );
  return served.at(-1);
}
const sort = () => run("sorting", { priority: "background", reserved: true });
/** Ordinary work may use nine tenths of the week here; the last tenth is sorting's. */
const ORDINARY = WEEK * 0.9;

describe("the dearest model", () => {
  it.each(CURATED_MODEL_IDS)("%s runs for every kind of work on Pro", async (id) => {
    account.aiModels = { ...NONE, all: id };
    for (const work of ["chat", "drafts", "summaries", "agent", "sorting"] as const) {
      expect(await run(work), work).toBe(id);
    }
  });

  it("runs as long as one request fits into the week", async () => {
    used = ORDINARY - ONE_CALL;
    expect(await run("chat")).toBe(DEAREST);
  });

  it.each([
    "chat",
    "drafts",
  ] as const)("is refused kindly for %s when it may not fit", async (w) => {
    used = ORDINARY - ONE_CALL + 1;
    const err = await run(w).catch((e: unknown) => e);
    expect(served).toEqual([]);
    const refusal = costCapRefusal(err);
    expect(refusal).toEqual({
      code: "WEEKLY_MODEL_TOO_BIG",
      error:
        "What is left of your AI limit is too little for Claude Fable 5.2. " +
        "Choose Claude Haiku 5.5 in Settings to go on.",
    });
    expect(dailyCapNotice(refusal?.code)).toEqual({
      messageKey: "weeklyCap.modelTooBig",
      upgrade: false,
    });
    account.aiModels = { ...NONE, all: HAIKU };
    expect(await run(w)).toBe(HAIKU);
  });

  it("counts a long prompt, not only a nominal one", async () => {
    used = ORDINARY - 2 * ONE_CALL;
    expect(await run("chat")).toBe(DEAREST);
    await expect(run("chat", { text: "가".repeat(60_000) })).rejects.toMatchObject({
      code: "WEEKLY_MODEL_TOO_BIG",
    });
  });

  it("gives way to the simplest where nobody waits, and in an answer already begun", async () => {
    used = ORDINARY - 5;
    expect(await run("summaries", { priority: "background" })).toBe(HAIKU);
    expect(await run("agent", { priority: "background" })).toBe(HAIKU);
    expect(await run("chat", { begun: true })).toBe(HAIKU);
  });

  it("sorts on in the simplest once only sorting's share is left, and never eats it before", async () => {
    used = ORDINARY - 1;
    expect(await sort()).toBe(HAIKU);
    used = ORDINARY + 1;
    await expect(run("chat")).rejects.toMatchObject({ code: "WEEKLY_COST_CAP" });
    expect(await sort()).toBe(HAIKU);
    used = 0;
    expect(await sort()).toBe(DEAREST);
  });

  it("is not held back on the user's own key", async () => {
    account.anthropicApiKey = "own-key";
    used = WEEK - 1;
    expect(await run("chat")).toBe(DEAREST);
  });
});

describe("a model that declines", () => {
  it("is followed once by the pinned one", async () => {
    refusing = DEAREST;
    expect(await run("chat")).toBe(HAIKU);
    expect(served).toEqual([DEAREST, HAIKU]);
  });

  it("is left at that when the pinned one was asked", async () => {
    account.aiModels = { ...NONE, all: HAIKU };
    refusing = HAIKU;
    await run("chat");
    expect(served).toEqual([HAIKU]);
  });
});

describe("the highest cost of a request", () => {
  it("counts a picture as a picture, not as its letters", () => {
    const picture = JSON.stringify([{ url: `data:image/png;base64,${"A".repeat(3_000_000)}` }]);
    const cents = estimateCallCents(DEAREST, { text: picture, maxOutputTokens: 0 });
    expect(cents).toBeGreaterThan(3);
    expect(cents).toBeLessThan(6);
  });
});
