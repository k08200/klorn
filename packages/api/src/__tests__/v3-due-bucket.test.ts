/**
 * DUE_HORIZON's one bucket function (judge/v3/due-bucket.ts): calendar
 * questions in the user's zone with Monday-start weeks, the 24-hour window
 * in real time. Every edge a chip can get wrong: the zone's midnight vs UTC's,
 * 23:59 / 00:00, Sunday → Monday, DST in a zone that has it, and a bad zone.
 */

import { describe, expect, it } from "vitest";
import { DUE_BUCKETS, dueBucket, localEpochDay, mondayIndex } from "../judge/v3/due-bucket.js";

const SEOUL = "Asia/Seoul";
const NY = "America/New_York";
const iso = (s: string) => new Date(s);
const bucketOf = (due: string, now: string, zone: string | null = SEOUL) =>
  dueBucket(iso(due), iso(now), zone);

describe("dueBucket — the six buckets (Seoul, Wednesday 2026-12-16 15:00)", () => {
  // 2026-12-16 is a Wednesday. 15:00 KST = 06:00Z.
  const NOW = "2026-12-16T15:00:00+09:00";
  it.each([
    ["2026-12-16T14:59:59+09:00", "overdue", 0],
    ["2026-12-14T10:00:00+09:00", "overdue", -2],
    ["2026-12-16T15:00:00+09:00", "today", 0], // exactly now: not passed yet
    ["2026-12-16T23:59:59+09:00", "today", 0],
    ["2026-12-17T00:00:00+09:00", "within24h", 1],
    ["2026-12-17T15:00:00+09:00", "within24h", 1], // exactly 24h
    ["2026-12-17T15:00:01+09:00", "thisWeek", 1], // one second past 24h, still tomorrow
    ["2026-12-20T23:59:00+09:00", "thisWeek", 4], // Sunday ends the week
    ["2026-12-21T00:00:00+09:00", "nextWeek", 5], // Monday starts the next
    ["2026-12-27T23:59:59+09:00", "nextWeek", 11],
    ["2026-12-28T00:00:00+09:00", "later", 12],
    ["2027-01-30T09:00:00+09:00", "later", 45],
  ])("%s → %s (D%s)", (due, bucket, days) => {
    expect(bucketOf(due, NOW)).toEqual({ bucket, days, zone: SEOUL });
  });

  it("names every bucket once, nearest first", () => {
    expect(DUE_BUCKETS).toEqual(["overdue", "today", "within24h", "thisWeek", "nextWeek", "later"]);
  });
});

describe("dueBucket — the zone's midnight, not UTC's", () => {
  it("00:30 KST is already the new day in Seoul while UTC is still on the old one", () => {
    // now = 2026-12-17 00:30 KST (2026-12-16 15:30Z); due = 23:00 KST the same day (14:00Z).
    const p = bucketOf("2026-12-17T14:00:00Z", "2026-12-16T15:30:00Z");
    expect(p).toEqual({ bucket: "today", days: 0, zone: SEOUL });
    // Read in UTC the same instants are a day apart.
    expect(bucketOf("2026-12-17T14:00:00Z", "2026-12-16T15:30:00Z", "UTC").days).toBe(1);
  });

  it("23:59 and 00:00: one minute is a different day, and still inside 24h", () => {
    const p = bucketOf("2026-12-17T00:00:00+09:00", "2026-12-16T23:59:00+09:00");
    expect(p).toEqual({ bucket: "within24h", days: 1, zone: SEOUL });
    const q = bucketOf("2026-12-16T23:59:00+09:00", "2026-12-16T00:00:00+09:00");
    expect(q).toEqual({ bucket: "today", days: 0, zone: SEOUL });
  });

  it("a due written in another offset lands on the user's calendar day", () => {
    // 2026-12-17T08:00-08:00 (Los Angeles) = 2026-12-18 01:00 KST.
    const p = bucketOf("2026-12-17T08:00:00-08:00", "2026-12-16T15:00:00+09:00");
    expect(p.days).toBe(2);
    expect(p.bucket).toBe("thisWeek");
  });
});

describe("dueBucket — Sunday → Monday", () => {
  const SUNDAY_NIGHT = "2026-12-20T22:00:00+09:00";
  it("from Sunday night, Monday morning is within 24h, not next week", () => {
    expect(bucketOf("2026-12-21T09:00:00+09:00", SUNDAY_NIGHT).bucket).toBe("within24h");
  });
  it("from Sunday night, Monday evening (past 24h) is already next week", () => {
    expect(bucketOf("2026-12-21T23:00:00+09:00", SUNDAY_NIGHT)).toEqual({
      bucket: "nextWeek",
      days: 1,
      zone: SEOUL,
    });
  });
  it("from Sunday, next week ends the coming Sunday and the Monday after is later", () => {
    expect(bucketOf("2026-12-27T23:59:00+09:00", SUNDAY_NIGHT).bucket).toBe("nextWeek");
    expect(bucketOf("2026-12-28T00:00:00+09:00", SUNDAY_NIGHT)).toEqual({
      bucket: "later",
      days: 8,
      zone: SEOUL,
    });
  });
  it("from Monday 00:00, the coming Sunday is this week", () => {
    const MONDAY = "2026-12-21T00:00:00+09:00";
    expect(bucketOf("2026-12-27T23:59:00+09:00", MONDAY).bucket).toBe("thisWeek");
    expect(bucketOf("2026-12-28T00:00:00+09:00", MONDAY).bucket).toBe("nextWeek");
  });
  it("the week turns over the year", () => {
    // Thursday 2026-12-31; Monday 2027-01-04 starts the next week.
    const NOW = "2026-12-31T10:00:00+09:00";
    expect(bucketOf("2027-01-03T10:00:00+09:00", NOW).bucket).toBe("thisWeek");
    expect(bucketOf("2027-01-04T10:00:00+09:00", NOW).bucket).toBe("nextWeek");
  });
});

describe("dueBucket — DST (America/New_York)", () => {
  it("spring forward: the same wall time tomorrow is only 23 real hours away", () => {
    // Saturday 2026-03-07 23:30 EST → Sunday 2026-03-08 23:30 EDT = 23h.
    const p = bucketOf("2026-03-09T03:30:00Z", "2026-03-08T04:30:00Z", NY);
    expect(p).toEqual({ bucket: "within24h", days: 1, zone: NY });
  });
  it("fall back: the same wall time tomorrow is 25 real hours away", () => {
    // Saturday 2026-10-31 23:30 EDT → Sunday 2026-11-01 23:30 EST = 25h.
    const p = bucketOf("2026-11-02T04:30:00Z", "2026-11-01T03:30:00Z", NY);
    expect(p).toEqual({ bucket: "thisWeek", days: 1, zone: NY });
  });
  it("the repeated 01:30 on fall-back day is still that day", () => {
    // 2026-11-01 01:30 EDT (05:30Z) and 01:30 EST (06:30Z): both Sunday.
    const NOW = "2026-11-01T05:30:00Z";
    expect(bucketOf("2026-11-01T06:30:00Z", NOW, NY)).toEqual({
      bucket: "today",
      days: 0,
      zone: NY,
    });
    // And Monday 00:00 EST (05:00Z) starts the next week.
    expect(bucketOf("2026-11-02T05:00:00Z", NOW, NY).bucket).toBe("within24h");
    expect(bucketOf("2026-11-02T06:00:00Z", NOW, NY).bucket).toBe("nextWeek");
  });
  it("the skipped hour's neighbour, 23:59 → 00:00 across a DST night", () => {
    // Saturday 2026-03-07 23:59 EST (04:59Z Sunday) → 00:00 EST Sunday (05:00Z).
    expect(bucketOf("2026-03-08T05:00:00Z", "2026-03-08T04:59:00Z", NY)).toEqual({
      bucket: "within24h",
      days: 1,
      zone: NY,
    });
  });
});

describe("dueBucket — the zone itself", () => {
  it("defaults to Asia/Seoul when the user has none or an invalid one", () => {
    for (const zone of [null, undefined, "", "Mars/Olympus", "+09:00x"]) {
      expect(dueBucket(iso("2026-12-16T14:00:00Z"), iso("2026-12-16T15:30:00Z"), zone)).toEqual({
        bucket: "overdue",
        days: -1,
        zone: SEOUL,
      });
    }
  });
  it("overdue counts calendar days, so a mail due yesterday 23:00 is one day late at 00:10", () => {
    expect(bucketOf("2026-12-15T23:00:00+09:00", "2026-12-16T00:10:00+09:00")).toEqual({
      bucket: "overdue",
      days: -1,
      zone: SEOUL,
    });
  });
  it("is the same for every zone at an instant that is mid-day everywhere it matters", () => {
    const now = iso("2026-12-16T03:00:00Z");
    for (const zone of ["UTC", SEOUL, NY, "Asia/Kolkata", "Pacific/Chatham"]) {
      expect(dueBucket(now, now, zone).bucket).toBe("today");
    }
  });
});

describe("calendar helpers", () => {
  it("mondayIndex: 1970-01-01 was a Thursday; 2026-12-21 is a Monday", () => {
    expect(mondayIndex(0)).toBe(3);
    expect(mondayIndex(localEpochDay(iso("2026-12-21T12:00:00Z"), "UTC"))).toBe(0);
    expect(mondayIndex(localEpochDay(iso("2026-12-20T12:00:00Z"), "UTC"))).toBe(6);
    expect(mondayIndex(-1)).toBe(2); // before the epoch stays in 0..6
  });
  it("localEpochDay reads the zone's date", () => {
    const at = iso("2026-12-16T15:30:00Z");
    expect(localEpochDay(at, SEOUL) - localEpochDay(at, "UTC")).toBe(1);
  });
});

describe("dueBucket — a due whose hour the mail does not give", () => {
  const SEOUL = "Asia/Seoul";
  // Received and "due" 10:00 in Seoul: "right now".
  const due = new Date("2026-12-10T01:00:00Z");
  const at = (now: string, known: boolean) => dueBucket(due, new Date(now), SEOUL, known).bucket;

  it("is today until its local day is over, then overdue", () => {
    expect(at("2026-12-10T01:05:00Z", false)).toBe("today");
    expect(at("2026-12-10T14:59:59Z", false)).toBe("today");
    expect(at("2026-12-10T15:00:00Z", false)).toBe("overdue");
  });

  it("an hour the sender wrote passes at that hour", () => {
    expect(at("2026-12-10T01:05:00Z", true)).toBe("overdue");
    expect(dueBucket(due, new Date("2026-12-10T01:05:00Z"), SEOUL).bucket).toBe("overdue");
  });
});
