/** What each plan includes under PLANS_V2_ENABLED: models, own key, MCP, and work that runs by itself. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { CURATED_MODEL_IDS } from "../llm/model-catalog.js";

const state = vi.hoisted(() => {
  process.env.PAYWALL_ENABLED = "true";
  return {
    user: {} as Record<string, unknown>,
    mails: [] as Record<string, unknown>[],
    filed: [] as { sourceId: string }[],
    bills: [] as Record<string, unknown>[],
    summarized: [] as string[],
    taste: 0,
  };
});
vi.mock("../crypto-tokens.js", async (original) => ({
  ...(await original<typeof import("../crypto-tokens.js")>()),
  decryptOptional: (value: string | null) => value,
}));
vi.mock("../llm/openai.js", async (original) => ({
  ...(await original<typeof import("../llm/openai.js")>()),
  createCompletion: async (params: { messages: { content: string }[] }) => {
    state.summarized.push(params.messages[1].content);
    return { choices: [{ message: { content: '{"summary":"s"}' } }] };
  },
}));
vi.mock("../db.js", () => {
  const model = {
    findUnique: async () => null,
    findFirst: async () => null,
    findMany: async () => [],
    count: async () => 0,
    update: async () => ({}),
    deleteMany: async () => ({ count: 0 }),
    updateMany: async () => ({ count: 1 }),
  };
  const models: Record<string, unknown> = {
    user: {
      ...model,
      findUnique: async () => ({ ...state.user }),
      findMany: async (q: { where?: Record<string, unknown> }) =>
        q?.where?.proTrialEndsAt ? [] : [{ ...state.user }],
    },
    emailMessage: { ...model, findMany: async () => state.mails },
    attentionItem: { ...model, findMany: async () => state.filed },
    automationConfig: {
      ...model,
      findMany: async () => [{ userId: "u1", autoTidyPromotionsAt: new Date(0) }],
    },
    $queryRaw: async () => (state.taste++ < 1 ? [{ used: 1 }] : []),
  };
  const prisma = new Proxy(models, { get: (target, name) => target[name as string] ?? model });
  return { prisma, db: prisma };
});

const HAIKU = "claude-haiku-5-5";
const SONNET = "claude-sonnet-5";
const OPUS = "claude-opus-4-8";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("PLANS_V2_ENABLED", "true");
  vi.stubEnv("ANTHROPIC_API_KEY", "made-up");
  state.user = { id: "u1", plan: "FREE", role: "USER", chatModel: OPUS, email: "me@example.com" };
  state.mails = [];
  state.filed = [];
  state.summarized = [];
  state.taste = 0;
});

describe("models on Klorn's AI", () => {
  it.each([
    ["FREE", [HAIKU]],
    ["PRO", CURATED_MODEL_IDS],
    ["TEAM", CURATED_MODEL_IDS],
    ["MAX", CURATED_MODEL_IDS],
    ["ENTERPRISE", CURATED_MODEL_IDS],
  ])("%s: %o", async (plan, models) => {
    const { modelsOnKlornAi } = await import("../billing/plan-policy.js");
    expect(modelsOnKlornAi({ userId: "u1", plan })).toEqual(models);
  });

  it("while the new plans are closed Pro keeps every model", async () => {
    vi.stubEnv("PLANS_V2_ENABLED", "false");
    const { modelsOnKlornAi, mayUseOwnKey } = await import("../billing/plan-policy.js");
    expect(modelsOnKlornAi({ userId: "u1", plan: "PRO" })).toEqual(CURATED_MODEL_IDS);
    expect(mayUseOwnKey({ userId: "u1", plan: "FREE" })).toBe(false);
  });
});

describe("the credentials an AI call runs with", () => {
  const credentials = async (user: Record<string, unknown>) => {
    Object.assign(state.user, user);
    const { getUserLlmCredentials } = await import("../llm/llm-credentials.js");
    return getUserLlmCredentials("u1");
  };

  it("Free without a key talks in Haiku, whatever was picked before", async () => {
    expect(await credentials({})).toEqual({ userModel: HAIKU });
  });

  it("Free with an own key uses it and every model; Klorn's key stands in with Haiku only", async () => {
    expect(await credentials({ anthropicApiKey: "own" })).toMatchObject({
      anthropicApiKey: "own",
      userModel: OPUS,
      planModels: [HAIKU],
    });
  });

  it.each(["PRO", "MAX"])("%s on Klorn's AI gets what was picked", async (plan) => {
    expect((await credentials({ plan, chatModel: SONNET })).userModel).toBe(SONNET);
    expect((await credentials({ plan, chatModel: OPUS })).userModel).toBe(OPUS);
  });

  it("with the choice per kind of work, Free's own key brings every model there too", async () => {
    vi.stubEnv("AI_MODEL_CHOICE_ENABLED", "true");
    const aiModels = { all: OPUS, sorting: null, summaries: null, chat: null, drafts: null };
    expect((await credentials({ aiModels })).workModels).toEqual({});
    const own = await credentials({ aiModels, anthropicApiKey: "own" });
    expect(own.workModels).toMatchObject({ sorting: OPUS, chat: OPUS });
    expect(own.planModels).toEqual([HAIKU]);
  });

  it("while the new plans are closed Free's stored key is not used", async () => {
    vi.stubEnv("PLANS_V2_ENABLED", "false");
    expect(await credentials({ anthropicApiKey: "own" })).toEqual({ userModel: HAIKU });
  });
});

describe("MCP", () => {
  it.each([
    ["FREE", "read"],
    ["PRO", "full"],
    ["TEAM", "full"],
    ["MAX", "full"],
  ])("%s: %s", async (plan, access) => {
    const { mcpAccessOf } = await import("../mcp-oauth/entitlement.js");
    expect(mcpAccessOf({ userId: "u1", plan })).toBe(access);
  });

  it("is closed on Free while the new plans are", async () => {
    vi.stubEnv("PLANS_V2_ENABLED", "false");
    const { mayUseMcp } = await import("../mcp-oauth/entitlement.js");
    expect(await mayUseMcp("u1")).toBe(false);
  });

  it("Free sees only tools that change nothing, even with a read-and-write key", async () => {
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
    const { mcpToolDefs, isReadOnlyTool } = await import("../mcp/tool-gate.js");
    const names = mcpToolDefs("FREE", "read_write", true).map((tool) => tool.function.name);
    expect(names).toContain("list_emails");
    expect(names.every(isReadOnlyTool)).toBe(true);
  });
});

describe("what runs by itself", () => {
  const eligible = async (plan: string) => {
    const { resolveAgentEligibility } = await import("../agentcore/agent-eligibility.js");
    const wanted = { autonomousAgent: true, agentMode: "AUTO", optIn: "explicit" as const };
    return resolveAgentEligibility({ userId: "u1", plan, ...wanted });
  };

  it("the background agent: not on Free, on every paid plan", async () => {
    expect(await eligible("FREE")).toEqual({ ok: false, reason: "PLAN_LACKS_AGENT" });
    for (const plan of ["PRO", "TEAM", "MAX"]) {
      expect(await eligible(plan)).toEqual({ ok: true, mode: "AUTO" });
    }
    vi.stubEnv("PLANS_V2_ENABLED", "false");
    expect(await eligible("FREE")).toEqual({ ok: true, mode: "AUTO" });
  });

  it("automatic tidying: a Free user's switches stay, and nothing is moved", async () => {
    vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "true");
    const { usersTidying } = await import("../mail/auto-tidy-settings.js");
    expect(await usersTidying("promotions")).toEqual([]);
    state.user.plan = "PRO";
    expect(await usersTidying("promotions")).toHaveLength(1);
  });

  it("summaries on arrival: on Free only of mail someone may wait for an answer to", async () => {
    const mail = (id: string, from: string) => ({
      ...{ id, from, subject: id, labels: [], priority: "NORMAL", linkedInboxAccountId: null },
      ...{ body: `body of ${id}`, htmlBody: null, snippet: null, updatedAt: new Date(0) },
    });
    state.mails = [
      mail("news", "noreply@shop.example"),
      mail("filed", "bank@bank.example"),
      mail("question", "Jiho <jiho@friend.example>"),
    ];
    state.filed = [{ sourceId: "filed" }];
    const { summarizeUnsummarizedEmails } = await import("../mail/email-summarize.js");
    expect(await summarizeUnsummarizedEmails("u1", 10)).toBe(1);
    expect(state.summarized[0]).toContain("body of question");
    state.user.plan = "PRO";
    expect(await summarizeUnsummarizedEmails("u1", 10)).toBe(3);
  });
});

describe("the big tidy-up", () => {
  it("is one a week on Free; small ones and one sender never count", async () => {
    const { takeBulkTaste } = await import("../billing/bulk-taste.js");
    expect((await takeBulkTaste("u1", { mails: 10 })).ok).toBe(true);
    expect((await takeBulkTaste("u1", { senders: 1 })).ok).toBe(true);
    expect(state.taste).toBe(0);
    expect((await takeBulkTaste("u1", { mails: 11 })).ok).toBe(true);
    const second = await takeBulkTaste("u1", { senders: 4 });
    expect(second).toMatchObject({ ok: false, body: { code: "WEEKLY_TASTE_USED", kind: "bulk" } });
    state.user.plan = "PRO";
    expect((await takeBulkTaste("u1", { mails: 5000 })).ok).toBe(true);
  });
});

it("every sentence names what is used up, when it comes back and what Pro does", async () => {
  const { tasteUsedText } = await import("../billing/taste-words.js");
  const { TASTE_KINDS } = await import("../billing/plan-policy.js");
  for (const kind of TASTE_KINDS) {
    expect(tasteUsedText(kind, "en")).toMatch(/next week.*Pro/);
    expect(tasteUsedText(kind, "ko")).toMatch(/다음 주.*Pro/);
    expect(tasteUsedText(kind, "zh")).toMatch(/下周.*Pro/);
  }
});
