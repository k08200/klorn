import { afterEach, describe, expect, it } from "vitest";
import {
  addDismissedZone,
  parseDismissedZones,
  travelPromptDecision,
  zonePlaceName,
} from "../../../web/src/lib/time-zone";
import { TIME_ZONE_TRAVEL_PROMPT_FLAG, timeZoneTravelPromptOpenTo } from "../config.js";

// A winter instant: LA is UTC−8, Seoul UTC+9, Berlin and Paris UTC+1.
const NOW = new Date("2026-12-18T12:00:00Z");
const BASE = {
  enabled: true,
  mode: "MANUAL" as const,
  savedZone: "Asia/Seoul",
  deviceZone: "America/Los_Angeles",
  now: NOW,
};

describe("travelPromptDecision", () => {
  it("offers the device zone to a pinned account whose device moved", () => {
    expect(travelPromptDecision(BASE)).toEqual({
      show: true,
      deviceZone: "America/Los_Angeles",
      savedZone: "Asia/Seoul",
    });
  });

  it("stays hidden while the flag is off", () => {
    expect(travelPromptDecision({ ...BASE, enabled: false })).toEqual({ show: false });
  });

  it("never prompts an Automatic account (it already follows the device)", () => {
    expect(travelPromptDecision({ ...BASE, mode: "AUTO" })).toEqual({ show: false });
    expect(travelPromptDecision({ ...BASE, mode: undefined })).toEqual({ show: false });
  });

  it("stays hidden when the device matches the pinned zone", () => {
    expect(travelPromptDecision({ ...BASE, deviceZone: "Asia/Seoul" })).toEqual({ show: false });
  });

  it("does not prompt for another name of the same clock", () => {
    expect(
      travelPromptDecision({
        ...BASE,
        savedZone: "Europe/Berlin",
        deviceZone: "Europe/Paris",
      }),
    ).toEqual({ show: false });
  });

  it("ignores a headless UTC device and unreadable zones", () => {
    expect(travelPromptDecision({ ...BASE, deviceZone: "Etc/UTC" })).toEqual({ show: false });
    expect(travelPromptDecision({ ...BASE, deviceZone: "UTC" })).toEqual({ show: false });
    expect(travelPromptDecision({ ...BASE, deviceZone: null })).toEqual({ show: false });
    expect(travelPromptDecision({ ...BASE, savedZone: "+09:00" })).toEqual({ show: false });
    expect(travelPromptDecision({ ...BASE, savedZone: null })).toEqual({ show: false });
  });

  it("a Keep for this device zone silences it; another zone prompts again", () => {
    const dismissedZones = ["America/Los_Angeles"];
    expect(travelPromptDecision({ ...BASE, dismissedZones })).toEqual({ show: false });
    expect(
      travelPromptDecision({ ...BASE, dismissedZones, deviceZone: "America/New_York" }),
    ).toEqual({ show: true, deviceZone: "America/New_York", savedZone: "Asia/Seoul" });
  });

  it("a pinned UTC account still gets the prompt from a real device zone", () => {
    expect(travelPromptDecision({ ...BASE, savedZone: "UTC" }).show).toBe(true);
  });
});

describe("dismissed zones storage", () => {
  it("reads junk, blocked or non-zone entries as none", () => {
    expect(parseDismissedZones(null)).toEqual([]);
    expect(parseDismissedZones("not json")).toEqual([]);
    expect(parseDismissedZones('{"a":1}')).toEqual([]);
    expect(parseDismissedZones('["America/Los_Angeles", 3, "+09:00"]')).toEqual([
      "America/Los_Angeles",
    ]);
  });

  it("adds without duplicates, newest last, capped at 20", () => {
    expect(addDismissedZone(["Asia/Tokyo", "Europe/London"], "Asia/Tokyo")).toEqual([
      "Europe/London",
      "Asia/Tokyo",
    ]);
    const many = Array.from({ length: 20 }, (_, i) => `Etc/GMT+${(i % 12) + 1}-${i}`);
    const next = addDismissedZone(many, "America/Denver");
    expect(next).toHaveLength(20);
    expect(next.at(-1)).toBe("America/Denver");
  });
});

describe("zonePlaceName", () => {
  it("takes the city of a translated label, else the zone's last segment", () => {
    expect(zonePlaceName("Asia/Seoul", "Korea — Seoul")).toBe("Seoul");
    expect(zonePlaceName("Asia/Seoul", "한국 — 서울")).toBe("서울");
    expect(zonePlaceName("Asia/Singapore", "Singapore")).toBe("Singapore");
    expect(zonePlaceName("America/Los_Angeles")).toBe("Los Angeles");
    expect(zonePlaceName("America/Argentina/Buenos_Aires", null)).toBe("Buenos Aires");
  });
});

describe("TIME_ZONE_TRAVEL_PROMPT flag", () => {
  const saved = {
    flag: process.env[TIME_ZONE_TRAVEL_PROMPT_FLAG],
    cohort: process.env.ROLLOUT_COHORT_USER_IDS,
  };
  afterEach(() => {
    for (const [name, value] of [
      [TIME_ZONE_TRAVEL_PROMPT_FLAG, saved.flag],
      ["ROLLOUT_COHORT_USER_IDS", saved.cohort],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("is off by default", () => {
    delete process.env[TIME_ZONE_TRAVEL_PROMPT_FLAG];
    expect(timeZoneTravelPromptOpenTo("u1")).toBe(false);
  });

  it("on opens it to everyone; cohort only to the listed users", () => {
    process.env[TIME_ZONE_TRAVEL_PROMPT_FLAG] = "true";
    expect(timeZoneTravelPromptOpenTo("u1")).toBe(true);
    process.env[TIME_ZONE_TRAVEL_PROMPT_FLAG] = "cohort";
    process.env.ROLLOUT_COHORT_USER_IDS = "u2";
    expect(timeZoneTravelPromptOpenTo("u1")).toBe(false);
    expect(timeZoneTravelPromptOpenTo("u2")).toBe(true);
  });
});
