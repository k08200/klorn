/**
 * Web trial-ending moment + onboarding plan/alerts copy (paid-launch B5/B6).
 * Pure helpers in web/src/lib/trial-ending.ts; the web package has no test
 * runner, so its unit tests live here (web-*.test.ts).
 */
import { afterEach, describe, expect, it } from "vitest";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import {
  markTrialBannerDismissed,
  readTrialBannerDismissed,
  TRIAL_ENDING_LEAD_MS,
  trialEndingBodyKey,
  trialEndingSoon,
  trialEndMoment,
} from "../../../web/src/lib/trial-ending";

const NOW = new Date("2026-12-13T00:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const at = (msFromNow: number) => new Date(NOW.getTime() + msFromNow).toISOString();
const trialing = (endsAt: string | null, willRenew = true) => ({
  status: "trialing",
  trialEndsAt: endsAt,
  willRenew,
});

describe("trialEndingSoon", () => {
  it("is the trial when it ends within two days", () => {
    expect(TRIAL_ENDING_LEAD_MS).toBe(48 * HOUR);
    expect(trialEndingSoon(trialing(at(47 * HOUR)), NOW)).toEqual({
      endsAt: at(47 * HOUR),
      willRenew: true,
    });
    expect(trialEndingSoon(trialing(at(48 * HOUR)), NOW)).not.toBeNull();
  });

  it("is null before the two days start and once the trial has ended", () => {
    expect(trialEndingSoon(trialing(at(48 * HOUR + 1)), NOW)).toBeNull();
    expect(trialEndingSoon(trialing(at(0)), NOW)).toBeNull();
    expect(trialEndingSoon(trialing(at(-HOUR)), NOW)).toBeNull();
  });

  it("carries whether Paddle will charge (no cancel scheduled)", () => {
    expect(trialEndingSoon(trialing(at(HOUR), false), NOW)?.willRenew).toBe(false);
  });

  it("is null for no subscription, a paid one, or a missing or bad end", () => {
    expect(trialEndingSoon(null, NOW)).toBeNull();
    expect(trialEndingSoon(undefined, NOW)).toBeNull();
    expect(
      trialEndingSoon({ status: "active", trialEndsAt: at(HOUR), willRenew: true }, NOW),
    ).toBeNull();
    expect(trialEndingSoon(trialing(null), NOW)).toBeNull();
    expect(trialEndingSoon(trialing("not a date"), NOW)).toBeNull();
  });
});

describe("trialEndingBodyKey", () => {
  const renewing = { endsAt: at(HOUR), willRenew: true };
  const cancelled = { endsAt: at(HOUR), willRenew: false };

  it("names the price on the web for a renewing trial", () => {
    expect(trialEndingBodyKey(renewing, false)).toBe("proMoment.trialEnding.renews");
  });

  it("names no web price or provider inside the native app (App Store 3.1.1)", () => {
    const key = trialEndingBodyKey(renewing, true);
    expect(key).toBe("proMoment.trialEnding.renewsNative");
    for (const table of [en, ko, zh] as Array<Record<string, string>>) {
      expect(table[key]).not.toMatch(/\{price\}|Paddle|\$/);
    }
  });

  it("says nothing is charged when a cancel is scheduled, on any platform", () => {
    expect(trialEndingBodyKey(cancelled, false)).toBe("proMoment.trialEnding.cancelled");
    expect(trialEndingBodyKey(cancelled, true)).toBe("proMoment.trialEnding.cancelled");
  });
});

describe("trial banner dismissal (localStorage, per user, per trial end)", () => {
  const store = new Map<string, string>();
  afterEach(() => {
    store.clear();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("remembers the trial end it was dismissed for, per user", () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(readTrialBannerDismissed("u1")).toBeNull();
    markTrialBannerDismissed("u1", at(HOUR));
    expect(readTrialBannerDismissed("u1")).toBe(at(HOUR));
    expect(readTrialBannerDismissed("u2")).toBeNull();
  });

  it("reads as not dismissed and does not throw when storage is unavailable", () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readTrialBannerDismissed("u1")).toBeNull();
    expect(() => markTrialBannerDismissed("u1", at(HOUR))).not.toThrow();
  });
});

describe("trialEndMoment", () => {
  it("says the end in the user's zone, to the minute", () => {
    const text = trialEndMoment("2026-12-15T03:00:00.000Z", "en-US", "Asia/Seoul");
    expect(text).toContain("December 15");
    expect(text).toMatch(/12:00\s?PM/);
  });

  it("falls back to UTC, named, for an unknown zone, and null for a bad date", () => {
    expect(trialEndMoment("2026-12-15T03:00:00.000Z", "en-US", "Not/AZone")).toMatch(
      /3:00\s?AM UTC/,
    );
    expect(trialEndMoment("garbage", "en-US", "UTC")).toBeNull();
  });
});

const NEW_KEYS = [
  "proMoment.trialEnding.title",
  "proMoment.trialEnding.titleNoTime",
  "proMoment.trialEnding.renews",
  "proMoment.trialEnding.renewsNative",
  "proMoment.trialEnding.cancelled",
  "proMoment.trialEnding.manage",
  "onboardingV2.finish.planTitle",
  "onboardingV2.finish.planFree",
  "onboardingV2.finish.planTrial",
  "onboardingV2.finish.planPro",
  "onboardingV2.finish.alertsTitle",
  "onboardingV2.finish.alertsBody",
  "onboardingV2.finish.alertsOn",
  "onboardingV2.finish.alertsEnabled",
] as const;

const TABLES = { en, ko, zh } as Record<string, Record<string, string>>;

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
}

describe("copy: en, ko and zh carry every key, with the same placeholders", () => {
  for (const key of NEW_KEYS) {
    it(key, () => {
      for (const table of Object.values(TABLES)) {
        expect(typeof table[key], key).toBe("string");
        expect(table[key].trim().length, key).toBeGreaterThan(0);
      }
      expect(placeholders(ko[key])).toEqual(placeholders(en[key]));
      expect(placeholders(zh[key])).toEqual(placeholders(en[key]));
    });
  }

  it("quotes no price or trial length of its own", () => {
    for (const table of Object.values(TABLES)) {
      for (const key of NEW_KEYS) {
        expect(table[key], key).not.toMatch(/\$\s?\d|\d+\s?-?\s?(day|일|天)/);
      }
    }
  });

  it("makes no unmeasured, timing or retired-lane claims", () => {
    for (const key of NEW_KEYS) {
      expect(en[key], key).not.toMatch(
        /unlimited|\bSLA\b|\bAUTO\b|\bCALL\b|every send|always|instantly|the moment/i,
      );
    }
  });

  it("a renewing trial names the price and the way out; a cancelled one says nothing is charged", () => {
    expect(en["proMoment.trialEnding.renews"]).toContain("{price}");
    expect(en["proMoment.trialEnding.renews"]).toMatch(/cancel/i);
    expect(en["proMoment.trialEnding.cancelled"]).toMatch(/won't be charged/);
  });
});
