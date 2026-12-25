/** Policy v3.5: marketing mail that may be a scam is judged instead of filed unseen. Synthetic mail. */
import { describe, expect, it } from "vitest";
import { decideLiveLane, type LiveDecisionInput } from "../judge/v3/live-decision.js";
import { marketingNeedsFacts, wantsHandover } from "../judge/v3/marketing-check.js";
import { laneFromFactsV3, type PolicyInput } from "../judge/v3/policy.js";
import type { FactsV1 } from "../judge/v3/policy-types.js";

const NOW = new Date("2026-12-10T03:00:00Z");
const mail = (body: string, subject = "A little something") => ({ subject, body, snippet: "" });

describe("marketingNeedsFacts", () => {
  it.each([
    "Log in to claim your points before midnight",
    "Please verify your account to keep the reward",
    "Enter your card details to receive the refund",
    "A small delivery fee applies",
    "로그인하시면 포인트가 지급됩니다",
    "수수료 1,200원을 입금해 주세요",
    "请登录并填写银行卡信息领取奖励",
    "請登入並驗證您的帳戶",
  ])("reads a mail that wants something handed over: %s", (body) => {
    expect(marketingNeedsFacts("v3.5", mail(body), true)).toBe(true);
    expect(marketingNeedsFacts("v3.4", mail(body), true)).toBe(false);
  });

  it("reads any mail whose sender check failed; no verdict is not a failure", () => {
    expect(marketingNeedsFacts("v3.5", mail("Big sale"), false)).toBe(true);
    expect(marketingNeedsFacts("v3.5", mail("Big sale"), null)).toBe(false);
  });

  it.each([
    "20% off all mugs this weekend",
    "주말 한정 전 품목 20% 할인",
    "周末全场八折",
  ])("leaves a plain sale to the fast path: %s", (body) => {
    expect(marketingNeedsFacts("v3.5", mail(body), true)).toBe(false);
  });
});

describe("decideLiveLane for the marketing fast path", () => {
  const facts: FactsV1 = {
    asks: [{ kind: "provide", object: "card", due: null, evidence: "enter your card details" }],
    addressedTo: "bulk",
    threadTurn: "none",
    event: null,
    transaction: null,
    risk: ["phishing_suspect"],
    kind: "promotion",
    ambiguous: false,
  };
  const decide = (over: Partial<LiveDecisionInput> = {}, f = facts) =>
    decideLiveLane({
      v2Tier: "SILENT",
      v2Source: "fast-path",
      email: { from: "Points <a@b.example>", ...mail("Enter your card details to claim") },
      receivedAt: NOW,
      decidedAt: NOW,
      basis: { kind: "llm", facts: f, relationship: null, signals: null },
      senderAuthenticated: true,
      policyVersion: "v3.5",
      ...over,
    });

  it("shows the scam, and keeps a genuine promotion quiet", () => {
    expect(decide()).toMatchObject({ lane: "QUEUE", precedence: false, policyVersion: "v3.5" });
    expect(decide({}, { ...facts, risk: [], asks: [] }).lane).toBe("SILENT");
  });

  it("keeps the fast path without facts, for other mail, other sources and earlier versions", () => {
    const silent = { lane: "SILENT", precedence: true };
    expect(decide({ basis: { kind: "none", pre: null, relationship: null } })).toMatchObject(
      silent,
    );
    expect(decide({ email: { from: "a@b.example", ...mail("Big sale") } })).toMatchObject(silent);
    expect(decide({ v2Source: "learned-rule" })).toMatchObject(silent);
    expect(decide({ manualOverride: true })).toMatchObject(silent);
    expect(decide({ policyVersion: "v3.4" })).toMatchObject(silent);
  });
});

describe("what the text asks for decides, not the extractor's word for it", () => {
  const scam = (over: Partial<PolicyInput> = {}) =>
    laneFromFactsV3({
      facts: {
        asks: [{ kind: "reply", object: "the code", due: null, evidence: "reply with that code" }],
        addressedTo: "bulk",
        threadTurn: "none",
        event: null,
        transaction: null,
        risk: ["phishing_suspect"],
        kind: "promotion",
        ambiguous: false,
      },
      relationship: null,
      decidedAt: NOW,
      version: "v3.5",
      ...over,
    }).lane;

  it("a suspected scam that asks for a code by reply stays visible", () => {
    expect(wantsHandover(mail("Reply to this email with the 6-digit code"))).toBe(true);
    expect(wantsHandover(mail("문자로 받은 6자리 숫자를 회신해 주세요"))).toBe(true);
    expect(wantsHandover(mail("把这 6 位数字回复到本邮件"))).toBe(true);
    expect(scam({ wantsHandover: true })).toBe("QUEUE");
    expect(scam({ wantsHandover: false })).toBe("SILENT");
    expect(scam({ wantsHandover: true, version: "v3.4" })).toBe("SILENT");
  });
});
