/**
 * JUDGE_BULK_KIND (default OFF): which mail gets the bulk question, and where
 * each answer files it. createCompletion is mocked; synthetic mail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletionMock = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm/openai.js")>();
  return { ...actual, createCompletion: createCompletionMock };
});

import {
  BULK_READING_REASON,
  BULK_SILENT_REASON,
  buildBulkKindPrompt,
  bulkKindFromAnswer,
  bulkOutcome,
  isJudgeBulkKindEnabled,
} from "../judge/bulk-kind.js";
import { __resetJudgeCache } from "../judge/judge-cache.js";
import { EMPTY_JUDGE_CONTEXT, judgeEmail } from "../judge/poc-judge.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const answer = (obj: unknown) => ({ choices: [{ message: { content: JSON.stringify(obj) } }] });
const scores = (extra: Record<string, number> = {}) =>
  answer({
    confidence: 0.9,
    senderTrust: 0.5,
    reversibility: 0.8,
    urgency: 0.2,
    reason: "a weekly roundup",
    ...extra,
  });

const NEWSLETTER = {
  id: "b1",
  from: "The Ledger Weekly <hello@ledgerweekly.example>",
  subject: "This week: three pricing experiments worth copying",
  snippet: "Our editors read 40 teardown posts so you don't have to.",
  labels: [] as string[],
  hasListUnsubscribe: true,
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

describe("bulkKindFromAnswer", () => {
  it("acts only on a known kind the model is sure of", () => {
    expect(bulkKindFromAnswer({ kind: "reading", sure: 0.9 })).toBe("reading");
    expect(bulkKindFromAnswer({ kind: "engagement_bait", sure: 0.7 })).toBe("engagement_bait");
    expect(bulkKindFromAnswer({ kind: "reading", sure: 0.69 })).toBeNull();
    expect(bulkKindFromAnswer({ kind: "none", sure: 1 })).toBeNull();
    expect(bulkKindFromAnswer({ kind: "toString", sure: 1 })).toBeNull();
    expect(bulkKindFromAnswer({ kind: "reading" })).toBeNull();
    expect(bulkKindFromAnswer({ kind: "reading", sure: "high" })).toBeNull();
    expect(bulkKindFromAnswer({})).toBeNull();
  });
});

describe("bulkOutcome", () => {
  it("files reading in INFO and every selling kind in SILENT", () => {
    expect(bulkOutcome("reading")).toEqual({ tier: "INFO", reason: BULK_READING_REASON });
    for (const kind of ["promotion", "cold_pitch", "engagement_bait", "event_promotion"] as const) {
      expect(bulkOutcome(kind)).toEqual({ tier: "SILENT", reason: BULK_SILENT_REASON });
    }
  });
});

describe("buildBulkKindPrompt", () => {
  it("wraps the mail as untrusted and says that filing real mail is worse", () => {
    const prompt = buildBulkKindPrompt(NEWSLETTER);
    expect(prompt).toMatch(/subject: <untrusted_content source="email:subject">/);
    expect(prompt).toContain("wrongly filing a mail that needs the recipient is much worse");
    expect(prompt).toContain("a person wrote it");
  });
});

describe("in the judge", () => {
  it("is off by default: one call, the newsletter stays in QUEUE", async () => {
    expect(isJudgeBulkKindEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_BULK_KIND).toBe(false);
    createCompletionMock.mockResolvedValue(scores());
    expect((await judgeEmail(NEWSLETTER, undefined, KNOWN)).tier).toBe("QUEUE");
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });

  describe("flag ON", () => {
    beforeEach(() => {
      vi.stubEnv("JUDGE_BULK_KIND", "true");
    });

    it("files subscribed reading in INFO, also from a sender with history", async () => {
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "reading", sure: 0.9 }));
      const j = await judgeEmail(NEWSLETTER, undefined, KNOWN);
      expect(j.tier).toBe("INFO");
      expect(j.reason).toBe(BULK_READING_REASON);
      expect(j.decidedBy).toBe("transactional");
      expect(j.autoEligible).toBe(false);
    });

    it("files engagement bait in SILENT", async () => {
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "engagement_bait", sure: 0.95 }));
      const j = await judgeEmail(
        { ...NEWSLETTER, id: "b2", subject: "You have 12 new notifications" },
        undefined,
        KNOWN,
      );
      expect(j.tier).toBe("SILENT");
      expect(j.reason).toBe(BULK_SILENT_REASON);
      expect(j.decidedBy).toBe("marketing");
    });

    it("leaves the mail in QUEUE on 'none', an unsure answer or a failed call", async () => {
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "none", sure: 0.9 }));
      expect((await judgeEmail(NEWSLETTER)).tier).toBe("QUEUE");
      __resetJudgeCache();
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "reading", sure: 0.5 }));
      expect((await judgeEmail({ ...NEWSLETTER, id: "b3", subject: "unsure" })).tier).toBe("QUEUE");
      __resetJudgeCache();
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockRejectedValueOnce(new Error("provider down"));
      expect((await judgeEmail({ ...NEWSLETTER, id: "b4", subject: "failed" })).tier).toBe("QUEUE");
    });

    it("never asks about mail without the unsubscribe header", async () => {
      createCompletionMock.mockResolvedValue(scores());
      await judgeEmail({ ...NEWSLETTER, hasListUnsubscribe: false }, undefined, KNOWN);
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
    });

    it("never asks about mail that is not in QUEUE by default", async () => {
      createCompletionMock.mockResolvedValue(scores({ urgency: 0.95 }));
      expect((await judgeEmail(NEWSLETTER)).tier).toBe("PUSH");
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
      __resetJudgeCache();
      createCompletionMock.mockClear();
      createCompletionMock.mockResolvedValue(scores({ confidence: 0.3 }));
      expect((await judgeEmail({ ...NEWSLETTER, id: "b5", subject: "low" })).tier).toBe("QUEUE");
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
    });

    it("never asks about spam-labelled mail", async () => {
      createCompletionMock.mockResolvedValue(scores());
      await judgeEmail({ ...NEWSLETTER, labels: ["SPAM"] });
      expect(createCompletionMock).toHaveBeenCalledTimes(1);
    });

    it("asks bulk mail once even when the sales check is also on", async () => {
      vi.stubEnv("JUDGE_SALES_SILENT", "true");
      createCompletionMock
        .mockResolvedValueOnce(scores())
        .mockResolvedValueOnce(answer({ kind: "none", sure: 0.9 }));
      expect((await judgeEmail(NEWSLETTER)).tier).toBe("QUEUE");
      expect(createCompletionMock).toHaveBeenCalledTimes(2);
    });
  });
});
