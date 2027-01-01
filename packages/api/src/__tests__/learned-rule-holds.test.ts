import { describe, expect, it } from "vitest";
import {
  CONTACT_ENGAGEMENT_IN_JUDGE,
  LEARNED_RULES_IN_JUDGE,
  SENDER_TRAITS_IN_JUDGE,
} from "../config.js";
import { EMPTY_JUDGE_CONTEXT, type JudgeContext, learnedRuleHolds } from "../judge/poc-judge.js";

const rule = { pattern: "sender-domain" as const, value: "acme.example", tier: "INFO" as const };
const mail = { from: "a@acme.example", subject: "Notes", snippet: "For your records." } as never;
const wroteWith = (importance: number): JudgeContext =>
  ({ ...EMPTY_JUDGE_CONTEXT, senderFacts: { engagement: { importance } } }) as never;

describe("what was learned about a person", () => {
  it("is on for every account unless a switch says false", () => {
    expect([LEARNED_RULES_IN_JUDGE, SENDER_TRAITS_IN_JUDGE, CONTACT_ENGAGEMENT_IN_JUDGE]).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("decides mail of a house nobody writes with", () => {
    expect(learnedRuleHolds(rule, mail, EMPTY_JUDGE_CONTEXT)).toBe(true);
    expect(learnedRuleHolds(rule, mail, wroteWith(0))).toBe(true);
  });

  it("leaves urgent mail, and mail of people the person writes with, to the model", () => {
    const urgent = { ...(mail as object), subject: "URGENT: action required today" } as never;
    expect(learnedRuleHolds(rule, urgent, EMPTY_JUDGE_CONTEXT)).toBe(false);
    expect(learnedRuleHolds(rule, mail, wroteWith(0.4))).toBe(false);
  });
});
