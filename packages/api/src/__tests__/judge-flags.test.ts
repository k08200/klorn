/** Judge behaviour flags: off, on for everyone, or the rollout cohort only. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { judgeFlagOpenTo } from "../judge/judge-flags.js";
import { isJudgePhishingFloorEnabled } from "../judge/poc-judge.js";
import { collectFeatureFlags } from "../ops/feature-flags.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("judgeFlagOpenTo", () => {
  it("is closed when unset, false or unknown", () => {
    expect(judgeFlagOpenTo("JUDGE_X", "u1")).toBe(false);
    for (const value of ["false", "0", "", "maybe"]) {
      vi.stubEnv("JUDGE_X", value);
      expect(judgeFlagOpenTo("JUDGE_X", "u1")).toBe(false);
    }
  });

  it("is open to everyone when on, with or without a user", () => {
    vi.stubEnv("JUDGE_X", "true");
    expect(judgeFlagOpenTo("JUDGE_X", "u1")).toBe(true);
    expect(judgeFlagOpenTo("JUDGE_X")).toBe(true);
  });

  it("is open to the cohort only under 'cohort'; an empty cohort lets no one in", () => {
    vi.stubEnv("JUDGE_X", "cohort");
    expect(judgeFlagOpenTo("JUDGE_X", "u1")).toBe(false);
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1,u2");
    expect(judgeFlagOpenTo("JUDGE_X", "u1")).toBe(true);
    expect(judgeFlagOpenTo("JUDGE_X", "u9")).toBe(false);
    expect(judgeFlagOpenTo("JUDGE_X", null)).toBe(false);
    expect(judgeFlagOpenTo("JUDGE_X")).toBe(false);
  });
});

describe("JUDGE_PHISHING_FLOOR", () => {
  it("is cohort-capable", () => {
    expect(isJudgePhishingFloorEnabled("u1")).toBe(false);
    vi.stubEnv("JUDGE_PHISHING_FLOOR", "cohort");
    vi.stubEnv("ROLLOUT_COHORT_USER_IDS", "u1");
    expect(isJudgePhishingFloorEnabled("u1")).toBe(true);
    expect(isJudgePhishingFloorEnabled("u2")).toBe(false);
    expect(isJudgePhishingFloorEnabled()).toBe(false);
    expect(
      collectFeatureFlags({ JUDGE_PHISHING_FLOOR: "cohort" }).dynamic.JUDGE_PHISHING_FLOOR,
    ).toBe(true);
  });
});
