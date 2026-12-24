/**
 * Up next (CALENDAR_V2, docs/product-vocabulary.md): the next one or two timed
 * events with a countdown and, only on a known meeting host, Join. The feed is
 * `GET /api/calendar/next`; the server's `now` drives the countdown so a
 * device clock that is off does not lie. Pure, pinned by the api package's vitest.
 */

import type { NextEventWire } from "@klorn/contract";

import { dayKeyIn } from "./zoned-time";

export type UpNextWhen =
  | { kind: "now" }
  | { kind: "minutes"; minutes: number }
  | { kind: "at" }
  | { kind: "day" };

/**
 * Minutes until it starts are shown under an hour; past that, the start time.
 * On another day the day comes with it: a bare "06:00" reads as today's.
 */
export function upNextWhen(event: NextEventWire, now: Date, timeZone: string): UpNextWhen {
  if (event.inProgress) return { kind: "now" };
  const ms = new Date(event.startTime).getTime() - now.getTime();
  if (ms <= 0) return { kind: "now" };
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return { kind: "minutes", minutes };
  const sameDay = dayKeyIn(new Date(event.startTime), timeZone) === dayKeyIn(now, timeZone);
  return { kind: sameDay ? "at" : "day" };
}

/**
 * The device's offset from the server clock, so a countdown that ticks on the
 * device keeps the server's time: serverNow − deviceNow at fetch.
 */
export function clockSkewMs(serverNow: string, deviceNow: number): number {
  const server = new Date(serverNow).getTime();
  return Number.isFinite(server) ? server - deviceNow : 0;
}

/**
 * The `J` shortcut joins the next meeting only when it starts within
 * `windowMin` minutes (5, calendar.md §7) or is running; the rail's Join button
 * shows whenever the server vouched for the link.
 */
export function joinableSoon(event: NextEventWire, now: Date, windowMin = 5): boolean {
  if (!event.joinUrl) return false;
  if (event.inProgress) return true;
  return new Date(event.startTime).getTime() - now.getTime() <= windowMin * 60_000;
}
