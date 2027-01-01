/**
 * What the checklist shows (CHECKLIST_ENABLED). Pure: no React, no DOM, so the api
 * vitest suite can test it. Days and times are the server's, on the person's own
 * clock (ChecklistResponse.timeZone); nothing here reads the device's.
 */

import type { ChecklistDue, ChecklistItem, ChecklistResponse } from "@klorn/contract";

export const CHECKLIST_HREF = "/today/checklist";

export type ChecklistView = "today" | "work" | "all";
export const CHECKLIST_VIEWS: readonly ChecklistView[] = ["today", "work", "all"];

export const isChecklistView = (value: string | null): value is ChecklistView =>
  CHECKLIST_VIEWS.includes(value as ChecklistView);

/** Today: due today or late, plus what is being done and what was finished today. */
export function inView(item: ChecklistItem, view: ChecklistView): boolean {
  if (view === "work") return item.area === "work";
  if (view === "all") return true;
  if (item.state === "done") return item.doneToday;
  return item.state === "doing" || item.overdue || item.dueToday;
}

export interface ChecklistGroups {
  doing: ChecklistItem[];
  todo: ChecklistItem[];
  /** Finished today: still in sight. */
  doneToday: ChecklistItem[];
  /** Finished before: folded away. */
  doneBefore: ChecklistItem[];
}

export function groupItems(items: readonly ChecklistItem[], view: ChecklistView): ChecklistGroups {
  const shown = items.filter((item) => inView(item, view));
  return {
    doing: shown.filter((item) => item.state === "doing"),
    todo: shown.filter((item) => item.state === "todo"),
    doneToday: shown.filter((item) => item.state === "done" && item.doneToday),
    doneBefore: shown.filter((item) => item.state === "done" && !item.doneToday),
  };
}

export const openCount = (items: readonly ChecklistItem[], view: ChecklistView) =>
  items.filter((item) => item.state !== "done" && inView(item, view)).length;

/** Home's few: what is being done, then the soonest due. */
export function homeItems(items: readonly ChecklistItem[]): ChecklistItem[] {
  const { doing, todo } = groupItems(items, "today");
  return [...doing, ...todo];
}

const DAY_MS = 86_400_000;
/** The server's turn first: it rings, then the list says so. */
const SETTLE_MS = 5_000;
const wall = (date: string, time = "12:00") => new Date(`${date}T${time}:00Z`);

export function addDays(date: string, days: number): string {
  return new Date(wall(date).getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** "today, 3:00 PM", "Tue, Jan 5": the near days by name, in the reader's language. */
export function dueWords(due: ChecklistDue, today: string, locale: string): string {
  const days = Math.round((wall(due.date).getTime() - wall(today).getTime()) / DAY_MS);
  const day =
    Math.abs(days) <= 1
      ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(days, "day")
      : new Intl.DateTimeFormat(locale, {
          weekday: "short",
          month: "short",
          day: "numeric",
          ...(due.date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
          timeZone: "UTC",
        }).format(wall(due.date));
  return due.time ? `${day} ${timeWords(due.time, locale)}` : day;
}

/** The same at the head of a line: the browser writes "today" in small letters. */
export function dueHead(due: ChecklistDue, today: string, locale: string): string {
  const words = dueWords(due, today, locale);
  return words.charAt(0).toLocaleUpperCase(locale) + words.slice(1);
}

export function timeWords(time: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(wall("2000-01-01", time));
}

/** An instant on the person's clock, as the day and time a due is made of. */
export function onClock(iso: string, timeZone: string): ChecklistDue {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const at = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${at("year")}-${at("month")}-${at("day")}`,
    time: `${at("hour")}:${at("minute")}`,
  };
}

/**
 * What the two fields mean together. A time alone is its next occurrence: today, or
 * tomorrow when that time has passed.
 */
export function dueFromFields(date: string, time: string, now: ChecklistDue): ChecklistDue | null {
  if (date) return { date, time: time || null };
  if (!time) return null;
  return { date: time > (now.time ?? "") ? now.date : addDays(now.date, 1), time };
}

/**
 * How long until the clock alone changes what the list says: an item's time comes, its
 * notification goes out, or the day is over. There is nothing to ask before that.
 */
export function untilClockChanges(list: ChecklistResponse, now: Date): number {
  const clock = onClock(now.toISOString(), list.timeZone);
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const sinceMinute = now.getTime() % 60_000;
  const until = (minute: number) =>
    (minute - minutes(clock.time ?? "00:00")) * 60_000 - sinceMinute;
  const open = list.items.filter((item) => item.state !== "done");
  const waits = [
    until(24 * 60),
    ...open.flatMap(({ due }) =>
      due?.time && due.date === clock.date ? [until(minutes(due.time))] : [],
    ),
    ...open.flatMap(({ remindAt }) => (remindAt ? [Date.parse(remindAt) - now.getTime()] : [])),
  ];
  return Math.min(...waits.filter((ms) => ms > 0)) + SETTLE_MS;
}

/** The list with one item changed, added or (null) taken away. */
export function withItem(
  list: ChecklistResponse,
  id: string,
  item: ChecklistItem | null,
): ChecklistResponse {
  const at = list.items.findIndex((one) => one.id === id);
  if (at < 0) return item ? { ...list, items: [item, ...list.items] } : list;
  return { ...list, items: list.items.flatMap((one) => (one.id !== id ? one : (item ?? []))) };
}
