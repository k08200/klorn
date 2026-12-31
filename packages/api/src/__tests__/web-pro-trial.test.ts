/** The trial without a card on the web (packages/web/src/lib/trial-ending.ts). */

import { describe, expect, it } from "vitest";
import {
  freeTrialBegun,
  freeTrialEndingSoon,
  trialDaysLeft,
  trialEndingBodyKey,
  trialNoticeId,
} from "../../../web/src/lib/trial-ending.js";

const NOW = new Date("2027-01-10T12:00:00Z");
const inHours = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString();

describe("the end of the trial without a card", () => {
  it("is told in the last two days, with nothing to pay", () => {
    expect(freeTrialEndingSoon(inHours(49), NOW)).toBeNull();
    const soon = freeTrialEndingSoon(inHours(47), NOW);
    expect(soon).toMatchObject({ endsAt: inHours(47), free: true });
    for (const native of [true, false]) {
      expect(soon && trialEndingBodyKey(soon, native)).toBe("proMoment.trialEnding.free");
    }
    expect(freeTrialEndingSoon(inHours(-1), NOW)).toBeNull();
    expect(freeTrialEndingSoon(null, NOW)).toBeNull();
    expect(freeTrialEndingSoon("nonsense", NOW)).toBeNull();
  });

  it("is announced once when it begins, and the end is a notice of its own", () => {
    const begun = freeTrialBegun(inHours(14 * 24), NOW);
    expect(begun && trialEndingBodyKey(begun, false)).toBe("proMoment.trialBegun.body");
    expect(freeTrialBegun(inHours(48), NOW)).toBeNull();
    for (const none of [null, undefined, "nonsense", inHours(-1)]) {
      expect(freeTrialBegun(none, NOW)).toBeNull();
    }
    const ending = begun && { ...begun, begun: false };
    expect(begun && trialNoticeId(begun)).not.toBe(ending && trialNoticeId(ending));
  });

  it("counts the last day as one", () => {
    expect(trialDaysLeft(inHours(14 * 24), NOW)).toBe(14);
    expect(trialDaysLeft(inHours(1), NOW)).toBe(1);
    expect(trialDaysLeft(inHours(-1), NOW)).toBe(0);
    expect(trialDaysLeft("nonsense", NOW)).toBe(0);
  });
});
