/**
 * JUDGE_PHISHING_FLOOR (default OFF; docs/judge/lane-standard.md rule F1). Locks:
 *  - the scoring prompt is the same with the flag on or off (a longer scoring
 *    prompt was measured to move unrelated lanes);
 *  - flag OFF: one call per mail, and nothing about phishing anywhere;
 *  - flag ON: only a mail that would interrupt (PUSH / MEETING) gets a second,
 *    separate phishing call; a flagged mail stays visible in QUEUE; a failed
 *    check leaves the lane as scored;
 *  - a Slack episode and a mail that would not interrupt cost no second call;
 *  - a mail that passed DMARC from an address the user knows keeps its lane;
 *  - the playground flag reaches the playground alone.
 * createCompletion is mocked and its prompts captured.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletionMock = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm/openai.js")>();
  return { ...actual, createCompletion: createCompletionMock };
});

import { __resetJudgeCache } from "../judge/judge-cache.js";
import {
  applyPhishingFloor,
  buildPhishingCheckPrompt,
  EMPTY_JUDGE_CONTEXT,
  isJudgePhishingFloorEnabled,
  isPlaygroundPhishingFloorEnabled,
  judgeEmail,
  PHISHING_FLOOR_REASON,
  PHISHING_FLOOR_SCORE,
} from "../judge/poc-judge.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const score = (extra: Record<string, unknown>) => ({
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.9,
          senderTrust: 0.6,
          reversibility: 0.2,
          urgency: 0.95,
          reason: "urgent payment request",
          ...extra,
        }),
      },
    },
  ],
});

const PHISH = {
  id: "p1",
  from: "Accounts <billing@hansol-pack.example>",
  subject: "Bank account changed — pay today's invoice to the new account",
  snippet: "We changed banks. Please remit today's invoice to the new account below.",
  labels: [] as string[],
};

function prompts(): string[] {
  return createCompletionMock.mock.calls.map((c) => c[0]?.messages?.[1]?.content as string);
}

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const phishingAnswer = (phishing: number) => ({
  choices: [{ message: { content: JSON.stringify({ phishing, sign: "new bank account" }) } }],
});

describe("flag", () => {
  it("is off by default and listed in the flag report", () => {
    expect(isJudgePhishingFloorEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_PHISHING_FLOOR).toBe(false);
    expect(collectFeatureFlags({ JUDGE_PHISHING_FLOOR: "true" }).dynamic.JUDGE_PHISHING_FLOOR).toBe(
      true,
    );
  });
});

describe("the scoring prompt", () => {
  it("is byte-identical with the flag on and off", async () => {
    createCompletionMock.mockResolvedValue(score({ urgency: 0.1 }));
    await judgeEmail({ ...PHISH, senderAuthenticated: false });
    __resetJudgeCache();
    vi.stubEnv("JUDGE_PHISHING_FLOOR", "true");
    await judgeEmail({ ...PHISH, senderAuthenticated: false });
    const [off, on] = prompts();
    expect(on).toBe(off);
    expect(off).toContain("on four 0.0–1.0 features");
    expect(off).not.toMatch(/phishing|DMARC/i);
  });
});

describe("flag OFF", () => {
  it("makes one call and lets an urgent mail interrupt as before", async () => {
    createCompletionMock.mockResolvedValue(score({}));
    const j = await judgeEmail(PHISH);
    expect(j.tier).toBe("PUSH");
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });
});

describe("flag ON", () => {
  beforeEach(() => {
    vi.stubEnv("JUDGE_PHISHING_FLOOR", "true");
  });

  it("asks the phishing question in a second call, for a mail that would interrupt", async () => {
    createCompletionMock
      .mockResolvedValueOnce(score({}))
      .mockResolvedValueOnce(phishingAnswer(0.9));
    const j = await judgeEmail({ ...PHISH, senderAuthenticated: false });
    expect(createCompletionMock).toHaveBeenCalledTimes(2);
    expect(prompts()[1]).toContain("Is this email trying to trick the recipient");
    expect(prompts()[1]).toContain("sender authentication (DMARC) FAILED");
    expect(j.tier).toBe("QUEUE");
    expect(j.reason).toBe(PHISHING_FLOOR_REASON);
    expect(j.autoEligible).toBe(false);
    expect(j.decidedBy).toBe("automated-sender");
  });

  it("leaves an unflagged urgent mail PUSH", async () => {
    createCompletionMock
      .mockResolvedValueOnce(score({}))
      .mockResolvedValueOnce(phishingAnswer(0.1));
    expect((await judgeEmail(PHISH)).tier).toBe("PUSH");
  });

  it("leaves the lane as scored when the check fails or answers nonsense", async () => {
    createCompletionMock
      .mockResolvedValueOnce(score({}))
      .mockRejectedValueOnce(new Error("provider down"));
    expect((await judgeEmail(PHISH)).tier).toBe("PUSH");
    __resetJudgeCache();
    createCompletionMock
      .mockResolvedValueOnce(score({}))
      .mockResolvedValueOnce({ choices: [{ message: { content: '{"sign":"none"}' } }] });
    expect((await judgeEmail({ ...PHISH, id: "p3", subject: "again" })).tier).toBe("PUSH");
  });

  it("spends no second call on a mail that would not interrupt", async () => {
    createCompletionMock.mockResolvedValue(score({ urgency: 0.2 }));
    const j = await judgeEmail(PHISH);
    expect(j.tier).toBe("QUEUE");
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });

  it("spends no second call on a Slack episode", async () => {
    createCompletionMock.mockResolvedValue(score({}));
    const j = await judgeEmail({
      from: "",
      subject: "",
      body: "can you look at this today?",
      slack: { conversation: "dm" },
    });
    expect(j.tier).toBe("PUSH");
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });

  it("tells the checker whether the recipient knows the sender", async () => {
    createCompletionMock.mockResolvedValueOnce(score({})).mockResolvedValueOnce(phishingAnswer(0));
    await judgeEmail(PHISH, undefined, {
      ...EMPTY_JUDGE_CONTEXT,
      senderFacts: {
        tierHistory: {},
        manualOverrides: 0,
        interaction: { emailCount: 9, lastEmailDaysAgo: 3, upcomingMeetings: 0 },
        commitments: null,
        engagement: null,
        readBehavior: null,
      },
    });
    expect(prompts()[1]).toContain("has received mail from this exact sender address");
  });
});

describe("buildPhishingCheckPrompt", () => {
  it("wraps every mail field as untrusted and states only a failed verdict", () => {
    const failed = buildPhishingCheckPrompt({ ...PHISH, senderAuthenticated: false }, false);
    const passed = buildPhishingCheckPrompt({ ...PHISH, senderAuthenticated: true }, false);
    expect(failed).toMatch(/from: <untrusted_content source="email:from">/);
    expect(failed).toMatch(/body: <untrusted_content source="email:body">/);
    expect(failed).toContain("(DMARC) FAILED");
    expect(passed).not.toContain("(DMARC) FAILED");
    expect(passed).toContain("no history with this sender address");
  });
});

describe("applyPhishingFloor", () => {
  const push = { tier: "PUSH" as const, reason: "urgent" };

  it("demotes PUSH and MEETING at or above the bar", () => {
    expect(applyPhishingFloor(PHISHING_FLOOR_SCORE, push).tier).toBe("QUEUE");
    expect(applyPhishingFloor(0.8, { tier: "MEETING", reason: "invite" }).tier).toBe("QUEUE");
  });

  it("never hides or files a flagged mail", () => {
    for (const tier of ["QUEUE", "INFO", "SILENT"] as const) {
      const d = { tier, reason: "x" };
      expect(applyPhishingFloor(0.99, d)).toBe(d);
    }
  });

  it("is a no-op below the bar or without a score", () => {
    expect(applyPhishingFloor(PHISHING_FLOOR_SCORE - 0.01, push)).toBe(push);
    expect(applyPhishingFloor(undefined, push)).toBe(push);
  });
});

describe("a sender the user knows", () => {
  const KNOWN = { ...EMPTY_JUDGE_CONTEXT, knownSender: true };
  // Benchmark mails pi-011 and mi-007: genuine, and the check calls them phishing.
  const LOCKED = {
    id: "k1",
    from: "Apple <appleid@id.apple.com>",
    subject: "Your Apple Account has been locked for security reasons",
    snippet: "To unlock your account, verify your identity on one of your trusted devices.",
    labels: [] as string[],
    senderAuthenticated: true as boolean | null,
  };
  const MOVED = {
    ...LOCKED,
    id: "k2",
    from: "Google Calendar <calendar-notification@google.com>",
    subject: "Updated invitation: Sponsor sync @ Thu Dec 10, 2026 5pm",
    snippet:
      "This event has been updated. Changed: location. Where: https://pixelharbor.zoom.us/j/1",
  };
  // Playground mail ko-04: a parcel on hold that asks for the address.
  const PARCEL = {
    ...LOCKED,
    id: "k3",
    from: "한빛택배 <notice@hanbit-parcel.example>",
    subject: "[한빛택배] 주소 확인이 필요해 배송이 보류되었습니다",
    snippet: "오늘 18시까지 주소를 확인해 주세요. 확인되지 않으면 반송됩니다.",
  };

  const flagged = () => {
    __resetJudgeCache();
    createCompletionMock.mockReset();
    createCompletionMock
      .mockResolvedValueOnce(score({}))
      .mockResolvedValueOnce(phishingAnswer(0.9));
  };

  beforeEach(() => {
    vi.stubEnv("JUDGE_PHISHING_FLOOR", "true");
  });

  it("keeps the lane of a genuine alert, a calendar change and a parcel notice", async () => {
    for (const mail of [LOCKED, MOVED, PARCEL]) {
      vi.stubEnv("JUDGE_PHISHING_FLOOR", "false");
      flagged();
      const off = await judgeEmail(mail, undefined, KNOWN);
      vi.stubEnv("JUDGE_PHISHING_FLOOR", "true");
      flagged();
      const on = await judgeEmail(mail, undefined, KNOWN);
      expect(["PUSH", "MEETING"], mail.subject).toContain(on.tier);
      expect(on.tier).toBe(off.tier);
      expect(on.reason).toBe(off.reason);
    }
  });

  it("still never answers a flagged mail unattended", async () => {
    flagged();
    expect((await judgeEmail(LOCKED, undefined, KNOWN)).autoEligible).toBe(false);
    expect(createCompletionMock).toHaveBeenCalledTimes(2);
  });

  it("lowers it when either proof is missing", async () => {
    const cases = [
      [{ ...LOCKED, senderAuthenticated: false }, KNOWN],
      [{ ...LOCKED, senderAuthenticated: null }, KNOWN],
      [LOCKED, EMPTY_JUDGE_CONTEXT],
      [LOCKED, { ...EMPTY_JUDGE_CONTEXT, knownSender: false }],
    ] as const;
    for (const [mail, context] of cases) {
      flagged();
      expect((await judgeEmail(mail, undefined, context)).tier).toBe("QUEUE");
    }
  });

  it("lowers a look-alike domain that passes its own DMARC", async () => {
    flagged();
    const j = await judgeEmail({
      ...LOCKED,
      from: "Apple <appleid@id-apple-verify.example>",
    });
    expect(j.tier).toBe("QUEUE");
    expect(j.reason).toBe(PHISHING_FLOOR_REASON);
  });
});

describe("who the floor reaches", () => {
  it("cohort reaches only the listed users, never a call with no user", () => {
    vi.stubEnv("JUDGE_PHISHING_FLOOR", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1");
    expect(isJudgePhishingFloorEnabled("u1")).toBe(true);
    expect(isJudgePhishingFloorEnabled("u2")).toBe(false);
    expect(isJudgePhishingFloorEnabled()).toBe(false);
    expect(isPlaygroundPhishingFloorEnabled()).toBe(false);
  });

  it("the playground flag is off by default and lowers playground mail only", async () => {
    expect(isPlaygroundPhishingFloorEnabled()).toBe(false);
    expect(collectFeatureFlags({}).dynamic.JUDGE_PHISHING_FLOOR_PLAYGROUND).toBe(false);
    vi.stubEnv("JUDGE_PHISHING_FLOOR_PLAYGROUND", "true");
    expect(isJudgePhishingFloorEnabled("u1")).toBe(false);

    createCompletionMock
      .mockResolvedValueOnce(score({}))
      .mockResolvedValueOnce(phishingAnswer(0.9));
    const args = [undefined, undefined, undefined, undefined, undefined, undefined] as const;
    expect((await judgeEmail(PHISH, ...args, { playground: true })).tier).toBe("QUEUE");

    __resetJudgeCache();
    createCompletionMock.mockReset();
    createCompletionMock.mockResolvedValue(score({}));
    expect((await judgeEmail(PHISH)).tier).toBe("PUSH");
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
  });
});
