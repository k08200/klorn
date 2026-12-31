/**
 * The line in a code's mail that offers the 10-minute delete (mail/mail-notes.ts):
 * only for a mail auto-tidy would take, only to someone who never had it on.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.hoisted(() => vi.fn());
vi.mock("../db.js", () => {
  const db = { automationConfig: { findUnique } };
  return { prisma: db, db };
});
const isSuspectedFraud = vi.hoisted(() => vi.fn());
vi.mock("../mail/suspected-fraud.js", () => ({ isSuspectedFraud, fraudAmong: vi.fn() }));

import { mailNotesFor } from "../mail/mail-notes.js";

const mail = (subject: string, body = "") => ({
  id: "m1",
  from: "Acme <no-reply@acme.example>",
  subject,
  snippet: null,
  body,
  fromAddress: "no-reply@acme.example",
  linkedInboxAccountId: null,
  dmarcPass: true,
  receivedAt: new Date("2026-12-30T03:00:00Z"),
});
const offered = async (subject: string, body?: string) =>
  (await mailNotesFor("u1", mail(subject, body))).offerCodeTidy;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("MAIL_AUTO_TIDY_ENABLED", "on");
  vi.stubEnv("CODE_TIDY_OFFER_ENABLED", "on");
  findUnique.mockReset().mockResolvedValue(null);
  isSuspectedFraud.mockReset().mockResolvedValue(false);
});

/** 30 code mails, then 30 that look like one. */
const DIGITS = ["482913", "0042", "77120934", "615208", "903311"];
const CODES: [string, string][] = DIGITS.flatMap((n): [string, string][] => [
  [`Your verification code: ${n}`, ""],
  ["Your sign-in code", `Your code is ${n}.`],
  ["One-time passcode", `Hello,\n\n${n}\n\nIt expires in 10 minutes.`],
  ["[에이컴] 로그인 인증번호", `인증번호는 ${n}입니다.`],
  ["일회용 비밀번호 안내", `일회용 비밀번호: ${n}`],
  [`인증코드 ${n}`, "10분 안에 입력해 주세요."],
]);
const LOOKALIKES: [string, string][] = [
  ...DIGITS.flatMap((n): [string, string][] => [
    [`Your order ${n} has shipped`, `Tracking code: ${n}`],
    [`Your 20% promo code: ${n}`, `Use code ${n} at checkout.`],
    ["쿠폰번호 안내", `쿠폰번호: ${n}`],
    [`예약번호 ${n}`, "예약이 확정되었습니다."],
    ["Your verification code", "Open the app to see it."],
  ]),
  ["Your verification code: 123456", "Your code is 654321."],
  ["New sign-in to your account", "If this was not you, change your password. 482913"],
  ["Verify your email address", "Click the link to confirm."],
  ["인증번호", "앱에서 확인해 주세요."],
  ["ZIP code 94107 is now served", "We deliver to 94107."],
];

describe("the offer in a code's mail", () => {
  it("30 of 30 code mails, 0 of 30 look-alikes", async () => {
    expect([CODES.length, LOOKALIKES.length]).toEqual([30, 30]);
    const hits = async (mails: [string, string][]) => {
      const results = await Promise.all(mails.map(([s, b]) => offered(s, b)));
      return mails.filter((_, i) => results[i]);
    };
    expect(await hits(CODES)).toHaveLength(30);
    expect(await hits(LOOKALIKES)).toEqual([]);
  });

  it("not beside a mail suspected of fraud", async () => {
    isSuspectedFraud.mockResolvedValue(true);
    expect(await offered(...(CODES[0] as [string, string]))).toBe(false);
  });

  it("a mail without a code costs no settings read, and no look for fraud", async () => {
    await offered("Lunch on Friday?");
    expect(findUnique).not.toHaveBeenCalled();
    expect(isSuspectedFraud).not.toHaveBeenCalled();
  });

  it.each([
    ["it is on", { autoTidyCodes: true, autoTidyCodesAt: new Date(), autoTidyStoppedAt: null }],
    [
      "they turned it off",
      { autoTidyCodes: false, autoTidyCodesAt: new Date(), autoTidyStoppedAt: null },
    ],
    [
      "their restores stopped it",
      { autoTidyCodes: false, autoTidyCodesAt: null, autoTidyStoppedAt: new Date() },
    ],
  ])("not when %s", async (_name, row) => {
    findUnique.mockResolvedValue(row);
    expect(await offered(...(CODES[0] as [string, string]))).toBe(false);
  });

  it.each([
    ["CODE_TIDY_OFFER_ENABLED"],
    ["MAIL_AUTO_TIDY_ENABLED"],
  ])("not while %s is closed, and nothing is read", async (flag) => {
    vi.stubEnv(flag, "");
    expect(await offered(...(CODES[0] as [string, string]))).toBe(false);
    expect(findUnique).not.toHaveBeenCalled();
  });
});
