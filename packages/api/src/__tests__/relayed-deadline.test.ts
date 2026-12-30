/**
 * JUDGE_RELAYED_PUSH (default OFF): a person's deadline relayed by a tool may
 * keep the PUSH the judge scored (lane-standard rule P1, convention C3).
 * Synthetic mail only; createCompletion is mocked.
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
  isJudgeRelayedPushEnabled,
  mayInterruptAsRelayedDeadline,
  namesACloseDeadline,
  relaysAPersonsMessage,
} from "../judge/relayed-deadline.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const scores = (urgency: number) => ({
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.9,
          senderTrust: 0.4,
          reversibility: 0.3,
          urgency,
          reason: "client decides tonight",
        }),
      },
    },
  ],
});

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

const RELAYED = {
  id: "d1",
  from: "Gigboard <donotreply@gigboard.example>",
  subject: "You have a new message from Ingrid Halvorsen",
  snippet:
    "Ingrid Halvorsen sent you a message: 'I'm deciding tonight. Can you confirm by 9pm today whether you can start on the 30th?'",
  labels: [] as string[],
};

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
  createCompletionMock.mockResolvedValue(scores(0.95));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("relaysAPersonsMessage", () => {
  it.each([
    ["You have a new message from Ingrid Halvorsen", "Ingrid sent you a message"],
    ["MSA v4", "Marcus Bell mentioned you in a comment in the following document"],
    ["[홈페이지 문의] 단체 주문 가능 여부", "문의 내용: 30세트 납품이 가능한지요?"],
    ["[마켓] 고객 문의가 접수되었습니다", "고객님께서 문의를 남기셨습니다."],
    ["【店铺】您的店铺收到一条买家留言", "留言内容：可以刻字吗？"],
    ["你收到了一条新私信", "用户给你发来一条私信"],
  ])("reads %s", (subject, body) => {
    expect(relaysAPersonsMessage({ subject, body })).toBe(true);
  });

  it.each([
    ["Your invoice #8842 was paid", "No action needed."],
    ["[카드] 결제 승인 48,000원", "이용해 주셔서 감사합니다."],
    ["Failed production deployment", "There was an error deploying to production."],
    ["【快递】您的订单已发货", "运单号 SF1904。"],
  ])("does not read %s", (subject, body) => {
    expect(relaysAPersonsMessage({ subject, body })).toBe(false);
  });
});

describe("namesACloseDeadline", () => {
  it.each([
    "Can you confirm by 9pm your time today?",
    "Need your sign-off by 6pm today",
    "I'm deciding tonight.",
    "Please answer within 3 hours.",
    "내일 오전까지 알려주실 수 있을까요?",
    "오늘 중으로 답변 부탁드립니다.",
    "今晚之前能回复吗？",
    "请在明天上午前确认。",
    "麻烦 2 小时内答复。",
  ])("reads %s", (body) => {
    expect(namesACloseDeadline({ body })).toBe(true);
  });

  it.each([
    "어제 주문했는데 색상을 바꿀 수 있을까요? 안 되면 그대로 보내주셔도 괜찮습니다.",
    "Could you send a quote by Friday next week?",
    "No rush, whenever you have time.",
    "12월 10일까지 납품이 가능한지 궁금합니다.",
    "下周五之前给我报价就可以。",
    "Today we shipped a new feature.",
  ])("does not read %s", (body) => {
    expect(namesACloseDeadline({ body })).toBe(false);
  });
});

describe("mayInterruptAsRelayedDeadline", () => {
  it("needs the relay, the deadline, a known sender and no failed authentication", () => {
    expect(mayInterruptAsRelayedDeadline(RELAYED, true)).toBe(true);
    expect(mayInterruptAsRelayedDeadline(RELAYED, false)).toBe(false);
    expect(mayInterruptAsRelayedDeadline({ ...RELAYED, senderAuthenticated: false }, true)).toBe(
      false,
    );
    expect(
      mayInterruptAsRelayedDeadline(
        { subject: "Your card was declined", body: "Update it by 6pm today." },
        true,
      ),
    ).toBe(false);
    expect(
      mayInterruptAsRelayedDeadline(
        { subject: "New message from Dana", body: "Could you send a quote next week?" },
        true,
      ),
    ).toBe(false);
  });
});

describe("judgeEmail with JUDGE_RELAYED_PUSH", () => {
  it("is off by default: the automated-sender floor holds the mail in QUEUE", async () => {
    expect(isJudgeRelayedPushEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_RELAYED_PUSH).toBe(false);
    const d = await judgeEmail(RELAYED, undefined, KNOWN);
    expect(d.tier).toBe("QUEUE");
  });

  it("lets the scored PUSH stand when on", async () => {
    vi.stubEnv("JUDGE_RELAYED_PUSH", "true");
    const d = await judgeEmail(RELAYED, undefined, KNOWN);
    console.log("DBG", JSON.stringify(d));
    expect(d.tier).toBe("PUSH");
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });

  it("never promotes a mail the model did not score PUSH", async () => {
    vi.stubEnv("JUDGE_RELAYED_PUSH", "true");
    createCompletionMock.mockResolvedValue(scores(0.3));
    const d = await judgeEmail(RELAYED, undefined, KNOWN);
    expect(d.tier).not.toBe("PUSH");
  });

  it("stays floored for an unknown sender, a DMARC failure and a spam label", async () => {
    vi.stubEnv("JUDGE_RELAYED_PUSH", "true");
    expect((await judgeEmail(RELAYED)).tier).toBe("QUEUE");
    __resetJudgeCache();
    expect(
      (await judgeEmail({ ...RELAYED, id: "d2", senderAuthenticated: false }, undefined, KNOWN))
        .tier,
    ).toBe("QUEUE");
    expect(
      (await judgeEmail({ ...RELAYED, id: "d3", labels: ["SPAM"] }, undefined, KNOWN)).tier,
    ).not.toBe("PUSH");
  });

  it("does not let a relayed message without a close deadline interrupt", async () => {
    vi.stubEnv("JUDGE_RELAYED_PUSH", "true");
    const d = await judgeEmail(
      {
        ...RELAYED,
        id: "d4",
        snippet: "Ingrid sent you a message: 'Could you send a quote sometime next week?'",
      },
      undefined,
      KNOWN,
    );
    expect(d.tier).toBe("QUEUE");
  });
});
