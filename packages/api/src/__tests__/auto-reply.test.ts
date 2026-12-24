/**
 * JUDGE_AUTO_REPLY_INFO (default OFF): auto-replies are INFO without a model
 * call (lane-standard rule I7); bounces are not. Synthetic mail only;
 * createCompletion is mocked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletionMock = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm/openai.js")>();
  return { ...actual, createCompletion: createCompletionMock };
});

import {
  headersSayAutoReply,
  isAutoReply,
  isBounce,
  isJudgeAutoReplyInfoEnabled,
} from "../judge/auto-reply.js";
import { __resetJudgeCache } from "../judge/judge-cache.js";
import { EMPTY_JUDGE_CONTEXT, judgeEmail } from "../judge/poc-judge.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const CALM = {
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.8,
          senderTrust: 0.7,
          reversibility: 0.9,
          urgency: 0.2,
          reason: "a colleague is away",
        }),
      },
    },
  ],
};

const OOO = {
  id: "a1",
  from: "Omar Haddad <omar@northwind.example>",
  subject: "Automatic reply: Renewal terms for 2027",
  snippet: "I am out of the office until Monday with limited access to email.",
  labels: [] as string[],
  autoReplied: true,
};

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
  createCompletionMock.mockResolvedValue(CALM);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("headersSayAutoReply", () => {
  it.each([
    [{ autoSubmitted: "auto-replied" }],
    [{ autoSubmitted: "Auto-Replied; owner-email=omar@northwind.example" }],
    [{ precedence: "auto_reply" }],
    [{ xAutoreply: "yes" }],
    [{ xAutorespond: "Out of office" }],
  ])("reads %j", (headers) => {
    expect(headersSayAutoReply(headers)).toBe(true);
  });

  it.each([
    [null],
    [{}],
    [{ autoSubmitted: "auto-generated" }],
    [{ autoSubmitted: "no" }],
    [{ precedence: "bulk" }],
  ])("does not read %j", (headers) => {
    expect(headersSayAutoReply(headers)).toBe(false);
  });
});

describe("isAutoReply", () => {
  it.each([
    "Automatic reply: Renewal terms for 2027",
    "Auto-Reply: Re: invoice",
    "Out of Office: back on Monday",
    "[자동응답] 부재중입니다 (11/23~11/25 연차)",
    "[부재중] 12월 2일 복귀 예정입니다",
    "自动回复：关于报价",
    "【自动回复】您的邮件已收到",
  ])("reads the subject %s when no header was captured", (subject) => {
    expect(isAutoReply({ from: "Dana <dana@northwind.example>", subject })).toBe(true);
  });

  it.each([
    "Re: Renewal terms for 2027",
    "Are you out of the office next week?",
    "자동응답 설정 방법 문의드립니다",
    "关于自动回复功能的报价",
  ])("does not read %s", (subject) => {
    expect(isAutoReply({ from: "Dana <dana@northwind.example>", subject })).toBe(false);
  });

  it("trusts the header whatever the subject says", () => {
    expect(
      isAutoReply({
        from: "Help <help@vendor.example>",
        subject: "[접수] 문의",
        autoReplied: true,
      }),
    ).toBe(true);
  });

  it("never takes a bounce for an auto-reply", () => {
    const bounce = {
      from: "Mail Delivery Subsystem <mailer-daemon@mail.example>",
      subject: "Delivery Status Notification (Failure)",
      autoReplied: true,
    };
    expect(isBounce(bounce)).toBe(true);
    expect(isAutoReply(bounce)).toBe(false);
    expect(
      isAutoReply({
        from: "Dana <dana@northwind.example>",
        subject: "Undeliverable: quote",
        autoReplied: true,
      }),
    ).toBe(false);
    expect(
      isAutoReply({
        from: "메일 <postmaster@mail.example>",
        subject: "메일 반송 안내",
        autoReplied: true,
      }),
    ).toBe(false);
  });
});

describe("judgeEmail with JUDGE_AUTO_REPLY_INFO", () => {
  it("is off by default: the model decides", async () => {
    expect(isJudgeAutoReplyInfoEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_AUTO_REPLY_INFO).toBe(false);
    const j = await judgeEmail(OOO);
    expect(j.source).toBe("llm");
    expect(j.tier).toBe("QUEUE");
  });

  it("files an auto-reply as INFO without a model call when on", async () => {
    vi.stubEnv("JUDGE_AUTO_REPLY_INFO", "true");
    const j = await judgeEmail(OOO);
    expect(j.tier).toBe("INFO");
    expect(j.source).toBe("fast-path");
    expect(createCompletionMock).not.toHaveBeenCalled();
  });

  it("leaves a bounce to the model", async () => {
    vi.stubEnv("JUDGE_AUTO_REPLY_INFO", "true");
    const j = await judgeEmail({
      id: "a2",
      from: "Mail Delivery Subsystem <mailer-daemon@mail.example>",
      subject: "Delivery Status Notification (Failure)",
      snippet: "Your message to dana@northwind.example could not be delivered.",
      labels: [],
      autoReplied: true,
    });
    expect(j.source).toBe("llm");
  });

  it("keeps the user's pin above the rule", async () => {
    vi.stubEnv("JUDGE_AUTO_REPLY_INFO", "true");
    const j = await judgeEmail(OOO, undefined, { ...EMPTY_JUDGE_CONTEXT, pinnedTier: "PUSH" });
    expect(j.tier).toBe("PUSH");
    expect(j.source).toBe("pinned-rule");
  });
});
