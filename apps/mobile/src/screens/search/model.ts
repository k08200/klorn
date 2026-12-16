/**
 * Unified search (plan stage 2, Q13): one query over mail, people, calendar
 * and files. The server searches mail (GET /api/email?search=) and files
 * (GET /api/drive/files?q=); people come from the matching mail's senders,
 * and calendar events are matched here over a window the app already reads.
 * Pure.
 */
import type { EmailListItem } from "@klorn/contract";
import type { CalendarEventWire } from "../../api/wire";
import { addressOf, senderLabel, splitSender } from "../mail/model";

export const MIN_QUERY = 2;

export interface Person {
  name: string;
  address: string;
}

const fold = (s: string) => s.normalize("NFKC").toLocaleLowerCase();

/** Whether a query is long enough to search (2+ characters after trimming). */
export function searchable(query: string): boolean {
  return query.trim().length >= MIN_QUERY;
}

/**
 * Senders of the matching mail whose name or address holds the query,
 * one row per address, most frequent first.
 */
export function peopleOf(rows: readonly EmailListItem[], query: string, limit = 4): Person[] {
  const q = fold(query.trim());
  if (q.length < MIN_QUERY) return [];
  const seen = new Map<string, Person & { hits: number }>();
  for (const row of rows) {
    const address = (row.senderEmail ?? addressOf(row.from)).trim();
    if (!address.includes("@")) continue;
    const name = splitSender(senderLabel(row.from)).name;
    if (!fold(name).includes(q) && !fold(address).includes(q)) continue;
    const key = address.toLowerCase();
    const known = seen.get(key);
    if (known) known.hits += 1;
    else seen.set(key, { name, address, hits: 1 });
  }
  return [...seen.values()]
    .sort((a, b) => b.hits - a.hits)
    .slice(0, limit)
    .map(({ name, address }) => ({ name, address }));
}

/**
 * Events whose title, location or description holds the query: upcoming
 * first (soonest first), then past (most recent first).
 */
export function eventsMatching(
  events: readonly CalendarEventWire[],
  query: string,
  now: Date,
  limit = 4,
): CalendarEventWire[] {
  const q = fold(query.trim());
  if (q.length < MIN_QUERY) return [];
  const hits = events.filter((e) =>
    [e.title, e.location ?? "", e.description ?? ""].some((field) => fold(field).includes(q)),
  );
  const t = now.getTime();
  const end = (e: CalendarEventWire) => new Date(e.endTime).getTime();
  const start = (e: CalendarEventWire) => new Date(e.startTime).getTime();
  const upcoming = hits.filter((e) => end(e) >= t).sort((a, b) => start(a) - start(b));
  const past = hits.filter((e) => end(e) < t).sort((a, b) => start(b) - start(a));
  return [...upcoming, ...past].slice(0, limit);
}

/** The calendar window search reads: 60 days back, 180 ahead, whole days. */
export function searchWindow(now: Date): { start: Date; end: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 60);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 180);
  return { start, end };
}
