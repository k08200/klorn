/**
 * JUDGE_RISK_PUSH (default OFF): which machine-sent mail may keep the PUSH the
 * judge scored (lane-standard rule P3). Synthetic mail only; createCompletion
 * is mocked.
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
  isJudgeRiskPushEnabled,
  mayInterruptAsRiskAlert,
  readsAsAccountRiskAlert,
} from "../judge/risk-alert.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const URGENT = {
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.9,
          senderTrust: 0.3,
          reversibility: 0.2,
          urgency: 0.95,
          reason: "card charge blocked",
        }),
      },
    },
  ],
};

const KNOWN = {
  ...EMPTY_JUDGE_CONTEXT,
  senderFacts: {
    tierHistory: {},
    manualOverrides: 0,
    interaction: { emailCount: 14, lastEmailDaysAgo: 6, upcomingMeetings: 0 },
    commitments: null,
    engagement: null,
    readBehavior: null,
  },
};

const BLOCKED = {
  id: "r1",
  from: "KB Card <noreply@kbcard.example>",
  subject: "We blocked a suspicious overseas charge — confirm it was you",
  snippet: "A charge of USD 987.00 was blocked. Please confirm whether it was you.",
  labels: [] as string[],
};

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
  createCompletionMock.mockResolvedValue(URGENT);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("readsAsAccountRiskAlert", () => {
  it.each([
    [
      "We blocked an unusual sign-in to your account",
      "Review the activity and secure your account.",
    ],
    ["Your account has been locked for security reasons", "Verify your identity to unlock it."],
    ["We've paused your transfer to a new recipient", "Confirm it's you to release it."],
    ["[카드] 해외 이상거래 감지로 결제가 차단되었습니다", "본인 확인이 필요합니다."],
    ["[은행] 이체 보류 안내", "출금 요청이 보류되었습니다. 본인 확인 바랍니다."],
    ["【支付】已拦截一次异常登录", "请尽快核实并修改密码。"],
    ["【银行】检测到可疑交易，已冻结您的卡片", "请立即确认是否本人操作。"],
  ])("reads %s", (subject, body) => {
    expect(readsAsAccountRiskAlert({ subject, body })).toBe(true);
  });

  it.each([
    ["New sign-in on Apple iPhone", "If this was you, you don't need to do anything."],
    ["Your card was charged ₩48,000", "Thank you for your purchase."],
    ["Your one-time code is 482913", "It expires in 3 minutes."],
    ["Failed production deployment", "There was an error deploying to production."],
    ["[호스팅] 자동결제 실패 안내", "등록된 카드로 결제되지 않았습니다. 7일 이내 결제해 주세요."],
    ["배송 완료 안내", "주문하신 상품이 배송 완료되었습니다."],
    ["【快递】您的快件因地址不详暂时无法派送", "请补充地址。"],
  ])("does not read %s", (subject, body) => {
    expect(readsAsAccountRiskAlert({ subject, body })).toBe(false);
  });

  it("needs the service to have acted AND to ask the user to act", () => {
    expect(
      readsAsAccountRiskAlert({ subject: "Suspicious activity report", body: "Monthly summary." }),
    ).toBe(false);
  });
});

describe("mayInterruptAsRiskAlert", () => {
  it("needs a known sender whose From did not fail authentication", () => {
    expect(mayInterruptAsRiskAlert(BLOCKED, true)).toBe(true);
    expect(mayInterruptAsRiskAlert(BLOCKED, false)).toBe(false);
    expect(mayInterruptAsRiskAlert({ ...BLOCKED, senderAuthenticated: false }, true)).toBe(false);
    expect(mayInterruptAsRiskAlert({ ...BLOCKED, senderAuthenticated: null }, true)).toBe(true);
  });
});

describe("in the judge", () => {
  it("is off by default: a machine sender never interrupts", async () => {
    expect(isJudgeRiskPushEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_RISK_PUSH).toBe(false);
    const j = await judgeEmail(BLOCKED, undefined, KNOWN);
    expect(j.tier).toBe("QUEUE");
    expect(j.decidedBy).toBe("automated-sender");
  });

  describe("flag ON", () => {
    beforeEach(() => {
      vi.stubEnv("JUDGE_RISK_PUSH", "true");
    });

    it("lets a known service's risk alert keep its PUSH", async () => {
      const j = await judgeEmail(BLOCKED, undefined, KNOWN);
      expect(j.tier).toBe("PUSH");
    });

    it("still holds the same mail from an unknown sender or a failed DMARC", async () => {
      expect((await judgeEmail(BLOCKED)).tier).toBe("QUEUE");
      __resetJudgeCache();
      expect(
        (await judgeEmail({ ...BLOCKED, id: "r2", senderAuthenticated: false }, undefined, KNOWN))
          .tier,
      ).toBe("QUEUE");
    });

    it("still holds urgent machine mail that is not a risk alert", async () => {
      const deploy = {
        id: "r3",
        from: "Deploys <notifications@deploys.example>",
        subject: "Failed production deployment",
        snippet: "There was an error deploying to production.",
        labels: [] as string[],
      };
      expect((await judgeEmail(deploy, undefined, KNOWN)).tier).toBe("QUEUE");
    });

    it("still holds a risk alert that Gmail marked as spam", async () => {
      const j = await judgeEmail({ ...BLOCKED, id: "r4", labels: ["SPAM"] }, undefined, KNOWN);
      expect(j.tier).toBe("QUEUE");
    });

    it("does not raise a mail the judge did not score urgent", async () => {
      createCompletionMock.mockResolvedValue({
        choices: [
          {
            message: {
              content: JSON.stringify({
                confidence: 0.9,
                senderTrust: 0.3,
                reversibility: 0.9,
                urgency: 0.3,
                reason: "notice",
              }),
            },
          },
        ],
      });
      expect((await judgeEmail(BLOCKED, undefined, KNOWN)).tier).not.toBe("PUSH");
    });
  });
});
