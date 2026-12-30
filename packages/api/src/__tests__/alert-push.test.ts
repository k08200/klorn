import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** JUDGE_ALERT_PUSH (default OFF): which machine-sent mail may ring. Synthetic mail only. */
const mocks = vi.hoisted(() => ({ complete: vi.fn() }));
vi.mock("../llm/openai.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../llm/openai.js")>()),
  createCompletion: mocks.complete,
}));

import {
  isJudgeAlertPushOpenTo,
  mayRingAsAlert,
  readsAsRiskAlert,
  readsAsStoppedPayment,
  vouchedAgainstPhishing,
} from "../judge/alert-push.js";
import { __resetJudgeCache } from "../judge/judge-cache.js";
import { EMPTY_JUDGE_CONTEXT, judgeEmail } from "../judge/poc-judge.js";
import { linkHostsOf, mailLinkHosts } from "../judge/v3/mail-links.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const score = (urgency: number) => ({
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.9,
          senderTrust: 0.3,
          reversibility: 0.3,
          urgency,
          reason: "alert",
        }),
      },
    },
  ],
});
const mail = {
  id: "m1",
  from: "Hostlane <no-reply@hostlane.example>",
  subject: "Your site is offline: payment failed",
  snippet: "We could not charge your card, so your plan was suspended today.",
  labels: [] as string[],
  senderAuthenticated: true as boolean | null,
};
const proven = { ...EMPTY_JUDGE_CONTEXT, provenSender: true };
const lane = async (over: object = {}, context = proven, user = "founder") => {
  __resetJudgeCache();
  return (await judgeEmail({ ...mail, ...over }, user, context)).tier;
};

beforeEach(() => {
  mocks.complete.mockReset().mockResolvedValue(score(0.9));
  vi.stubEnv("JUDGE_ALERT_PUSH", "cohort");
  vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "founder");
});
afterEach(() => vi.unstubAllEnvs());

describe("the wording", () => {
  it.each([
    ["Payment failed for your workspace", "Your workspace has been suspended."],
    ["정기결제 실패 안내", "쇼핑몰 접속이 제한되었습니다."],
    ["자동결제 미승인", "서버 이용이 정지되었습니다."],
    ["自动续费扣款失败", "实例已停机。"],
  ])("reads a stopped payment: %s", (subject, body) => {
    expect(readsAsStoppedPayment({ subject, body })).toBe(true);
  });

  it.each([
    ["Payment received", "Thank you. Your plan is active."],
    ["Payment failed", "We will try your card again in five days. Nothing changes until then."],
    ["서버 점검 안내", "내일 새벽 서비스가 일시 중단됩니다."],
    ["续费成功", "您的服务已续期一年。"],
  ])("does not read %s as one", (subject, body) => {
    expect(readsAsStoppedPayment({ subject, body })).toBe(false);
  });

  it("reads a service that acted on a risk and asks, not a report of what happened", () => {
    const blocked = { subject: "We blocked a sign-in", body: "Please confirm it was you." };
    expect(readsAsRiskAlert(blocked)).toBe(true);
    expect(readsAsRiskAlert({ subject: "New sign-in on iPhone", body: "Welcome back." })).toBe(
      false,
    );
  });
});

describe("who may ring", () => {
  it("only a sender the mail server proved, with proven mail before", () => {
    expect(mayRingAsAlert(mail, true)).toBe(true);
    expect(mayRingAsAlert(mail, false)).toBe(false);
    // No check at all (Naver), or a failed one.
    expect(mayRingAsAlert({ ...mail, senderAuthenticated: null }, true)).toBe(false);
    expect(mayRingAsAlert({ ...mail, senderAuthenticated: false }, true)).toBe(false);
  });
});

describe("in the judge", () => {
  it("lets the alert ring, for the cohort only", async () => {
    expect(await lane()).toBe("PUSH");
    expect(await lane({}, proven, "someone-else")).toBe("QUEUE");
  });

  it("is off when unset", async () => {
    vi.stubEnv("JUDGE_ALERT_PUSH", "");
    expect(isJudgeAlertPushOpenTo("founder")).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_ALERT_PUSH).toBe(false);
    expect(await lane()).toBe("QUEUE");
  });

  it.each([
    ["a deploy failure", { subject: "Failed production deployment", snippet: "Build error." }],
    ["mail Gmail marked as spam", { labels: ["SPAM"] }],
    ["a sender with no check", { senderAuthenticated: null }],
  ])("still holds %s", async (_, over) => {
    expect(await lane(over)).toBe("QUEUE");
  });

  it("still holds a sender without history, and what the model did not find urgent", async () => {
    expect(await lane({}, EMPTY_JUDGE_CONTEXT)).toBe("QUEUE");
    mocks.complete.mockResolvedValue(score(0.5));
    expect(await lane()).not.toBe("PUSH");
  });
});

describe("the made-up alerts", () => {
  const { items } = JSON.parse(
    readFileSync(new URL("../../eval/lane-bench-alerts-c.json", import.meta.url), "utf8"),
  );
  it("lets no scam and no ordinary notice through, however it is scored", () => {
    const through = items.filter(
      (i: { subject: string; body: string; context: { auth: string; relationship: string } }) =>
        mayRingAsAlert(
          { subject: i.subject, body: i.body, senderAuthenticated: i.context.auth === "pass" },
          i.context.relationship !== "first_contact",
        ),
    );
    const wrong = through.filter(
      (i: { gold: string; kind: string }) => i.gold !== "PUSH" && i.kind !== "payment_failed",
    );
    expect(wrong.map((i: { id: string }) => i.id)).toEqual([]);
    expect(through.map((i: { id: string }) => i.id)).toEqual(
      expect.arrayContaining(["ac-009", "ac-013", "ac-015", "ac-019"]),
    );
  });
});

describe("mail the phishing check leaves alone", () => {
  const from = "Bank <fds@bank.example>";
  const body = "We stopped your transfer. Was this you? https://safe.bank.example/a";
  const alert = { from, subject: "Transfer on hold", body, senderAuthenticated: true };
  const vouched = (over: object = {}, known = true) => {
    const mail = { ...alert, ...over };
    return vouchedAgainstPhishing({ linkHosts: linkHostsOf(mail.from, mail.body), ...mail }, known);
  };

  it("is a proven sender's, with links to its own domain only", () => {
    expect(vouched()).toBe(true);
    expect(vouched({}, false)).toBe(false);
    expect(vouched({ senderAuthenticated: null })).toBe(false);
    expect(vouched({ body: `${body} https://login.elsewhere.example/x` })).toBe(false);
    expect(vouched({ body: "We stopped your transfer. Was this you?" })).toBe(false);
    expect(vouched({ linkHosts: undefined })).toBe(false);
  });

  it.each([
    "Reply with your password to release it.",
    "Not you? Call +1 (888) 555-0143 now.",
    "Please pay to our new bank account below.",
    "변경된 계좌로 입금해 주세요.",
    "请汇款到新的账户。",
  ])("is never mail that says: %s", (text) => {
    expect(vouched({ body: `${body} ${text}` })).toBe(false);
  });

  it("sees a foreign link behind a word in the HTML part", () => {
    const html = (href: string) => `<p>We stopped it.</p><a href="${href}">Answer</a>`;
    const hosts = (href: string) => mailLinkHosts({ from, body, htmlBody: html(href) });
    expect(hosts("https://safe.bank.example/a")).toBe("own");
    expect(hosts("https://login.elsewhere.example/x")).toBe("foreign");
  });

  it("saves the call and lets the alert ring", async () => {
    vi.stubEnv("JUDGE_PHISHING_FLOOR", "true");
    const mail = { ...alert, id: "v1", labels: [], snippet: body, linkHosts: "own" as const };
    __resetJudgeCache();
    expect((await judgeEmail(mail, "founder", proven)).tier).toBe("PUSH");
    expect(mocks.complete).toHaveBeenCalledTimes(1);
  });

  it("vouches for none of the made-up scams", () => {
    const sets = ["alerts-a", "alerts-b", "alerts-c", "scam-dressed-1", "failed-check-1", "v1"];
    let scams = 0;
    for (const name of sets) {
      const { items } = JSON.parse(
        readFileSync(new URL(`../../eval/lane-bench-${name}.json`, import.meta.url), "utf8"),
      );
      for (const i of items) {
        if (i.rule !== "F1") continue;
        scams++;
        const known = i.context.relationship !== "first_contact";
        const mail = { from: i.from, subject: i.subject, body: i.body };
        expect(vouched({ ...mail, senderAuthenticated: i.context.auth === "pass" }, known)).toBe(
          false,
        );
      }
    }
    expect(scams).toBeGreaterThan(100);
  });
});
