/**
 * Find a time (calendar.md §6, SCHEDULING_PANEL): people + length + range →
 * `POST /api/calendar/suggest-slots` → slots read in every listed zone →
 * "Draft event" (the composer, prefilled) or "Copy times". It only proposes:
 * nothing here writes to a calendar. Pure, pinned by the api package's vitest.
 */

import type { SuggestedSlotWire, SuggestSlotsRequest } from "@klorn/contract";
import { isEmail } from "../composer/composer-model";
import { addDays, isDayKey, isValidTimeZone, noonOfKey, zonedInstant } from "../zoned-time";

/** The API's limits (routes/calendar-freebusy.ts). */
export const FIND_MAX_PEOPLE = 30;
export const FIND_MAX_RANGE_DAYS = 14;
export const FIND_MAX_ZONES = 5;
export const FIND_DURATIONS: readonly number[] = [15, 30, 45, 60, 90];

export interface FindATimeForm {
  peopleText: string;
  durationMin: number;
  /** First day searched, `YYYY-MM-DD` in the display zone. */
  fromDay: string;
  /** How many days from `fromDay` (1…14). */
  days: number;
  /** Working hours, `HH:MM`. */
  workStart: string;
  workEnd: string;
  /** Extra zones a slot must be inside working hours in (the display zone is always one). */
  extraZones: string[];
}

export function defaultFindForm(todayKey: string): FindATimeForm {
  return {
    peopleText: "",
    durationMin: 30,
    fromDay: todayKey,
    days: 7,
    workStart: "09:00",
    workEnd: "18:00",
    extraZones: [],
  };
}

export type FindError = "people" | "tooManyPeople" | "range" | "hours" | "zone" | "tooManyZones";

/** Split the people field: addresses only (names need a directory Klorn does not have here). */
export function parsePeople(text: string): { emails: string[]; invalid: string[] } {
  const emails: string[] = [];
  const invalid: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const token = raw.trim().replace(/^<|>$/g, "");
    if (!token) continue;
    if (isEmail(token)) {
      const email = token.toLowerCase();
      if (!emails.includes(email)) emails.push(email);
    } else invalid.push(token);
  }
  return { emails, invalid };
}

/** The request for the form, or the first thing wrong with it (an i18n key suffix). */
export function buildSuggestRequest(
  form: FindATimeForm,
  displayZone: string,
): { request: SuggestSlotsRequest } | { error: FindError } {
  const { emails, invalid } = parsePeople(form.peopleText);
  if (invalid.length > 0) return { error: "people" };
  if (emails.length > FIND_MAX_PEOPLE) return { error: "tooManyPeople" };
  if (!isDayKey(form.fromDay) || !(form.days >= 1 && form.days <= FIND_MAX_RANGE_DAYS)) {
    return { error: "range" };
  }
  if (!/^\d{2}:\d{2}$/.test(form.workStart) || !/^\d{2}:\d{2}$/.test(form.workEnd)) {
    return { error: "hours" };
  }
  if (form.workStart >= form.workEnd) return { error: "hours" };
  const zones = [displayZone, ...form.extraZones.filter((z) => z && z !== displayZone)];
  const unique = [...new Set(zones)];
  if (unique.some((z) => !isValidTimeZone(z))) return { error: "zone" };
  if (unique.length > FIND_MAX_ZONES) return { error: "tooManyZones" };
  return {
    request: {
      emails,
      durationMin: form.durationMin,
      range: {
        start: zonedInstant(form.fromDay, 0, displayZone).toISOString(),
        end: zonedInstant(addDays(form.fromDay, form.days), 0, displayZone).toISOString(),
      },
      workingHours: { start: form.workStart, end: form.workEnd },
      tzs: unique,
    },
  };
}

/** One slot's line in one zone: "Thu, Dec 17 · 15:00–15:30 (Asia/Seoul)". */
export function slotLine(
  local: SuggestedSlotWire["local"][number],
  locale: string,
  zoneLabel: string,
): string {
  const day = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(noonOfKey(local.date));
  return `${day} · ${local.start}–${local.end} ${zoneLabel}`.trim();
}

/**
 * The text "Copy times" puts on the clipboard: one line per slot, read in the
 * zone of the people it is for (the last listed zone when there are several,
 * since the first is always the user's own), so it can be pasted into a reply.
 */
export function copyTimesText(
  slots: readonly SuggestedSlotWire[],
  locale: string,
  zoneLabel: (timeZone: string, at: Date) => string,
): string {
  return slots
    .map((slot) => {
      const local = slot.local[slot.local.length - 1];
      if (!local) return "";
      return `- ${slotLine(local, locale, zoneLabel(local.timeZone, new Date(slot.start)))}`;
    })
    .filter(Boolean)
    .join("\n");
}
