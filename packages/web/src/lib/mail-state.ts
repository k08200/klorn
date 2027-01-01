/**
 * The four states of a matter on screen (FOUR_STATES_ENABLED): which groups a list falls
 * into, and how a due day is worded. The state and its reason come from the server; nothing
 * here decides either. No React and no DOM, so the api vitest suite pins it.
 */

import type { EmailListItem, MailState, MailStateInfo, MailStateView } from "@klorn/contract";
import { type Clock, daysFromToday, timeWords } from "./people-home";
import { type PeopleHomeUser, peopleHomeOn } from "./people-home-flag";

export interface FourStatesUser extends PeopleHomeUser {
  fourStates?: boolean;
}

/** On only when the server says so, in the frame it was made for. */
export function fourStatesOn(user: FourStatesUser | null | undefined): boolean {
  return user?.fourStates === true && peopleHomeOn(user);
}

/** One of the four: not put off, not unread by Klorn. */
export function isMailState(value: unknown): value is MailState {
  return (MAIL_STATES as readonly unknown[]).includes(value);
}

/** In the order every screen shows them. */
export const MAIL_STATES: readonly MailState[] = ["mine", "waiting", "see", "done"];

/** The one set of words: every screen names a state, and the two groups beside them, by these. */
export const STATE_NAME_KEY: Record<MailStateView, string> = {
  mine: "state.name.mine",
  waiting: "state.name.waiting",
  see: "state.name.see",
  done: "state.name.done",
  later: "state.name.later",
  unsorted: "state.name.unsorted",
  all: "state.name.all",
};

/** "Moved to …", a sentence for each: Korean takes another particle after each word. */
export const STATE_MOVED_KEY: Record<MailState, string> = {
  mine: "state.moved.mine",
  waiting: "state.moved.waiting",
  see: "state.moved.see",
  done: "state.moved.done",
};

const VIEWS: readonly MailStateView[] = [...MAIL_STATES, "later", "unsorted", "all"];

export function isStateView(value: unknown): value is MailStateView {
  return (VIEWS as readonly unknown[]).includes(value);
}

export interface Words {
  key: string;
  vars?: Record<string, string>;
}

type Due = Pick<MailStateInfo, "dueAt" | "dueTimeKnown">;

function dueDate({ dueAt }: Due): Date | null {
  const at = dueAt ? new Date(dueAt) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** "1 day late"; null while there is time. Today counts as late only once its hour is past. */
export function lateWords(info: Due, clock: Clock): Words | null {
  const due = dueDate(info);
  if (!due) return null;
  const days = -daysFromToday(due, clock);
  if (days === 1) return { key: "state.late.day" };
  if (days > 1) return { key: "state.late.days", vars: { count: String(days) } };
  if (days === 0 && info.dueTimeKnown !== false && due < clock.now) {
    return { key: "state.late.hour" };
  }
  return null;
}

/** "by 6 PM today", "by Jan 6"; null when there is no day. */
export function dueWords(info: Due, locale: string, clock: Clock): Words | null {
  const due = dueDate(info);
  if (!due) return null;
  const days = daysFromToday(due, clock);
  const hour = info.dueTimeKnown === false ? "" : timeWords(due.toISOString(), locale, clock);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : "date";
  const date = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: clock.timeZone,
  }).format(due);
  return {
    key: `state.due.${day}${hour ? "Time" : ""}`,
    vars: { ...(day === "date" ? { date } : {}), ...(hour ? { time: hour } : {}) },
  };
}

/** When a mail came, as short as it stays clear: the hour, "yesterday", else the date. */
export function cameWords(iso: string, locale: string, clock: Clock): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const days = daysFromToday(at, clock);
  if (days >= 0) return timeWords(iso, locale, clock);
  if (days === -1)
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-1, "day");
  const part = (date: Date) =>
    new Intl.DateTimeFormat("en", { year: "numeric", timeZone: clock.timeZone }).format(date);
  return new Intl.DateTimeFormat(locale, {
    ...(part(at) === part(clock.now) ? {} : { year: "2-digit" }),
    month: "short",
    day: "numeric",
    timeZone: clock.timeZone,
  }).format(at);
}

export interface RowGroup {
  /** Stable, for React and for the heading's id. */
  id: string;
  /** Null: no heading. */
  heading: Words | null;
  rows: EmailListItem[];
}

/** The days a due day may lie ahead and still be "this week" on the list. */
const WEEK_DAYS = 6;

function mineGroup(email: EmailListItem, clock: Clock): string {
  const due = email.mailState ? dueDate(email.mailState) : null;
  if (!due) return "undated";
  const days = daysFromToday(due, clock);
  if (days <= 0) return "today";
  return days <= WEEK_DAYS ? "week" : "ahead";
}

function dayGroup(email: EmailListItem, clock: Clock): string {
  const came = new Date(email.date);
  if (Number.isNaN(came.getTime())) return "before";
  const days = -daysFromToday(came, clock);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return days <= WEEK_DAYS ? "lastWeek" : "before";
}

const MINE_ORDER = ["today", "week", "ahead", "undated"];
const DAY_ORDER = ["today", "yesterday", "lastWeek", "before"];

/**
 * The list under small headings: what is mine by when it is due, the rest by the day it
 * came. A single group without a day needs no heading, and neither do those who are waited for.
 */
export function groupRows(
  view: MailStateView,
  rows: readonly EmailListItem[],
  clock: Clock,
): RowGroup[] {
  if (view === "waiting" || view === "later" || view === "unsorted") {
    return rows.length > 0 ? [{ id: view, heading: null, rows: [...rows] }] : [];
  }
  const mine = view === "mine";
  const groupOf = mine ? mineGroup : dayGroup;
  const groups = (mine ? MINE_ORDER : DAY_ORDER).flatMap((id): RowGroup[] => {
    const inside = rows.filter((row) => groupOf(row, clock) === id);
    return inside.length > 0 ? [{ id, heading: { key: `state.group.${id}` }, rows: inside }] : [];
  });
  if (mine && groups.length === 1 && groups[0].id === "undated") groups[0].heading = null;
  return groups;
}

/** Adverts, and parcels on their way, each in one line at the end of what is only to be seen. */
export function pileRows(rows: readonly EmailListItem[]): {
  rows: EmailListItem[];
  piles: { id: "parcels" | "ads"; rows: EmailListItem[] }[];
} {
  const pile = (id: "parcels" | "ads") => rows.filter((row) => row.mailState?.pile === id);
  const piles = (["parcels", "ads"] as const)
    .map((id) => ({ id, rows: pile(id) }))
    .filter((entry) => entry.rows.length > 1);
  const piled = new Set(piles.flatMap((entry) => entry.rows.map((row) => row.id)));
  return { rows: rows.filter((row) => !piled.has(row.id)), piles };
}

const FACES = ["#2f6b52", "#8a4b2d", "#5a4a86", "#8a3550", "#3f5573", "#7a5a1e", "#24618a"];

/** The same colour for the same sender, everywhere; white letters read on each at 5:1 and more. */
export function faceColour(name: string): string {
  let sum = 2166136261;
  for (const letter of name) sum = Math.imul(sum ^ (letter.codePointAt(0) ?? 0), 16777619) >>> 0;
  return FACES[(sum >>> 8) % FACES.length];
}
