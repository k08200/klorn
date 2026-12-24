/**
 * JUDGE_PHISHING_FLOOR (default OFF; docs/judge/lane-standard.md rule F1). Locks:
 *  - flag OFF: the prompt asks for four features and says nothing about
 *    phishing or authentication, and a phishing score the model volunteers is
 *    ignored, so production is unchanged;
 *  - flag ON: a fifth score is asked for, a failed DMARC verdict is stated, and
 *    a flagged mail is never PUSH or MEETING but stays visible in QUEUE;
 *  - a Slack episode keeps its prompt.
 * createCompletion is mocked and its prompt captured.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletionMock = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm/openai.js")>();
  return { ...actual, createCompletion: createCompletionMock };
});

import { __resetJudgeCache } from "../judge/judge-cache.js";
import {
  applyPhishingFloor,
  isJudgePhishingFloorEnabled,
  judgeEmail,
  PHISHING_FLOOR_REASON,
  PHISHING_FLOOR_SCORE,
} from "../judge/poc-judge.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const score = (extra: Record<string, unknown>) => ({
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.9,
          senderTrust: 0.6,
          reversibility: 0.2,
          urgency: 0.95,
          reason: "urgent payment request",
          ...extra,
        }),
      },
    },
  ],
});

const PHISH = {
  id: "p1",
  from: "Accounts <billing@hansol-pack.example>",
  subject: "Bank account changed — pay today's invoice to the new account",
  snippet: "We changed banks. Please remit today's invoice to the new account below.",
  labels: [] as string[],
};

function prompts(): string[] {
  return createCompletionMock.mock.calls.map((c) => c[0]?.messages?.[1]?.content as string);
}

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("flag", () => {
  it("is off by default and listed in the flag report", () => {
    expect(isJudgePhishingFloorEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_PHISHING_FLOOR).toBe(false);
    expect(collectFeatureFlags({ JUDGE_PHISHING_FLOOR: "true" }).dynamic.JUDGE_PHISHING_FLOOR).toBe(
      true,
    );
  });
});

describe("flag OFF", () => {
  it("asks for four features and never mentions phishing or authentication", async () => {
    createCompletionMock.mockResolvedValue(score({}));
    await judgeEmail({ ...PHISH, senderAuthenticated: false });
    const [prompt] = prompts();
    expect(prompt).toContain("on four 0.0–1.0 features");
    expect(prompt).not.toMatch(/phishing/i);
    expect(prompt).not.toMatch(/DMARC/);
    expect(prompt).toContain(
      '{"confidence":0.0,"senderTrust":0.0,"reversibility":0.0,"urgency":0.0,"reason":"short phrase"}',
    );
  });

  it("ignores a phishing score the model volunteers", async () => {
    createCompletionMock.mockResolvedValue(score({ phishing: 0.99 }));
    const j = await judgeEmail(PHISH);
    expect(j.tier).toBe("PUSH");
  });
});

describe("flag ON", () => {
  beforeEach(() => {
    vi.stubEnv("JUDGE_PHISHING_FLOOR", "true");
  });

  it("asks for the fifth score and states a failed DMARC verdict only", async () => {
    createCompletionMock.mockResolvedValue(score({ phishing: 0 }));
    await judgeEmail({ ...PHISH, senderAuthenticated: false });
    await judgeEmail({ ...PHISH, id: "p2", subject: "another", senderAuthenticated: true });
    const [failed, passed] = prompts();
    expect(failed).toContain("on five 0.0–1.0 features");
    expect(failed).toContain("- phishing:");
    expect(failed).toContain('"urgency":0.0,"phishing":0.0,"reason"');
    expect(failed).toContain("sender authentication (DMARC): FAILED");
    expect(passed).not.toContain("(DMARC)");
  });

  it("keeps a flagged PUSH in QUEUE, visible, and not answerable unattended", async () => {
    createCompletionMock.mockResolvedValue(score({ phishing: 0.9 }));
    const j = await judgeEmail(PHISH);
    expect(j.tier).toBe("QUEUE");
    expect(j.reason).toBe(PHISHING_FLOOR_REASON);
    expect(j.autoEligible).toBe(false);
    expect(j.decidedBy).toBe("automated-sender");
  });

  it("leaves an unflagged urgent mail PUSH", async () => {
    createCompletionMock.mockResolvedValue(score({ phishing: 0.1 }));
    expect((await judgeEmail(PHISH)).tier).toBe("PUSH");
  });

  it("treats a missing score as not flagged", async () => {
    createCompletionMock.mockResolvedValue(score({}));
    expect((await judgeEmail(PHISH)).tier).toBe("PUSH");
  });

  it("does not change a Slack episode's prompt", async () => {
    createCompletionMock.mockResolvedValue(score({}));
    await judgeEmail({
      from: "",
      subject: "",
      body: "can you look at this today?",
      slack: { conversation: "dm" },
    });
    expect(prompts()[0]).toContain("on four 0.0–1.0 features");
    expect(prompts()[0]).not.toMatch(/phishing/i);
  });
});

describe("applyPhishingFloor", () => {
  const push = { tier: "PUSH" as const, reason: "urgent" };

  it("demotes PUSH and MEETING at or above the bar", () => {
    expect(applyPhishingFloor(PHISHING_FLOOR_SCORE, push).tier).toBe("QUEUE");
    expect(applyPhishingFloor(0.8, { tier: "MEETING", reason: "invite" }).tier).toBe("QUEUE");
  });

  it("never hides or files a flagged mail", () => {
    for (const tier of ["QUEUE", "INFO", "SILENT"] as const) {
      const d = { tier, reason: "x" };
      expect(applyPhishingFloor(0.99, d)).toBe(d);
    }
  });

  it("is a no-op below the bar or without a score", () => {
    expect(applyPhishingFloor(PHISHING_FLOOR_SCORE - 0.01, push)).toBe(push);
    expect(applyPhishingFloor(undefined, push)).toBe(push);
  });
});
