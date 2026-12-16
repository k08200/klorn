/**
 * Wall-clock ↔ instant conversion in a named IANA zone (calendar redesign,
 * CALENDAR_V2). Import-free so the api package's vitest can pin it
 * (packages/api/src/__tests__/web-calendar-v2-*.test.ts).
 *
 * Every calendar computation reads time in the DISPLAY zone the user chose
 * (lib/use-time-zone.ts), never the browser default: a day key is
 * `YYYY-MM-DD` in that zone, a time is minutes since that day's local midnight.
 */

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 = Sunday … 6 = Saturday, in the zone. */
  weekday: number;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string): Intl.DateTimeFormat {
  let format = partsFormatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    });
    partsFormatters.set(timeZone, format);
  }
  return format;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The wall-clock reading of an instant in `timeZone`. */
export function zonedParts(date: Date, timeZone: string): ZonedParts {
  const parts = partsFormatter(timeZone).formatToParts(date);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    year: Number(pick("year")),
    month: Number(pick("month")),
    day: Number(pick("day")),
    // Some engines still say "24" for midnight under h23; fold it.
    hour: Number(pick("hour")) % 24,
    minute: Number(pick("minute")),
    weekday: Math.max(0, WEEKDAYS.indexOf(pick("weekday"))),
  };
}

/** Milliseconds `timeZone` is ahead of UTC at `date` (KST: +9h). */
export function zoneOffsetMs(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  // Drop the seconds the formatter does not show, so the offset is whole minutes.
  const floored = Math.floor(date.getTime() / 60_000) * 60_000;
  return asUtc - floored;
}

/** `YYYY-MM-DD` of an instant in `timeZone`. */
export function dayKeyIn(date: Date, timeZone: string): string {
  const p = zonedParts(date, timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Minutes since local midnight of an instant in `timeZone` (0…1439). */
export function minutesIn(date: Date, timeZone: string): number {
  const p = zonedParts(date, timeZone);
  return p.hour * 60 + p.minute;
}

/**
 * The instant at `minutes` past local midnight of `dayKey` in `timeZone`.
 * Minutes may run past 1440 (the next day). A wall time a DST jump skips is
 * read with the offset before the jump, as Google Calendar does.
 */
export function zonedInstant(dayKey: string, minutes: number, timeZone: string): Date {
  const m = DAY_KEY.exec(dayKey);
  if (!m) return new Date(Number.NaN);
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + minutes * 60_000;
  // Two passes settle the offset on both sides of a DST change.
  let guess = wall - zoneOffsetMs(new Date(wall), timeZone);
  guess = wall - zoneOffsetMs(new Date(guess), timeZone);
  return new Date(guess);
}

/** `HH:MM` → minutes since midnight; null when malformed. */
export function parseHhMm(value: string): number | null {
  const m = HH_MM.exec(value.trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Minutes since midnight → `HH:MM` (wraps past 24h). */
export function formatHhMm(minutes: number): string {
  const wrapped = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(wrapped / 60))}:${pad2(wrapped % 60)}`;
}

/** `YYYY-MM-DD` shifted by whole days (calendar days, no zone involved). */
export function addDays(dayKey: string, delta: number): string {
  const m = DAY_KEY.exec(dayKey);
  if (!m) return dayKey;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + delta, 12));
  return d.toISOString().slice(0, 10);
}

/** Day of week of a day key: 0 = Sunday … 6 = Saturday. */
export function weekdayOfKey(dayKey: string): number {
  const m = DAY_KEY.exec(dayKey);
  if (!m) return 0;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12)).getUTCDay();
}

/** Noon UTC of a day key: a Date safe to format as that calendar day with `timeZone: "UTC"`. */
export function noonOfKey(dayKey: string): Date {
  return new Date(`${dayKey}T12:00:00Z`);
}

export function isDayKey(value: string): boolean {
  return DAY_KEY.test(value);
}

/** Short zone name as people read it ("KST", "PST", "GMT+9"), in `locale`. */
export function zoneAbbreviation(timeZone: string, at: Date, locale = "en-US"): string {
  try {
    const parts = new Intl.DateTimeFormat(locale, {
      timeZone,
      timeZoneName: "short",
    }).formatToParts(at);
    return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

/** True when `timeZone` is a zone this engine knows. */
export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}
