/**
 * JUDGE_TIME_ANCHOR (default OFF; S0 §16-4 A-1). Locks:
 *  - flag OFF: the prompt carries no time lines and the date-blind rubric, so
 *    production and the flag-off eval gate are unchanged;
 *  - flag ON: "received" and "now" in the user's zone with the weekday, and the
 *    absolute-hours urgency rubric (24h–7d capped at 0.6, never PUSH);
 *  - the prompt cache keys on the day of "now", not its minute;
 *  - a Slack episode keeps its prompt;
 *  - "cohort" anchors only ROLLOUT_COHORT_USER_IDS: anyone else, and a call
 *    with no user, gets the flag-off prompt and its own cache entry.
 * createCompletion is mocked and its prompt captured.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createCompletionMock = vi.hoisted(() => vi.fn());
vi.mock("../llm/openai.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../llm/openai.js")>();
  return { ...actual, createCompletion: createCompletionMock };
});

import { __resetJudgeCache } from "../judge/judge-cache.js";
import {
  EMPTY_JUDGE_CONTEXT,
  isJudgeTimeAnchorEnabled,
  judgeEmail,
  judgeTimeAnchor,
  localStamp,
} from "../judge/poc-judge.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

const SCORE = {
  choices: [
    {
      message: {
        content: JSON.stringify({
          confidence: 0.9,
          senderTrust: 0.8,
          reversibility: 0.5,
          urgency: 0.5,
          reason: "board consent",
        }),
      },
    },
  ],
};

const EMAIL = {
  id: "e1",
  from: "Harbor Ventures <ir@harborventures.kr>",
  subject: "Board consent due Thursday",
  snippet: "Reminder: the signed board consent is due this Thursday.",
  labels: [] as string[],
  // Monday 2026-06-01 22:07 in Seoul.
  receivedAt: "2026-06-01T13:07:00.000Z",
};

// Monday 2026-06-01 23:00 in Seoul.
const NOW = new Date("2026-06-01T14:00:00.000Z");
const CONTEXT = { ...EMPTY_JUDGE_CONTEXT, now: NOW, timeZone: "Asia/Seoul" };

const DATE_BLIND_RUBRIC =
  "- urgency: does this need attention within hours? (1.0 = today / time-bound; 0.5 = this week; 0.0 = informational, no clock).";

function prompts(): string[] {
  return createCompletionMock.mock.calls.map((c) => c[0]?.messages?.[1]?.content as string);
}

beforeEach(() => {
  __resetJudgeCache();
  createCompletionMock.mockReset();
  createCompletionMock.mockResolvedValue(SCORE);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("JUDGE_TIME_ANCHOR flag", () => {
  it("is off unless set, and reported by the flags endpoint", () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "");
    expect(isJudgeTimeAnchorEnabled()).toBe(false);
    expect(collectFeatureFlags({} as NodeJS.ProcessEnv).dynamic.JUDGE_TIME_ANCHOR).toBe(false);
    for (const on of ["true", "1", "yes", "on", "TRUE"]) {
      vi.stubEnv("JUDGE_TIME_ANCHOR", on);
      expect(isJudgeTimeAnchorEnabled(), on).toBe(true);
    }
    expect(
      collectFeatureFlags({ JUDGE_TIME_ANCHOR: "true" } as NodeJS.ProcessEnv).dynamic
        .JUDGE_TIME_ANCHOR,
    ).toBe(true);
  });
});

describe("localStamp", () => {
  it("renders the local time, offset and weekday in the zone", () => {
    expect(localStamp(NOW, "Asia/Seoul")).toBe("2026-06-01T23:00+09:00 (Monday)");
    expect(localStamp(NOW, "UTC")).toBe("2026-06-01T14:00+00:00 (Monday)");
    expect(localStamp(NOW, "America/Los_Angeles")).toBe("2026-06-01T07:00-07:00 (Monday)");
    // 15:30Z is past midnight in Seoul: the weekday follows the zone.
    expect(localStamp(new Date("2026-06-01T15:30:00Z"), "Asia/Seoul")).toBe(
      "2026-06-02T00:30+09:00 (Tuesday)",
    );
    expect(localStamp(NOW, "Asia/Seoul", true)).toBe("2026-06-01 (Monday)");
  });
});

describe("judgeEmail — time anchor", () => {
  it("flag off: no time lines and the date-blind rubric (unchanged prompt)", async () => {
    await judgeEmail(EMAIL, undefined, CONTEXT);
    const [prompt] = prompts();
    expect(prompt).toContain(DATE_BLIND_RUBRIC);
    expect(prompt).not.toMatch(/^now: /m);
    expect(prompt).not.toMatch(/^received: /m);
    expect(judgeTimeAnchor(EMAIL, CONTEXT)).toBeNull();
  });

  it("flag on: received and now in the user's zone with the weekday, absolute-hours rubric", async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "true");
    await judgeEmail(EMAIL, undefined, CONTEXT);
    const [prompt] = prompts();
    expect(prompt).toContain("received: 2026-06-01T22:07+09:00 (Monday)\n");
    expect(prompt).toContain(
      "now: 2026-06-01T23:00+09:00 (Monday) — the recipient's time zone is Asia/Seoul\n",
    );
    expect(prompt).not.toContain(DATE_BLIND_RUBRIC);
    expect(prompt).toContain("due within 24 hours of now");
    expect(prompt).toContain("→ 0.8–1.0");
    expect(prompt).toContain("within 7 days → 0.4–0.6, never 0.7 or more");
    expect(prompt).toContain("no deadline, informational → ≤0.2");
    // The anchor is Klorn's own text: it sits before the untrusted email.
    expect(prompt.indexOf("now: ")).toBeLessThan(prompt.indexOf("<untrusted_content"));
  });

  it("flag on: the off prompt is the on prompt minus the anchor (nothing else moves)", async () => {
    await judgeEmail(EMAIL, undefined, CONTEXT);
    vi.stubEnv("JUDGE_TIME_ANCHOR", "true");
    __resetJudgeCache();
    await judgeEmail(EMAIL, undefined, CONTEXT);
    const [off, on] = prompts();
    const anchor = judgeTimeAnchor(EMAIL, CONTEXT);
    if (!anchor) throw new Error("anchor expected with the flag on");
    const onRubric = on.slice(on.indexOf("- urgency:"), on.indexOf("\n\nAlso give"));
    const offRubric = off.slice(off.indexOf("- urgency:"), off.indexOf("\n\nAlso give"));
    expect(on.replace(`${anchor.lines}\n`, "").replace(onRubric, offRubric)).toBe(off);
  });

  it("uses the default zone (Asia/Seoul) when the context has none, and omits an unknown receipt", () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "true");
    const anchor = judgeTimeAnchor({ ...EMAIL, receivedAt: "not a date" }, { now: NOW });
    expect(anchor?.lines).toBe(
      "now: 2026-06-01T23:00+09:00 (Monday) — the recipient's time zone is Asia/Seoul",
    );
    const bogusZone = judgeTimeAnchor(EMAIL, { now: NOW, timeZone: "Not/AZone" });
    expect(bogusZone?.lines).toContain("Asia/Seoul");
  });

  it("caches on the day of now: a later minute the same day hits, the next day misses", async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "true");
    const utc = { ...EMPTY_JUDGE_CONTEXT, timeZone: "UTC" };
    await judgeEmail(EMAIL, undefined, { ...utc, now: new Date("2026-06-01T14:00:00Z") });
    await judgeEmail(EMAIL, undefined, { ...utc, now: new Date("2026-06-01T14:37:00Z") });
    expect(createCompletionMock).toHaveBeenCalledTimes(1);
    await judgeEmail(EMAIL, undefined, { ...utc, now: new Date("2026-06-02T09:00:00Z") });
    expect(createCompletionMock).toHaveBeenCalledTimes(2);
  });

  it("leaves a Slack episode's prompt alone", async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "true");
    const slack = {
      from: "",
      subject: "",
      snippet: "can you look at this today?",
      body: "can you look at this today?",
      slack: { conversation: "dm" as const },
    };
    expect(judgeTimeAnchor(slack, CONTEXT)).toBeNull();
    await judgeEmail(slack, undefined, CONTEXT);
    const [prompt] = prompts();
    expect(prompt).not.toMatch(/^now: /m);
    expect(prompt).toContain(DATE_BLIND_RUBRIC);
  });
});

describe("JUDGE_TIME_ANCHOR — rollout cohort", () => {
  const FOUNDER = "user-founder";
  const OTHER = "user-other";

  function score(urgency: number) {
    return {
      choices: [
        {
          message: {
            content: JSON.stringify({
              confidence: 0.9,
              senderTrust: 0.8,
              reversibility: 0.5,
              urgency,
              reason: "board consent",
            }),
          },
        },
      ],
    };
  }

  beforeEach(() => {
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", `${FOUNDER}, someone-else`);
  });

  it("unset: off for every user and for a call with no user", async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "");
    expect(isJudgeTimeAnchorEnabled(FOUNDER)).toBe(false);
    expect(isJudgeTimeAnchorEnabled(OTHER)).toBe(false);
    expect(isJudgeTimeAnchorEnabled()).toBe(false);
    expect(judgeTimeAnchor(EMAIL, CONTEXT, FOUNDER)).toBeNull();
    await judgeEmail(EMAIL, FOUNDER, CONTEXT);
    const [prompt] = prompts();
    expect(prompt).toContain(DATE_BLIND_RUBRIC);
    expect(prompt).not.toMatch(/^now: /m);
  });

  it('"true": anchored for everyone, in the cohort or not, and with no user', async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "true");
    for (const userId of [FOUNDER, OTHER, undefined]) {
      expect(isJudgeTimeAnchorEnabled(userId), String(userId)).toBe(true);
    }
    await judgeEmail(EMAIL, OTHER, CONTEXT);
    await judgeEmail(EMAIL, undefined, CONTEXT);
    for (const prompt of prompts()) {
      expect(prompt).toContain("now: 2026-06-01T23:00+09:00 (Monday)");
      expect(prompt).not.toContain(DATE_BLIND_RUBRIC);
    }
  });

  it('"cohort" with the user in ROLLOUT_COHORT_USER_IDS: the anchored prompt', async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "cohort");
    expect(isJudgeTimeAnchorEnabled(FOUNDER)).toBe(true);
    await judgeEmail(EMAIL, FOUNDER, CONTEXT);
    const [prompt] = prompts();
    expect(prompt).toContain("received: 2026-06-01T22:07+09:00 (Monday)\n");
    expect(prompt).toContain(
      "now: 2026-06-01T23:00+09:00 (Monday) — the recipient's time zone is Asia/Seoul\n",
    );
    expect(prompt).toContain("within 7 days → 0.4–0.6, never 0.7 or more");
    expect(prompt).not.toContain(DATE_BLIND_RUBRIC);
  });

  it('"cohort" with a user outside the cohort: byte-identical to the flag-off prompt', async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "");
    await judgeEmail(EMAIL, OTHER, CONTEXT);
    vi.stubEnv("JUDGE_TIME_ANCHOR", "cohort");
    __resetJudgeCache();
    expect(isJudgeTimeAnchorEnabled(OTHER)).toBe(false);
    expect(judgeTimeAnchor(EMAIL, CONTEXT, OTHER)).toBeNull();
    await judgeEmail(EMAIL, OTHER, CONTEXT);
    const [off, cohortOther] = prompts();
    expect(cohortOther).toBe(off);
  });

  it('"cohort" with no user (Judge Eval, scripts): off — only "true" anchors them', async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "cohort");
    expect(isJudgeTimeAnchorEnabled()).toBe(false);
    expect(isJudgeTimeAnchorEnabled(null)).toBe(false);
    expect(judgeTimeAnchor(EMAIL, CONTEXT)).toBeNull();
    await judgeEmail(EMAIL, undefined, CONTEXT);
    expect(prompts()[0]).toContain(DATE_BLIND_RUBRIC);
  });

  it('"cohort" with an empty cohort anchors no one', () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "");
    expect(isJudgeTimeAnchorEnabled(FOUNDER)).toBe(false);
  });

  it('the flags endpoint reports "cohort" as on', () => {
    expect(
      collectFeatureFlags({ JUDGE_TIME_ANCHOR: "cohort" } as NodeJS.ProcessEnv).dynamic
        .JUDGE_TIME_ANCHOR,
    ).toBe(true);
    expect(
      collectFeatureFlags({ JUDGE_TIME_ANCHOR: "off" } as NodeJS.ProcessEnv).dynamic
        .JUDGE_TIME_ANCHOR,
    ).toBe(false);
  });

  it("cache: a cohort user and a non-cohort user never share a verdict for the same mail", async () => {
    vi.stubEnv("JUDGE_TIME_ANCHOR", "cohort");
    createCompletionMock.mockReset();
    createCompletionMock
      .mockResolvedValueOnce(score(0.5)) // FOUNDER, anchored: "due Thursday" is D-3
      .mockResolvedValueOnce(score(0.9)); // OTHER, date-blind
    const founder1 = await judgeEmail(EMAIL, FOUNDER, CONTEXT);
    const other1 = await judgeEmail(EMAIL, OTHER, CONTEXT);
    // Two prompts, two keys: the second call was not served the first verdict.
    expect(createCompletionMock).toHaveBeenCalledTimes(2);
    const [anchored, dateBlind] = prompts();
    expect(anchored).not.toBe(dateBlind);
    expect(founder1.features.urgency).toBe(0.5);
    expect(other1.features.urgency).toBe(0.9);
    // Each prompt keeps its own cached verdict.
    const founder2 = await judgeEmail(EMAIL, FOUNDER, CONTEXT);
    const other2 = await judgeEmail(EMAIL, OTHER, CONTEXT);
    expect(createCompletionMock).toHaveBeenCalledTimes(2);
    expect(founder2.features.urgency).toBe(0.5);
    expect(other2.features.urgency).toBe(0.9);
  });
});
