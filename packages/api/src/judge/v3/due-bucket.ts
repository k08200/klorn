/**
 * Where a deadline sits from the user's "now" (DUE_HORIZON, deadline plan
 * stage SB). One deterministic function, so the mail row chip ("오늘 마감",
 * "D-1", "D-3 · 금", "다음 주 화", "12/30", "마감 지남 · 2일"), Today's
 * "마감 임박" group and the daily due-soon bundle all read the same answer.
 *
 * Calendar questions (today, this week, next week, how many days) are asked
 * in the user's zone (AutomationConfig.timezone, Asia/Seoul when unset or
 * invalid); weeks start on Monday. The 24-hour question is asked in real
 * elapsed time, so a DST change makes that window neither 23 nor 25 hours.
 * Pure: no clock, no I/O.
 */

import type { DueBucket } from "@klorn/contract";
import { normalizeTimeZone } from "../../time-zone.js";

/** Nearest first. Every due date falls in exactly one. */
export const DUE_BUCKETS = [
  "overdue",
  "today",
  "within24h",
  "thisWeek",
  "nextWeek",
  "later",
] as const satisfies readonly DueBucket[];

/** The 24-hour window the founder fixed for "due now" (deadline plan §15 decision 1). */
export const DUE_SOON_MS = 24 * 60 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DuePosition {
  bucket: DueBucket;
  /** Local calendar days from today to the due day: 0 today, 1 tomorrow, negative when it has passed. */
  days: number;
  /** The zone the calendar was read in (the user's, or Asia/Seoul when theirs is not a zone). */
  zone: string;
}

/**
 * The bucket for `due` seen at `now` in `timeZone`:
 *  - overdue: due is before now (even earlier today). When the mail does not give
 *    the hour (`timeKnown` false: "right now", "today"), only once its day is over;
 *  - today: due is later on the user's local today;
 *  - within24h: not today, but at most 24 real hours away (tomorrow morning);
 *  - thisWeek / nextWeek: on a later day of this Monday-start week, or of the next one;
 *  - later: after next week.
 * `due` equal to `now` is still today: it has not passed yet.
 */
export function dueBucket(
  due: Date,
  now: Date,
  timeZone?: string | null,
  timeKnown = true,
): DuePosition {
  const zone = normalizeTimeZone(timeZone);
  const today = localEpochDay(now, zone);
  const dueDay = localEpochDay(due, zone);
  const days = dueDay - today;
  const remaining = due.getTime() - now.getTime();
  const bucket: DueBucket =
    remaining < 0 && (timeKnown || days < 0)
      ? "overdue"
      : days === 0
        ? "today"
        : remaining <= DUE_SOON_MS
          ? "within24h"
          : weekBucket(today, dueDay);
  return { bucket, days, zone };
}

/** thisWeek / nextWeek / later for a due day after today (Monday-start weeks). */
function weekBucket(today: number, dueDay: number): DueBucket {
  const weekStart = today - mondayIndex(today);
  if (dueDay < weekStart + 7) return "thisWeek";
  if (dueDay < weekStart + 14) return "nextWeek";
  return "later";
}

/** 0 for Monday … 6 for Sunday. Epoch day 0 (1970-01-01) was a Thursday. */
export function mondayIndex(epochDay: number): number {
  return (((epochDay + 3) % 7) + 7) % 7;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
/** Bound on cached zones: past it the cache resets (a few rebuilds, no growth). */
const MAX_CACHED_ZONES = 512;

function formatterFor(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    if (formatters.size >= MAX_CACHED_ZONES) formatters.clear();
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(zone, f);
  }
  return f;
}

/** The local calendar date of `at` in `zone`, as days since 1970-01-01. */
export function localEpochDay(at: Date, zone: string): number {
  const parts = formatterFor(zone).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const date = new Date(Date.UTC(2000, get("month") - 1, get("day")));
  // Date.UTC reads years 0–99 as 1900–1999; set the year on its own.
  date.setUTCFullYear(get("year"));
  return Math.round(date.getTime() / DAY_MS);
}
