/**
 * The second look before answering (PEOPLE_HOME, mail/mail-caution.ts): plain
 * facts, no model. It speaks only for a first-time sender whose mail also names
 * a changed bank account or whose domain reads like one the user writes to.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const emailFindMany = vi.hoisted(() => vi.fn());
const sentFindMany = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => {
  const prisma = {
    emailMessage: { findMany: emailFindMany },
    sentMessage: { findMany: sentFindMany },
  };
  return { prisma, db: prisma };
});

import {
  CAUTION_SENT_SCAN,
  cautionFor,
  mailCautionFor,
  ownedDomain,
  resemblesDomain,
  saysPaymentChanged,
} from "../mail/mail-caution.js";

describe("saysPaymentChanged", () => {
  it.each([
    "입금 계좌가 변경되었습니다",
    "계좌번호 변경 안내",
    "새로운 계좌로 보내주세요",
    "Please use our new bank account from today.",
    "Our banking details have been updated.",
    "我们的账户已变更",
  ])("reads %s as a changed account", (text) => {
    expect(saysPaymentChanged(text)).toBe(true);
  });
  it.each([
    "계좌로 입금했습니다",
    "Your account details are safe",
    "다음 주 회의 시간이 변경되었습니다",
    "I opened a new account on the forum",
  ])("leaves %s alone", (text) => {
    expect(saysPaymentChanged(text)).toBe(false);
  });
});

describe("resemblesDomain", () => {
  it("keeps the part one owner registers", () => {
    expect(ownedDomain("mail.hanbit.co.kr")).toBe("hanbit.co.kr");
    expect(ownedDomain("a.b.acme.com")).toBe("acme.com");
  });
  it.each([
    ["hanblt.co.kr", "hanbit.co.kr"],
    ["hanbit-pay.com", "hanbit.co.kr"],
    ["hnabit.com", "hanbit.com"],
    ["hanbitt.com", "hanbit.com"],
  ])("%s reads like %s", (from, known) => {
    expect(resemblesDomain(from, known)).toBe(true);
  });
  it.each([
    ["hanbit.co.kr", "mail.hanbit.co.kr"],
    ["hanbit.com", "hanbit.co.kr"],
    ["gmall.com", "gmail.com"],
    ["abd.com", "abc.com"],
    ["orbit.com", "hanbit.com"],
  ])("%s is not a copy of %s", (from, known) => {
    expect(resemblesDomain(from, known)).toBe(false);
  });
});

describe("cautionFor", () => {
  const base = { sender: "pay@hanblt.co.kr", text: "안녕하세요", hasHistory: false, wroteTo: [] };
  it("says nothing about an ordinary first mail, or a sender with history", () => {
    expect(cautionFor(base)).toBeNull();
    expect(cautionFor({ ...base, text: "계좌가 변경되었습니다", hasHistory: true })).toBeNull();
  });
  it("names the person the address imitates", () => {
    expect(
      cautionFor({
        ...base,
        text: "입금 계좌가 변경되었습니다",
        wroteTo: ["a@else.com", "박지훈 <jihoon@hanbit.co.kr>"],
      }),
    ).toEqual({
      reasons: [
        { kind: "firstMail" },
        { kind: "lookalikeDomain", knownDomain: "hanbit.co.kr" },
        { kind: "paymentChange" },
      ],
      knownContact: { name: "박지훈", address: "jihoon@hanbit.co.kr" },
    });
  });
});

describe("mailCautionFor", () => {
  const email = {
    id: "e1",
    from: "Pay <PAY@new.example>",
    subject: "New bank account",
    body: "Please use our new bank account.",
    receivedAt: new Date("2026-12-20T00:00:00Z"),
  };
  beforeEach(() => {
    emailFindMany.mockReset().mockResolvedValue([]);
    sentFindMany.mockReset().mockResolvedValue([]);
  });
  it("reads only this user's earlier mail and sent mail", async () => {
    const caution = await mailCautionFor("user-1", email);
    expect(caution?.reasons.map((r) => r.kind)).toEqual(["firstMail", "paymentChange"]);
    expect(emailFindMany.mock.calls[0][0].where).toMatchObject({
      userId: "user-1",
      id: { not: "e1" },
      receivedAt: { lt: new Date("2026-12-06T00:00:00Z") },
    });
    for (const [query] of sentFindMany.mock.calls) {
      // Never an auto reply or an unsubscribe: the user did not write those.
      expect(query.where).toMatchObject({
        userId: "user-1",
        OR: [{ origin: null }, { origin: "user" }, { origin: "approved" }],
      });
    }
    expect(sentFindMany.mock.calls[1][0].take).toBe(CAUTION_SENT_SCAN);
  });
  it("is quiet once the user has written to or heard from the address", async () => {
    sentFindMany.mockResolvedValue([{ to: "pay@new.example" }]);
    expect(await mailCautionFor("user-1", email)).toBeNull();
    sentFindMany.mockResolvedValue([]);
    emailFindMany.mockResolvedValue([{ from: "Pay <pay@new.example>" }]);
    expect(await mailCautionFor("user-1", email)).toBeNull();
  });
  it("is not fooled by a real address that only contains the sender's", async () => {
    // pay@new.example is the start of both.
    sentFindMany.mockResolvedValue([{ to: "Pay <pay@new.example.com>, b@else.com" }]);
    emailFindMany.mockResolvedValue([{ from: "pay@new.example.com" }]);
    expect(await mailCautionFor("user-1", email)).not.toBeNull();
  });
  it("compares every address of a group mail", async () => {
    sentFindMany.mockResolvedValue([{ to: "A <a@else.com>, Jihoon <jihoon@hanbit.co.kr>" }]);
    const caution = await mailCautionFor("user-1", {
      ...email,
      from: "jihoon@hanblt.co.kr",
      subject: "Hi",
      body: "Hello",
    });
    expect(caution?.knownContact).toEqual({ name: "Jihoon", address: "jihoon@hanbit.co.kr" });
  });
});
