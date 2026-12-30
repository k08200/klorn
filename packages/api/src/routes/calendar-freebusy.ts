/**
 * Find a time (calendar redesign Phase 0, docs/design/redesign-2026-12/
 * calendar.md §11) — behind SCHEDULING_PANEL (OFF by default, cohort-capable):
 *
 *   POST /api/calendar/freebusy      {emails[], start, end}
 *     The user's own busy times plus each person's whose calendar the user can
 *     see — through the primary Google account, or a Klorn organization's
 *     free/busy grant (org/org-availability.ts). Anyone else is reported in
 *     `unknownMembers`, never treated as free (team mode P1's rule).
 *
 *   POST /api/calendar/suggest-slots {emails, durationMin, range, workingHours, tzs}
 *     The first common free slots inside working hours in EVERY listed zone,
 *     each with its wall-clock reading per zone (for "Copy times" in their time).
 *
 * Both read only. While the flag is off both answer an unregistered route's 404,
 * even unauthenticated (darkRouteGate); in cohort mode a user outside it gets
 * the same 404 after authentication (cohortGate).
 */

import type {
  BusyIntervalWire,
  FreeBusyResponse,
  PersonFreeBusyWire,
  SlotLocalTime,
  SuggestedSlotWire,
  SuggestSlotsResponse,
} from "@klorn/contract";
import type { FastifyInstance } from "fastify";
import { getUserId, requireAuth } from "../auth.js";
import { requireAppAccess } from "../billing/entitlement-guard.js";
import { SCHEDULING_PANEL_FLAGS, schedulingPanelLive } from "../config.js";
import { grantedOrgFreeBusy } from "../org/org-availability.js";
import { getAttendeeBusyByMember } from "../pim/calendar.js";
import { readCalendarRows } from "../pim/calendar-read.js";
import { parseTimeZoneInput } from "../time-zone.js";
import { getUserTimeZone } from "../user-timezone.js";
import { cohortGate } from "./cohort-gate.js";
import { darkRouteGate } from "./dark-route-gate.js";
import { normalizeMembers } from "./teams.js";

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** The widest window one request may ask about (as team availability). */
export const MAX_RANGE_MS = 14 * DAY_MS;
export const MAX_PEOPLE = 30;
export const MIN_DURATION_MIN = 5;
export const MAX_DURATION_MIN = 8 * 60;
export const MAX_ZONES = 5;
export const MAX_SUGGESTED_SLOTS = 8;
const STEP_MS = 30 * MINUTE_MS;
/** The user's own rows read for a window: more than a fortnight of meetings. */
const SELF_ROW_LIMIT = 500;
const DEFAULT_WORKING_HOURS = { start: 9 * 60, end: 18 * 60, days: [1, 2, 3, 4, 5] };

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$|^24:00$/;

function parseHhmm(value: unknown): number | null {
  if (typeof value !== "string" || !HHMM.test(value)) return null;
  const [h, m] = value.split(":").map(Number);
  return h * 60 + m;
}

export interface WorkingHours {
  /** Minutes after local midnight. */
  start: number;
  end: number;
  /** ISO weekdays, 1 = Monday. */
  days: readonly number[];
}

/** Working hours from a request body; undefined = the default; null = malformed. */
export function parseWorkingHours(value: unknown): WorkingHours | null | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as { start?: unknown; end?: unknown; days?: unknown };
  const start = parseHhmm(raw.start);
  const end = parseHhmm(raw.end);
  if (start === null || end === null || end <= start) return null;
  let days = DEFAULT_WORKING_HOURS.days;
  if (raw.days !== undefined) {
    if (!Array.isArray(raw.days) || raw.days.length === 0 || raw.days.length > 7) return null;
    if (!raw.days.every((d) => Number.isInteger(d) && d >= 1 && d <= 7)) return null;
    days = [...new Set(raw.days as number[])].sort();
  }
  return { start, end, days };
}

/** A window from two ISO instants; null when either is not one, the order is wrong, or it is too wide. */
export function parseRange(
  start: unknown,
  end: unknown,
): { start: Date; end: Date } | { error: string } {
  const s = typeof start === "string" ? Date.parse(start) : Number.NaN;
  const e = typeof end === "string" ? Date.parse(end) : Number.NaN;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
    return { error: "start and end must be ISO instants with end after start" };
  }
  if (e - s > MAX_RANGE_MS) return { error: "The range is too wide (14 days at most)" };
  return { start: new Date(s), end: new Date(e) };
}

/** The people of a request: an empty list is allowed (the user alone). */
function parsePeople(value: unknown): string[] | null {
  if (value === undefined || (Array.isArray(value) && value.length === 0)) return [];
  return normalizeMembers(value);
}

interface LocalReading {
  /** YYYY-MM-DD */
  date: string;
  /** Minutes after local midnight. */
  minutes: number;
  /** ISO weekday, 1 = Monday. */
  isoWeekday: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

function localReader(timeZone: string): (epochMs: number) => LocalReading {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return (epochMs) => {
    const parts = format.formatToParts(new Date(epochMs));
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    // "24" appears for midnight in some ICU versions.
    const hour = Number(get("hour")) % 24;
    return {
      date: `${get("year")}-${get("month")}-${get("day")}`,
      minutes: hour * 60 + Number(get("minute")),
      isoWeekday: WEEKDAYS[get("weekday")] ?? 0,
    };
  };
}

const pad2 = (n: number) => String(n).padStart(2, "0");
const hhmm = (minutes: number) => `${pad2(Math.floor(minutes / 60) % 24)}:${pad2(minutes % 60)}`;

/**
 * The first free slots of `durationMs` on a half-hour grid inside `range` that
 * sit inside working hours in every one of `timeZones` (the same local day,
 * from start to end) and overlap no busy interval. Pure, exported for its tests.
 */
export function findWorkingHourSlots(input: {
  range: { start: Date; end: Date };
  durationMs: number;
  busy: readonly BusyIntervalWire[];
  timeZones: readonly string[];
  workingHours: WorkingHours;
  maxSlots: number;
}): SuggestedSlotWire[] {
  const readers = input.timeZones.map((tz) => ({ tz, read: localReader(tz) }));
  const busy = input.busy
    .map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }))
    .filter((b) => Number.isFinite(b.start) && Number.isFinite(b.end) && b.end > b.start);
  const { start: whStart, end: whEnd, days } = input.workingHours;
  const out: SuggestedSlotWire[] = [];
  const last = input.range.end.getTime() - input.durationMs;
  for (
    let start = Math.ceil(input.range.start.getTime() / STEP_MS) * STEP_MS;
    start <= last && out.length < input.maxSlots;
    start += STEP_MS
  ) {
    const end = start + input.durationMs;
    if (busy.some((b) => start < b.end && b.start < end)) continue;
    const local: SlotLocalTime[] = [];
    let inside = true;
    for (const { tz, read } of readers) {
      const s = read(start);
      // The last minute of the slot, so an end at 18:00 sharp reads 17:59.
      const e = read(end - MINUTE_MS);
      if (
        s.date !== e.date ||
        !days.includes(s.isoWeekday) ||
        s.minutes < whStart ||
        e.minutes + 1 > whEnd
      ) {
        inside = false;
        break;
      }
      local.push({ timeZone: tz, date: s.date, start: hhmm(s.minutes), end: hhmm(e.minutes + 1) });
    }
    if (!inside) continue;
    out.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), local });
  }
  return out;
}

/** The user's own timed busy intervals overlapping the window (all-day markers are not busy). */
async function selfBusy(userId: string, start: Date, end: Date): Promise<BusyIntervalWire[]> {
  const rows = await readCalendarRows({
    userId,
    when: {
      startTime: { gte: new Date(start.getTime() - 31 * DAY_MS), lt: end },
      endTime: { gt: start },
      allDay: false,
    },
    limit: SELF_ROW_LIMIT,
  });
  return rows.map((r) => ({ start: r.startTime.toISOString(), end: r.endTime.toISOString() }));
}

/** Each person's busy times, from the user's calendar account or an org grant; null = unknown. */
async function peopleBusy(
  userId: string,
  emails: string[],
  start: Date,
  end: Date,
): Promise<PersonFreeBusyWire[]> {
  if (emails.length === 0) return [];
  const viaCalendar = await getAttendeeBusyByMember(
    userId,
    emails,
    start.toISOString(),
    end.toISOString(),
  );
  const hidden = viaCalendar.filter((m) => m.blocks === null).map((m) => m.email);
  const viaOrg = await grantedOrgFreeBusy(userId, hidden, start, end);
  return viaCalendar.map((m) => {
    if (m.blocks !== null) return { email: m.email, busy: m.blocks, source: "calendar" as const };
    const granted = viaOrg.get(m.email);
    return granted
      ? { email: m.email, busy: granted, source: "org" as const }
      : { email: m.email, busy: null, source: null };
  });
}

export async function calendarFreeBusyRoutes(app: FastifyInstance) {
  // onRequest, before any auth hook: dark means indistinguishable from absent.
  app.addHook("onRequest", darkRouteGate(schedulingPanelLive));
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireAppAccess);
  app.addHook("preHandler", cohortGate(SCHEDULING_PANEL_FLAGS));

  app.post(
    "/freebusy",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      const body = (request.body ?? {}) as { emails?: unknown; start?: unknown; end?: unknown };
      const emails = parsePeople(body.emails);
      if (!emails) {
        return reply
          .code(400)
          .send({ error: `emails must be 0–${MAX_PEOPLE} valid email addresses` });
      }
      const range = parseRange(body.start, body.end);
      if ("error" in range) return reply.code(400).send({ error: range.error });

      const [timeZone, self, people] = await Promise.all([
        getUserTimeZone(userId),
        selfBusy(userId, range.start, range.end),
        peopleBusy(userId, emails, range.start, range.end),
      ]);
      return {
        start: range.start.toISOString(),
        end: range.end.toISOString(),
        timeZone,
        self: { busy: self },
        people,
        unknownMembers: people.filter((p) => p.busy === null).map((p) => p.email),
      } satisfies FreeBusyResponse;
    },
  );

  app.post(
    "/suggest-slots",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const userId = getUserId(request);
      const body = (request.body ?? {}) as {
        emails?: unknown;
        durationMin?: unknown;
        range?: { start?: unknown; end?: unknown } | null;
        workingHours?: unknown;
        tzs?: unknown;
      };
      const emails = parsePeople(body.emails);
      if (!emails) {
        return reply
          .code(400)
          .send({ error: `emails must be 0–${MAX_PEOPLE} valid email addresses` });
      }
      const durationMin = body.durationMin;
      if (
        typeof durationMin !== "number" ||
        !Number.isInteger(durationMin) ||
        durationMin < MIN_DURATION_MIN ||
        durationMin > MAX_DURATION_MIN
      ) {
        return reply.code(400).send({
          error: `durationMin must be a whole number of minutes, ${MIN_DURATION_MIN}–${MAX_DURATION_MIN}`,
        });
      }
      const rawRange = body.range && typeof body.range === "object" ? body.range : {};
      const range = parseRange(rawRange.start, rawRange.end);
      if ("error" in range) return reply.code(400).send({ error: range.error });
      const workingHours = parseWorkingHours(body.workingHours);
      if (workingHours === null) {
        return reply
          .code(400)
          .send({ error: "workingHours must be {start, end[, days]} as HH:MM" });
      }

      const userZone = await getUserTimeZone(userId);
      let timeZones: string[] = [userZone];
      if (body.tzs !== undefined) {
        if (!Array.isArray(body.tzs) || body.tzs.length === 0 || body.tzs.length > MAX_ZONES) {
          return reply.code(400).send({ error: `tzs must list 1–${MAX_ZONES} IANA time zones` });
        }
        const parsed = body.tzs.map(parseTimeZoneInput);
        if (parsed.some((tz) => tz === null)) {
          return reply.code(400).send({ error: "tzs must be IANA time zones" });
        }
        timeZones = [...new Set(parsed as string[])];
      }

      const [self, people] = await Promise.all([
        selfBusy(userId, range.start, range.end),
        peopleBusy(userId, emails, range.start, range.end),
      ]);
      // A range that starts today covers hours already gone: offer none of them.
      const searchStart = new Date(Math.max(range.start.getTime(), Date.now()));
      const slots = findWorkingHourSlots({
        range: { start: searchStart, end: range.end },
        durationMs: durationMin * MINUTE_MS,
        busy: [...self, ...people.flatMap((p) => p.busy ?? [])],
        timeZones,
        workingHours: workingHours ?? DEFAULT_WORKING_HOURS,
        maxSlots: MAX_SUGGESTED_SLOTS,
      });
      return {
        slots,
        durationMin,
        timeZones,
        checkedMembers: people.filter((p) => p.busy !== null).map((p) => p.email),
        unknownMembers: people.filter((p) => p.busy === null).map((p) => p.email),
      } satisfies SuggestSlotsResponse;
    },
  );
}
