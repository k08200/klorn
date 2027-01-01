/**
 * The sender's history is evidence only where the USER decided (epic #1844,
 * was #712). Klorn's own earlier verdicts used to come back as "recipient's
 * recent tiering", and three that agreed skipped the model altogether, so one
 * mistake confirmed itself. buildJudgeContext and judgeEmail run for real here,
 * over an in-memory database that evaluates the `where` they build; only the
 * model call is faked.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeDb, type FakeDb } from "./helpers/fake-db.js";

const dbHolder = vi.hoisted(() => ({ current: null as unknown }));
const createCompletionMock = vi.hoisted(() => vi.fn());

// Whether mail was read is no verdict of the model; it has its own test.
vi.mock("../config.js", async (original) => ({
  ...(await original<typeof import("../config.js")>()),
  CONTACT_ENGAGEMENT_IN_JUDGE: false,
}));
vi.mock("../db.js", async () => {
  const { fakePrismaClient } = await import("./helpers/fake-db.js");
  const prisma = fakePrismaClient(() => dbHolder.current as FakeDb);
  return { prisma, db: prisma };
});
vi.mock("../llm/openai.js", () => ({
  createCompletion: createCompletionMock,
  MODEL: "test-model",
  JUDGE_MODEL: "test-judge-model",
}));
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../learning/trust-score.js", () => ({ getTrustScore: vi.fn(async () => null) }));
vi.mock("../learning/interaction-graph.js", () => ({
  getCachedInteractionNode: vi.fn(async () => null),
  getCachedInteractionGraph: vi.fn(async () => null),
  propagatedImportanceForDomain: vi.fn(() => 0),
}));
vi.mock("../mail/triage-priorities.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mail/triage-priorities.js")>()),
  fetchTriagePriorities: vi.fn(async () => null),
}));

import { __resetJudgeCache } from "../judge/judge-cache.js";
import { buildJudgeContext } from "../judge/judge-context.js";
import { judgeEmail } from "../judge/poc-judge.js";
import { manualOverrideReason, type Tier } from "../judge/tiers.js";

const USER = "user-1";
const NOW = new Date("2026-12-01T10:00:00.000Z");
/** An automated sender: the only kind the removed short-circuit applied to. */
const FROM = "Acme Updates <noreply@acme.example>";
const NEW_MAIL = {
  from: FROM,
  subject: "Changelog for June",
  snippet: "What shipped this month",
  labels: [],
};

interface Past {
  tier: Tier;
  /** Who decided: the model (or its fallbacks), an agent tool, or the user. */
  by: "model" | "agent" | "user";
  reason?: string;
  daysOld?: number;
}

function world(past: Past[]): void {
  const ago = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);
  dbHolder.current = createFakeDb({
    emailMessage: past.map((_, i) => ({
      id: `m${i}`,
      userId: USER,
      gmailId: `g${i}`,
      from: FROM,
      fromAddress: "noreply@acme.example",
      subject: `Past ${i}`,
      snippet: "s",
      labels: ["INBOX"],
      receivedAt: ago(i + 2),
    })),
    attentionItem: past.map((row, i) => ({
      id: `item${i}`,
      userId: USER,
      source: "EMAIL",
      sourceId: `m${i}`,
      status: "OPEN",
      tier: row.tier,
      tierReason: row.reason ?? (row.by === "user" ? manualOverrideReason(row.tier) : "model text"),
      isManualOverride: row.by === "user",
      agentTierSetAt: row.by === "agent" ? ago(1) : null,
      agentTierKeyId: row.by === "agent" ? "key-1" : null,
      createdAt: ago(i + 2),
      updatedAt: ago((row.daysOld ?? 0) * 24 + i + 1),
    })),
    emailRule: [],
    decisionLabel: [],
    feedbackEvent: [],
    ontologyProposal: [],
  });
}

const contextNow = () =>
  buildJudgeContext(USER, { from: NEW_MAIL.from, subject: NEW_MAIL.subject });
async function judgeNow() {
  const context = await contextNow();
  const result = await judgeEmail(NEW_MAIL, undefined, context);
  const user = createCompletionMock.mock.calls[0]?.[0]?.messages?.find(
    (message: { role: string }) => message.role === "user",
  );
  return { context, result, prompt: (user?.content as string | undefined) ?? "" };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  __resetJudgeCache();
  createCompletionMock.mockReset();
  createCompletionMock.mockResolvedValue({
    choices: [
      {
        message: {
          content: JSON.stringify({
            confidence: 0.8,
            senderTrust: 0.6,
            reversibility: 0.5,
            urgency: 0.3,
          }),
        },
      },
    ],
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the model's own verdicts are not history", () => {
  for (const [name, reason] of [
    ["the model's", "Visible in queue for manual review"],
    ["the keyword fallback's", "Keyword fallback: queued for review"],
    ["an earlier sender prior's", "Sender pattern — 4 consistent past classifications → QUEUE"],
    ["a model reason that claims to be an override", manualOverrideReason("QUEUE")],
  ] as const) {
    it(`unanimous ${name} verdicts neither skip the model nor reach the prompt`, async () => {
      world(Array.from({ length: 5 }, () => ({ tier: "QUEUE" as const, by: "model", reason })));
      const { context, result, prompt } = await judgeNow();
      expect(context.senderPrior).toBeNull();
      expect(context.senderFacts).toBeNull();
      expect(result.source).toBe("llm");
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
      expect(prompt).not.toContain("Known history for this sender");
      expect(prompt).not.toContain("QUEUE×");
    });
  }

  it("an agent cannot make them look unanimous by moving the one that disagrees", async () => {
    world([
      { tier: "INFO", by: "agent" },
      { tier: "QUEUE", by: "model" },
      { tier: "QUEUE", by: "model" },
      { tier: "QUEUE", by: "model" },
    ]);
    const { context, result } = await judgeNow();
    expect(context.senderPrior).toBeNull();
    expect(context.senderFacts).toBeNull();
    expect(result.source).toBe("llm");
  });
});

describe("what the user decided still is", () => {
  it("one lane the user chose is shown as the user's own, without the model's verdicts", async () => {
    world([
      { tier: "INFO", by: "user" },
      { tier: "QUEUE", by: "model" },
      { tier: "QUEUE", by: "model" },
      { tier: "QUEUE", by: "agent" },
    ]);
    const { context, result, prompt } = await judgeNow();
    expect(context.senderPrior).toBeNull();
    expect(context.senderFacts).toMatchObject({ tierHistory: { INFO: 1 }, manualOverrides: 1 });
    expect(result.source).toBe("llm");
    expect(prompt).toContain(
      "- Lanes the recipient moved this sender's recent mail to themselves: INFO×1",
    );
    expect(prompt).not.toContain("QUEUE×");
  });

  it("two matching lanes the user chose still decide without the model", async () => {
    world([
      { tier: "QUEUE", by: "user" },
      { tier: "QUEUE", by: "user" },
      { tier: "SILENT", by: "model" },
    ]);
    const { context, result } = await judgeNow();
    expect(context.senderPrior).toEqual({ tier: "QUEUE", count: 2, kind: "override" });
    expect(result).toMatchObject({ source: "sender-prior", tier: "QUEUE" });
    expect(result.reason).toBe("Sender pattern — 2 manual corrections → QUEUE");
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it("old choices never turn into a pattern with one new one: each one is judged by its own age", async () => {
    // Three of the user's own rows, unanimous, but only one is under 60 days old.
    world([
      { tier: "QUEUE", by: "user" },
      { tier: "QUEUE", by: "user", daysOld: 70 },
      { tier: "QUEUE", by: "user", daysOld: 70 },
    ]);
    const { context, result } = await judgeNow();
    expect(context.senderPrior).toBeNull();
    expect(result.source).toBe("llm");
  });
});
