// In-app Pro moments (paid-launch plan B1, B3, B4): the once-a-day banner when
// a Free user's daily AI allowance is used up, the "Draft reply · Pro" entry in
// the reader, and the second-mailbox gate's direct trial offer. One offer line
// (price from lib/pricing.ts, trial length from the API's TRIAL_DAYS) serves all
// three. Run from the api suite because the web package has no unit-test runner.
import { afterEach, describe, expect, it } from "vitest";
import en from "../../../web/src/lib/locales/en";
import ko from "../../../web/src/lib/locales/ko";
import zh from "../../../web/src/lib/locales/zh";
import { PRO_PRICE_NATIVE, PRO_PRICE_WEB } from "../../../web/src/lib/pricing";
import {
  allowanceBannerNeedsRead,
  allowanceResetTime,
  canStartWebTrial,
  isFreeUser,
  markAllowanceBannerSeen,
  nextAllowanceReset,
  parseAiAllowance,
  parseTrialDays,
  readAllowanceBannerSeen,
  shouldShowAllowanceBanner,
  startTrialLabel,
  trialOfferLine,
} from "../../../web/src/lib/pro-moments";

const RESETS = "2026-12-09T00:00:00.000Z";
const USED_UP = { usedCents: 10, limitCents: 10, exhausted: true, resetsAt: RESETS };

describe("isFreeUser", () => {
  it("is true only when the API said entitled: false", () => {
    expect(isFreeUser({ entitled: false })).toBe(true);
  });

  it("is false for an entitled user, the paywall off (entitled true) and an older API", () => {
    expect(isFreeUser({ entitled: true })).toBe(false);
    expect(isFreeUser({})).toBe(false);
    expect(isFreeUser(null)).toBe(false);
    expect(isFreeUser(undefined)).toBe(false);
  });
});

describe("parseAiAllowance", () => {
  it("keeps a well-formed allowance", () => {
    expect(parseAiAllowance(USED_UP)).toEqual(USED_UP);
  });

  it("is null for null, an older API (absent) or a malformed value", () => {
    expect(parseAiAllowance(null)).toBeNull();
    expect(parseAiAllowance(undefined)).toBeNull();
    expect(parseAiAllowance({ ...USED_UP, exhausted: "yes" })).toBeNull();
    expect(parseAiAllowance({ ...USED_UP, resetsAt: "not a date" })).toBeNull();
    expect(parseAiAllowance({ ...USED_UP, usedCents: Number.NaN })).toBeNull();
    expect(parseAiAllowance("used")).toBeNull();
  });
});

describe("shouldShowAllowanceBanner — once a day", () => {
  it("shows when today's allowance is used up and the banner has not been shown for it", () => {
    expect(shouldShowAllowanceBanner(USED_UP, null)).toBe(true);
  });

  it("does not come back the same day once shown or dismissed", () => {
    expect(shouldShowAllowanceBanner(USED_UP, RESETS)).toBe(false);
  });

  it("shows again on a later day, when the allowance runs out again", () => {
    expect(shouldShowAllowanceBanner(USED_UP, "2026-12-08T00:00:00.000Z")).toBe(true);
  });

  it("never shows while allowance is left, or with no allowance at all (Pro, paywall off)", () => {
    expect(shouldShowAllowanceBanner({ ...USED_UP, usedCents: 3, exhausted: false }, null)).toBe(
      false,
    );
    expect(shouldShowAllowanceBanner(null, null)).toBe(false);
  });
});

describe("allowanceBannerNeedsRead — no request once shown today", () => {
  const evening = new Date("2026-12-08T23:10:00.000Z");

  it("needs the status until the banner has been shown for today's allowance", () => {
    expect(allowanceBannerNeedsRead(null, evening)).toBe(true);
    expect(allowanceBannerNeedsRead("2026-12-08T00:00:00.000Z", evening)).toBe(true);
  });

  it("skips the read for the rest of the UTC day once shown", () => {
    expect(nextAllowanceReset(evening)).toBe(RESETS);
    expect(allowanceBannerNeedsRead(RESETS, evening)).toBe(false);
  });

  it("reads again after 00:00 UTC, when a new allowance starts", () => {
    expect(allowanceBannerNeedsRead(RESETS, new Date("2026-12-09T00:00:01.000Z"))).toBe(true);
  });
});

describe("allowance banner memory (localStorage, per user)", () => {
  const store = new Map<string, string>();
  const fakeStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };

  afterEach(() => {
    store.clear();
    delete (globalThis as { localStorage?: unknown }).localStorage;
  });

  it("remembers the allowance day it was shown for, per user", () => {
    (globalThis as { localStorage?: unknown }).localStorage = fakeStorage;
    expect(readAllowanceBannerSeen("u1")).toBeNull();
    markAllowanceBannerSeen("u1", RESETS);
    expect(readAllowanceBannerSeen("u1")).toBe(RESETS);
    // Another account on the same browser is not silenced by the first one.
    expect(readAllowanceBannerSeen("u2")).toBeNull();
  });

  it("reads as never shown and does not throw when storage is unavailable", () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readAllowanceBannerSeen("u1")).toBeNull();
    expect(() => markAllowanceBannerSeen("u1", RESETS)).not.toThrow();
  });
});

describe("allowanceResetTime", () => {
  it("states the reset in the reader's time zone", () => {
    expect(allowanceResetTime(RESETS, "en", "Asia/Seoul")).toMatch(/9:00/);
    expect(allowanceResetTime(RESETS, "en", "UTC")).toMatch(/12:00|0:00/);
  });

  it("is null for an unparseable value", () => {
    expect(allowanceResetTime("nope", "en", "UTC")).toBeNull();
  });
});

describe("the offer line: price from lib/pricing.ts, trial length from the API", () => {
  it("quotes the web price and the API's trial length", () => {
    expect(trialOfferLine(7, false)).toEqual({
      key: "proOffer.trialLine",
      vars: { price: PRO_PRICE_WEB, days: "7" },
    });
  });

  it("quotes the store price inside the native app", () => {
    expect(trialOfferLine(7, true).vars.price).toBe(PRO_PRICE_NATIVE);
  });

  it("promises no trial when the API says there is none or did not say", () => {
    expect(trialOfferLine(0, false)).toEqual({
      key: "proOffer.priceLine",
      vars: { price: PRO_PRICE_WEB },
    });
    expect(trialOfferLine(null, false).key).toBe("proOffer.priceLine");
  });

  it("labels the button with the trial only when there is one", () => {
    expect(startTrialLabel(14)).toEqual({ key: "proOffer.startTrial", vars: { days: "14" } });
    expect(startTrialLabel(null)).toEqual({ key: "proFeature.upgrade", vars: {} });
  });

  it("reads trialDays from the status payload, refusing anything that is not a whole day count", () => {
    expect(parseTrialDays(7)).toBe(7);
    expect(parseTrialDays(0)).toBe(0);
    expect(parseTrialDays(-1)).toBeNull();
    expect(parseTrialDays(2.5)).toBeNull();
    expect(parseTrialDays("7")).toBeNull();
    expect(parseTrialDays(undefined)).toBeNull();
  });
});

describe("canStartWebTrial", () => {
  it("is the web with checkout configured (or an older API that did not say)", () => {
    expect(canStartWebTrial({ native: false, webCheckoutAvailable: true })).toBe(true);
    expect(canStartWebTrial({ native: false, webCheckoutAvailable: undefined })).toBe(true);
  });

  it("is never the native app (App Store 3.1.1) or a server without web checkout", () => {
    expect(canStartWebTrial({ native: true, webCheckoutAvailable: true })).toBe(false);
    expect(canStartWebTrial({ native: false, webCheckoutAvailable: false })).toBe(false);
  });
});

const NEW_KEYS = [
  "proMoment.aiAllowance.title",
  "proMoment.aiAllowance.body",
  "proMoment.aiAllowance.bodyNoTime",
  "proOffer.trialLine",
  "proOffer.priceLine",
  "proOffer.startTrial",
  "proOffer.starting",
  "proOffer.seePro",
  "proOffer.draftReply",
  "proOffer.replyDrafts",
  "mailAccount.proGate.title",
  "mailAccount.proGate.body",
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

  it("quotes no price or trial length of its own: both come in as {price} and {days}", () => {
    for (const table of Object.values(TABLES)) {
      for (const key of NEW_KEYS) {
        expect(table[key], key).not.toMatch(/\$\s?\d|\d+\s?-?\s?(day|일|天)/);
      }
    }
  });

  it("makes no unmeasured or retired-lane claims", () => {
    for (const key of NEW_KEYS) {
      expect(en[key], key).not.toMatch(/unlimited|\bSLA\b|\bAUTO\b|\bCALL\b|every send|always/i);
    }
  });

  it("Free covers one mailbox from ANY provider (mail-account-entitlement.ts), not a short list", () => {
    expect(en["mailAccount.proGate.body"]).not.toMatch(/Gmail, iCloud Mail or Naver Mail/);
    expect(en["mailAccount.proGate.body"]).toMatch(/any provider/);
  });
});
