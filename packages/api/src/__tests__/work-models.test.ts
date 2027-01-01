/**
 * The user picks the model for every kind of AI work. What they picked is what
 * runs; without their own key the plan decides what may be picked; the default
 * is Klorn's recommended model.
 */

import Fastify from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  mainPick,
  parseWorkModels,
  pickFor,
  QUESTION_KINDS,
  quickKinds,
  RECOMMENDED,
} from "../../../web/src/lib/work-models";

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5";
const OPUS = "claude-opus-4-8";
const NONE = { all: null, sorting: null, summaries: null, chat: null, drafts: null, agent: null };

let account: Record<string, unknown> = {};
const update = vi.fn(async (q: { data: Record<string, unknown> }) =>
  Object.assign(account, q.data),
);
const served: string[] = [];
let ownKeyWorks = true;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  served.length = 0;
  ownKeyWorks = true;
  vi.stubEnv("AI_MODEL_CHOICE_ENABLED", "true");
  vi.stubEnv("PAYWALL_ENABLED", "true");
  vi.stubEnv("LLM_USAGE_LOG_DISABLED", "true");
  account = { id: "u1", plan: "PRO", role: "USER", chatModel: "", aiModels: null };
  const prisma = {
    user: { findUnique: async () => account, update },
    llmCostLedger: { findUnique: async () => null, upsert: async () => ({ cents: 0 }) },
    globalCostLedger: {
      findUnique: async () => ({ microCents: 0 }),
      upsert: async () => ({ microCents: 0 }),
    },
  };
  vi.doMock("../db.js", () => ({ prisma, db: prisma }));
  vi.doMock("../sentry.js", () => ({ captureError: vi.fn() }));
  vi.doMock("../crypto-tokens.js", () => ({
    decryptOptional: (v: string | null) => v,
    encryptOptional: (v: string | null) => v,
  }));
  vi.doMock("../providers/index.js", () => ({
    getProvider: () => null,
    hasLlmProvider: () => true,
    getProviderChain: (credentials?: { anthropicApiKey?: string | null }) =>
      [credentials?.anthropicApiKey ? "own" : null, "klorn"]
        .filter((scope): scope is string => scope !== null)
        .map((scope) => ({
          name: "anthropic",
          quotaKey: `anthropic:${scope}`,
          supportsTools: true,
          resolveModel: (m: string) => m,
          ownedByUser: scope === "own",
          call: async (_params: unknown, model: string) => {
            if (scope === "own" && !ownKeyWorks) {
              throw Object.assign(new Error("invalid x-api-key"), { status: 401 });
            }
            served.push(`${scope} ${model}`);
            const content = JSON.stringify({
              confidence: 0.2,
              senderTrust: 0.5,
              reversibility: 0.5,
              urgency: 0.2,
              reason: "r",
            });
            return { choices: [{ message: { content } }] };
          },
        })),
  }));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type Work = "sorting" | "summaries" | "chat" | "drafts" | "agent";
async function run(work: Work): Promise<string | undefined> {
  const { createCompletion } = await import("../llm/openai.js");
  const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
  await createCompletion(
    { model: HAIKU, messages: [{ role: "user", content: "hi" }] },
    {
      userId: "u1",
      work,
      useUserModel: work === "chat" || work === "agent",
      credentials: await getUserLlmCredentials("u1"),
    },
  );
  return served.at(-1);
}

async function sortOneMail(): Promise<string[]> {
  const { judgeEmail } = await import("../judge/poc-judge.js");
  const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
  const mail = {
    from: "Kim <kim@example.com>",
    subject: "Question about the offer",
    snippet: "Could you look at this?",
    labels: ["INBOX"],
  };
  const context = { corrections: [], senderPrior: null, rules: [] };
  await judgeEmail(
    mail as unknown as Parameters<typeof judgeEmail>[0],
    "u1",
    context as unknown as Parameters<typeof judgeEmail>[2],
    await getUserLlmCredentials("u1"),
  );
  return served;
}

describe("what runs", () => {
  it("is the recommended model until something is picked", async () => {
    for (const work of ["sorting", "summaries", "chat", "drafts", "agent"] as const) {
      expect(await run(work), work).toBe(`klorn ${HAIKU}`);
    }
  });

  it("is the pick for all, except where a kind has its own", async () => {
    account.aiModels = { ...NONE, all: OPUS, drafts: SONNET, sorting: "recommended" };
    expect(await run("summaries")).toBe(`klorn ${OPUS}`);
    expect(await run("agent")).toBe(`klorn ${OPUS}`);
    expect(await run("drafts")).toBe(`klorn ${SONNET}`);
    expect(await run("sorting")).toBe(`klorn ${HAIKU}`);
  });

  it("keeps the older chat pick for chat and agent until the first pick here", async () => {
    account.chatModel = OPUS;
    expect(await run("chat")).toBe(`klorn ${OPUS}`);
    expect(await run("summaries")).toBe(`klorn ${HAIKU}`);
    account.aiModels = NONE;
    expect(await run("chat")).toBe(`klorn ${HAIKU}`);
  });

  it("sorts real mail in the picked model and never escalates past it", async () => {
    vi.stubEnv("JUDGE_ESCALATION_MODEL", OPUS);
    account.aiModels = { ...NONE, sorting: SONNET };
    const models = await sortOneMail();
    expect(models.length).toBeGreaterThan(0);
    expect(new Set(models)).toEqual(new Set([`klorn ${SONNET}`]));
  });

  it("holds Free to its models, whatever is stored", async () => {
    account.plan = "FREE";
    account.aiModels = { ...NONE, all: OPUS };
    expect(await run("chat")).toBe(`klorn ${HAIKU}`);
    expect(await run("sorting")).toBe(`klorn ${HAIKU}`);
  });

  it("does nothing while the flag is off", async () => {
    vi.stubEnv("AI_MODEL_CHOICE_ENABLED", "");
    account.aiModels = { ...NONE, all: OPUS };
    expect(await run("sorting")).toBe(`klorn ${HAIKU}`);
    expect(await run("chat")).toBe(`klorn ${HAIKU}`);
  });
});

describe("with the user's own key", () => {
  it("runs the pick on that key, and what the plan allows when Klorn's stands in", async () => {
    account.anthropicApiKey = "sk-own";
    account.aiModels = { ...NONE, all: OPUS };
    expect(await run("summaries")).toBe(`own ${OPUS}`);
    ownKeyWorks = false;
    expect(await run("summaries")).toBe(`klorn ${OPUS}`);
    vi.resetModules();
    vi.doMock("../llm/model-catalog.js", async (original) => ({
      ...(await original<typeof import("../llm/model-catalog.js")>()),
      modelsForPlan: () => [HAIKU],
    }));
    expect(await run("summaries")).toBe(`klorn ${HAIKU}`);
    vi.doUnmock("../llm/model-catalog.js");
  });
});

describe("the setting", () => {
  async function request(method: "GET" | "PUT", payload?: Record<string, unknown>) {
    vi.doMock("../auth.js", async (original) => ({
      ...(await original<typeof import("../auth.js")>()),
      requireAuth: async () => {},
      getUserId: () => "u1",
    }));
    const { billingRoutes } = await import("../routes/billing.js");
    const app = Fastify();
    await app.register(billingRoutes, { prefix: "/api/billing" });
    const url = "/api/billing/work-models";
    const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    await app.close();
    return res;
  }

  it("shows every kind and its recommended model", async () => {
    const view = (await request("GET")).json().workModels;
    expect(view.work.map((w: { kind: string }) => w.kind)).toEqual([
      "sorting",
      "summaries",
      "chat",
      "drafts",
      "agent",
    ]);
    expect(view.work[0]).toMatchObject({
      recommended: { id: HAIKU, label: "Claude Haiku 5.5" },
    });
    expect(parseWorkModels({ workModels: view })).toEqual(view);
  });

  it("keeps the whole choice", async () => {
    const choice = { ...NONE, all: SONNET, sorting: "recommended" };
    expect((await request("PUT", choice)).json().workModels.choice).toEqual(choice);
    expect((await request("GET")).json().workModels.choice).toEqual(choice);
  });

  it("refuses a new pick outside the plan, and lets the rest be changed", async () => {
    account.plan = "FREE";
    expect((await request("PUT", { ...NONE, chat: OPUS })).statusCode).toBe(403);
    expect(update).not.toHaveBeenCalled();
    account.aiModels = { ...NONE, chat: OPUS };
    expect((await request("PUT", { ...NONE, chat: OPUS, drafts: HAIKU })).statusCode).toBe(200);
  });

  it.each([
    { all: OPUS },
    { ...NONE, all: "gpt-4o" },
    { ...NONE, all: "recommended" },
  ])("refuses %o", async (body) => {
    expect((await request("PUT", body)).statusCode).toBe(400);
  });

  it("is not there while the flag is off", async () => {
    vi.stubEnv("AI_MODEL_CHOICE_ENABLED", "");
    expect((await request("GET")).json()).toEqual({ workModels: null });
    expect((await request("PUT", NONE)).statusCode).toBe(404);
  });
});

describe("the one pick of the main list", () => {
  it("sets questions, drafts and assistant work, and leaves sorting as it was", () => {
    const choice = pickFor(NONE, QUESTION_KINDS, OPUS);
    expect(choice).toEqual({ ...NONE, chat: OPUS, drafts: OPUS, agent: OPUS });
    expect(mainPick(choice)).toBe(OPUS);
    expect(mainPick(NONE)).toBe(RECOMMENDED);
  });

  it("is what a switch beside a question sets, unless the kinds stand apart", () => {
    expect(quickKinds(NONE, "chat")).toEqual(QUESTION_KINDS);
    expect(quickKinds({ ...NONE, drafts: OPUS }, "chat")).toEqual(["chat"]);
  });

  it("is none of them once a kind was set apart, and keeps an old pick for everything", () => {
    expect(mainPick({ ...NONE, chat: OPUS })).toBeNull();
    const choice = pickFor({ ...NONE, all: SONNET }, QUESTION_KINDS, RECOMMENDED);
    expect(choice).toEqual({ ...NONE, sorting: SONNET, summaries: SONNET });
  });
});
