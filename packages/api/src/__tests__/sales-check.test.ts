/**
 * JUDGE_SALES_SILENT (default OFF): which mail gets the sales question, and
 * what answer moves it to SILENT. createCompletion is mocked; synthetic mail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletionMock = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm/openai.js")>();
  return { ...actual, createCompletion: createCompletionMock };
});

import { __resetJudgeCache } from "../judge/judge-cache.js";
import { EMPTY_JUDGE_CONTEXT, judgeEmail } from "../judge/poc-judge.js";
import {
  buildSalesCheckPrompt,
  isJudgeSalesSilentEnabled,
  SALES_SILENT_REASON,
  salesKindFromAnswer,
} from "../judge/sales-check.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const answer = (obj: unknown) => ({ choices: [{ message: { content: JSON.stringify(obj) } }] });
const scores = (extra: Record<string, number> = {}) =>
  answer({
    confidence: 0.9,
    senderTrust: 0.5,
    reversibility: 0.5,
    urgency: 0.3,
    reason: "outreach",
    ...extra,
  });

const PITCH = {
  id: "s1",
  from: "Jordan Pike <jordan@growthlane.example>",
  subject: "3x your pipeline with done-for-you outbound",
  snippet: "We help SaaS founders book more demos. Open to a quick chat next week?",
  labels: [] as string[],
};

const KNOWN = {
  ...EMPTY_JUDGE_CONTEXT,
  senderFacts: {
    tierHistory: {},
    manualOverrides: 0,
    interaction: { emailCount: 9, lastEmailDaysAgo: 3, upcomingMeetings: 0 },
    commitments: null,
    engagement: null,
    readBehavior: null,
  },
};

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("salesKindFromAnswer", () => {
  it("acts only on a known kind the model is sure of", () => {
    expect(salesKindFromAnswer({ kind: "cold_pitch", sure: 0.9 })).toBe("cold_pitch");
    expect(salesKindFromAnswer({ kind: "engagement_bait", sure: 0.7 })).toBe("engagement_bait");
    expect(salesKindFromAnswer({ kind: "cold_pitch", sure: 0.69 })).toBeNull();
    expect(salesKindFromAnswer({ kind: "none", sure: 1 })).toBeNull();
    expect(salesKindFromAnswer({ kind: "newsletter", sure: 1 })).toBeNull();
    expect(salesKindFromAnswer({ kind: "cold_pitch" })).toBeNull();
    expect(salesKindFromAnswer({ kind: "cold_pitch", sure: "high" })).toBeNull();
    expect(salesKindFromAnswer({})).toBeNull();
  });
});

describe("buildSalesCheckPrompt", () => {
  it("wraps the mail as untrusted and tells the model that hiding real mail is worse", () => {
    const prompt = buildSalesCheckPrompt(PITCH);
    expect(prompt).toMatch(/subject: <untrusted_content source="email:subject">/);
    expect(prompt).toContain("wrongly hiding a real request is much worse");
    expect(prompt).toContain("sponsorship or ad-placement inquiry where the sender pays");
  });
});

describe("in the judge", () => {
  it("is off by default: one call, the pitch stays in QUEUE", async () => {
    expect(isJudgeSalesSilentEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_SALES_SILENT).toBe(false);
    createCompletionMock.mockResolvedValue(scores());
    expect((await judgeEmail(PITCH)).tier).toBe("QUEUE");
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });

  describe("flag ON", () => {
    beforeEach(() => {
      vi.stubEnv("JUDGE_SALES_SILENT", "true");
    });

    it("files a sure cold pitch from an unknown sender in SILENT", async () => {
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "cold_pitch", sure: 0.95 }));
      const j = await judgeEmail(PITCH);
      expect(j.tier).toBe("SILENT");
      expect(j.reason).toBe(SALES_SILENT_REASON);
      expect(j.decidedBy).toBe("marketing");
      expect(j.autoEligible).toBe(false);
    });

    it("leaves the mail in QUEUE on 'none', an unsure answer or a failed call", async () => {
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "none", sure: 0.9 }));
      expect((await judgeEmail(PITCH)).tier).toBe("QUEUE");
      __resetJudgeCache();
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "cold_pitch", sure: 0.5 }));
      expect((await judgeEmail({ ...PITCH, id: "s2", subject: "another pitch" })).tier).toBe(
        "QUEUE",
      );
      __resetJudgeCache();
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockRejectedValueOnce(new Error("provider down"));
      expect((await judgeEmail({ ...PITCH, id: "s3", subject: "a third" })).tier).toBe("QUEUE");
    });

    it("never asks about a sender the user has a history with", async () => {
      createCompletionMock.mockResolvedValue(scores());
      expect((await judgeEmail(PITCH, undefined, KNOWN)).tier).toBe("QUEUE");
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
    });

    it("never asks about mail that is not in QUEUE by default", async () => {
      createCompletionMock.mockResolvedValue(scores({ urgency: 0.95 }));
      expect((await judgeEmail(PITCH)).tier).toBe("PUSH");
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
      __resetJudgeCache();
      createCompletionMock.mockClear();
      createCompletionMock.mockResolvedValue(scores({ confidence: 0.3 }));
      expect((await judgeEmail({ ...PITCH, id: "s4", subject: "low confidence" })).tier).toBe(
        "QUEUE",
      );
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
    });

    it("never asks about spam-labelled mail or a Slack episode", async () => {
      createCompletionMock.mockResolvedValue(scores());
      await judgeEmail({ ...PITCH, labels: ["SPAM"] });
      await judgeEmail({
        from: "",
        subject: "",
        body: "quick question",
        slack: { conversation: "dm" },
      });
      expect(createCompletionMock).toHaveBeenCalledTimes(2);
    });
  });
});
