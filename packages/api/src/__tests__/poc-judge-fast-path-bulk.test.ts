/**
 * JUDGE_FAST_PATH_NEEDS_BULK (default OFF): the marketing fast-path no longer
 * silences mail known to carry no List-Unsubscribe header. Synthetic mail;
 * createCompletion is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletionMock = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm/openai.js")>();
  return { ...actual, createCompletion: createCompletionMock };
});

import { __resetJudgeCache } from "../judge/judge-cache.js";
import { isJudgeFastPathNeedsBulkEnabled, judgeEmail } from "../judge/poc-judge.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const SCORES = {
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.9,
          senderTrust: 0.5,
          reversibility: 0.5,
          urgency: 0.3,
          reason: "a sponsorship inquiry",
        }),
      },
    },
  ],
};

const INQUIRY = {
  id: "f1",
  from: "Mina Seo <mina.seo@brightloop.example>",
  subject: "Sponsoring your January newsletter",
  snippet: "We'd like to book the top slot for two issues. What are your rates?",
  labels: ["INBOX", "CATEGORY_PROMOTIONS"],
  hasListUnsubscribe: false,
};

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
  createCompletionMock.mockResolvedValue(SCORES);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("JUDGE_FAST_PATH_NEEDS_BULK", () => {
  it("is off by default: the Promotions label silences without a model call", async () => {
    expect(isJudgeFastPathNeedsBulkEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_FAST_PATH_NEEDS_BULK).toBe(false);
    const j = await judgeEmail(INQUIRY);
    expect(j.tier).toBe("SILENT");
    expect(j.source).toBe("fast-path");
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  describe("flag ON", () => {
    beforeEach(() => {
      vi.stubEnv("JUDGE_FAST_PATH_NEEDS_BULK", "true");
    });

    it("sends Promotions-labelled mail without List-Unsubscribe to the model", async () => {
      const j = await judgeEmail(INQUIRY);
      expect(j.source).toBe("llm");
      expect(j.tier).toBe("QUEUE");
    });

    it("does the same for a subject marker on non-bulk mail", async () => {
      const j = await judgeEmail({
        id: "f2",
        from: "Meetly <no-reply@meetly.example>",
        subject: "[알림] 신청하신 설명회가 내일 시작됩니다",
        snippet: "내일 오후 2시에 시작합니다.",
        labels: ["INBOX"],
        hasListUnsubscribe: false,
      });
      expect(j.source).toBe("llm");
    });

    it("keeps the fast-path for bulk mail", async () => {
      const j = await judgeEmail({ ...INQUIRY, id: "f3", hasListUnsubscribe: true });
      expect(j.tier).toBe("SILENT");
      expect(j.source).toBe("fast-path");
      expect(createCompletionMock).not.toHaveBeenCalled();
    });

    it("keeps the fast-path when the header is unknown", async () => {
      const { hasListUnsubscribe: _unknown, ...noHeader } = INQUIRY;
      const j = await judgeEmail({ ...noHeader, id: "f4" });
      expect(j.source).toBe("fast-path");
      const k = await judgeEmail({ ...INQUIRY, id: "f5", hasListUnsubscribe: null });
      expect(k.source).toBe("fast-path");
      expect(createCompletionMock).not.toHaveBeenCalled();
    });
  });
});
