/**
 * Up next (calendar redesign Phase 0): the next two timed events for the
 * Windows tray, the Mac Dock menu and menu bar — `GET /api/calendar/next`.
 *
 * Lightweight on purpose: one indexed read of the user's own rows, no provider
 * call, no labels. The join link is what a native shell opens with one click
 * (a tray menu item, a global hotkey), so it passes a stricter gate than a link
 * a page shows: https without credentials (safeMeetingLink) AND a host of a
 * known meeting service. Anything else answers `joinUrl: null` — the shell
 * then offers no Join at all rather than opening an arbitrary site.
 */

import type { NextEventResponse, NextEventWire } from "@klorn/contract";
import { prisma } from "../db.js";
import { getUserTimeZone } from "../user-timezone.js";
import { dedupeCalendarEvents } from "./calendar-dedupe.js";
import { calendarSourceScope } from "./calendar-scope.js";
import { meetingLinkInText, safeMeetingLink } from "./meeting-link.js";

export const NEXT_EVENT_COUNT = 2;
/** Rows read before the dedupe (an invite in two calendars is two rows). */
const NEXT_READ_LIMIT = 8;
const DAY_MS = 86_400_000;
/** How far ahead Up next looks; a tray has nothing to say about next month. */
const NEXT_HORIZON_DAYS = 7;
/** How far back a still-running event may have started (the index needs a lower bound). */
const NEXT_LOOKBACK_DAYS = 2;

type JoinProvider = NonNullable<NextEventWire["joinProvider"]>;

/** Exact hosts, and the domains whose sub-domains are a meeting service's. */
const JOIN_EXACT_HOSTS: ReadonlyMap<string, JoinProvider> = new Map([
  ["meet.google.com", "meet"],
  ["zoom.us", "zoom"],
  ["teams.microsoft.com", "teams"],
  ["teams.live.com", "teams"],
  ["webex.com", "webex"],
]);
const JOIN_DOMAIN_SUFFIXES: ReadonlyArray<readonly [string, JoinProvider]> = [
  [".zoom.us", "zoom"],
  [".webex.com", "webex"],
];

/**
 * A join link a native shell may open, with its service; null when the value is
 * not https, carries credentials or a port, or points anywhere but a known
 * meeting host. Pure, exported for its tests.
 */
export function safeJoinLink(value: unknown): { url: string; provider: JoinProvider } | null {
  const safe = safeMeetingLink(value);
  if (safe === null) return null;
  const url = new URL(safe);
  if (url.port !== "") return null;
  const host = url.hostname.toLowerCase();
  const exact = JOIN_EXACT_HOSTS.get(host);
  if (exact) return { url: safe, provider: exact };
  for (const [suffix, provider] of JOIN_DOMAIN_SUFFIXES) {
    // ".zoom.us" matches "us02web.zoom.us" but never "evilzoom.us".
    if (host.endsWith(suffix)) return { url: safe, provider };
  }
  return null;
}

export async function readNextEvents(
  userId: string,
  now: Date = new Date(),
): Promise<NextEventResponse> {
  const timeZone = await getUserTimeZone(userId);
  const rows = await prisma.calendarEvent.findMany({
    where: {
      userId,
      allDay: false,
      startTime: {
        gte: new Date(now.getTime() - NEXT_LOOKBACK_DAYS * DAY_MS),
        lt: new Date(now.getTime() + NEXT_HORIZON_DAYS * DAY_MS),
      },
      endTime: { gt: now },
      ...calendarSourceScope(),
    },
    orderBy: { startTime: "asc" },
    select: {
      id: true,
      title: true,
      description: true,
      location: true,
      meetingLink: true,
      startTime: true,
      endTime: true,
      provider: true,
      externalId: true,
      sourceAccountId: true,
    },
    take: NEXT_READ_LIMIT,
  });
  const events: NextEventWire[] = [];
  for (const row of dedupeCalendarEvents(rows)) {
    const join =
      safeJoinLink(row.meetingLink) ??
      safeJoinLink(meetingLinkInText(row.description, row.location));
    events.push({
      id: row.id,
      title: row.title,
      startTime: row.startTime.toISOString(),
      endTime: row.endTime.toISOString(),
      location: row.location,
      joinUrl: join?.url ?? null,
      joinProvider: join?.provider ?? null,
      inProgress: row.startTime.getTime() <= now.getTime() && row.endTime.getTime() > now.getTime(),
      sourceAccountId: row.sourceAccountId,
    });
    if (events.length === NEXT_EVENT_COUNT) break;
  }
  return { now: now.toISOString(), timeZone, events };
}
