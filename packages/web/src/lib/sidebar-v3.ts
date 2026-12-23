/**
 * The SHELL_V3 sidebar's sections (shell-ia.md §5.1, sidebar v2, 2026-12-21):
 * the Me / Team switch, the mail lanes, today's agenda, the connected
 * accounts, the team's members and the profile line at the foot.
 *
 * Pure: no React, no DOM, so the api vitest suite can pin it (the web package
 * has no unit-test runner). The components live in components/shell-v3/.
 */

import type { EmailLaneCounts, InboxOption, LiveTier } from "@klorn/contract";
import { knownMeetingProvider } from "../app/calendar/agenda-model";
import { isFirstSync } from "./connected-accounts";
import { safeMeetingHref } from "./meeting-link";
import { accountName } from "./shell-v3";

// ── Me / Team ────────────────────────────────────────────────────────────

/**
 * What the sidebar's lower half shows. `team` exists only for a member of an
 * organization (Klorn Teams, TEAMS_ENABLED); everyone else has `me` alone and
 * sees no switch.
 */
export type SidebarScope = "me" | "team";
export const SIDEBAR_SCOPES: readonly SidebarScope[] = ["me", "team"];
export const SIDEBAR_SCOPE_STORAGE_KEY = "klorn.sidebar.scope";

/**
 * The scope to show: the stored one, but `me` whenever there is no team to
 * show (no organization, the flag closed, still loading). A stored `team` is
 * kept for when the organization answers.
 */
export function effectiveScope(stored: unknown, hasTeam: boolean): SidebarScope {
  return hasTeam && stored === "team" ? "team" : "me";
}

/** Arrow-key movement across the switch (ARIA tabs, automatic activation). */
export function scopeForKey(current: SidebarScope, key: string): SidebarScope | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowLeft":
      return current === "me" ? "team" : "me";
    case "Home":
      return "me";
    case "End":
      return "team";
    default:
      return null;
  }
}

// ── Mail lanes ───────────────────────────────────────────────────────────

/**
 * The lanes the sidebar lists, in the order Mail does. SILENT is recorded,
 * never rendered (docs/product-vocabulary.md), so it is not a row here; there
 * is no sixth lane.
 */
// lane-subset: SILENT is recorded, never rendered, so the sidebar lists only the four visible lanes.
export const SIDEBAR_LANES = [
  "PUSH",
  "MEETING",
  "QUEUE",
  "INFO",
] as const satisfies readonly LiveTier[];

export interface SidebarLaneRow {
  lane: (typeof SIDEBAR_LANES)[number];
  /** Mail in the lane: the figure Mail's own lane control shows (v2 and v3). */
  total: number;
  unread: number;
  /** Share of the listed lanes' mail, 0–100, for the stacked bar. */
  share: number;
}

/** The lane rows, or null while the counts are unknown (never a fake zero). */
export function sidebarLanes(counts: EmailLaneCounts | null | undefined): SidebarLaneRow[] | null {
  if (!counts) return null;
  const rows = SIDEBAR_LANES.map((lane) => {
    const count = counts[lane];
    const total = Math.max(0, Math.floor(count?.total ?? 0));
    const unread = Math.max(0, Math.floor(count?.unread ?? 0));
    return { lane, total, unread, share: 0 };
  });
  const sum = rows.reduce((all, row) => all + row.total, 0);
  if (sum === 0) return rows;
  return rows.map((row) => ({ ...row, share: (row.total / sum) * 100 }));
}

// ── Today's agenda ───────────────────────────────────────────────────────

/** The fields of `GET /api/calendar`'s rows the agenda reads. */
export interface SidebarEventInput {
  id: string;
  title: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  color?: string | null;
  meetingLink?: string | null;
}

export interface SidebarAgendaRow {
  id: string;
  title: string;
  start: Date;
  /** Length in whole minutes; 0 for an event with no usable end. */
  minutes: number;
  /** Running now (started, not yet ended). */
  now: boolean;
  color: string | null;
  /** A known meeting service ("Zoom", "Google Meet"), else null. */
  provider: string | null;
  /** The join link, only on a known meeting service and a safe https URL. */
  joinHref: string | null;
  /**
   * Join is offered now: the meeting is running or starts within
   * SIDEBAR_JOIN_WINDOW_MIN (Calendar's Up next rule, calendar.md §7).
   * Later meetings name their service and leave the row its width.
   */
  joinable: boolean;
}

export interface SidebarAgenda {
  rows: SidebarAgendaRow[];
  /** Timed events still to come beyond the rows shown. */
  more: number;
  /** Timed events on today in all, past ones included. */
  timedToday: number;
  allDay: number;
}

export const SIDEBAR_AGENDA_MAX = 3;
export const SIDEBAR_JOIN_WINDOW_MIN = 10;

/** A colour the agenda may paint with: a hex value only, never arbitrary CSS. */
function safeColor(color: string | null | undefined): string | null {
  return typeof color === "string" && /^#[0-9a-f]{3,8}$/i.test(color) ? color : null;
}

/**
 * Today's timed events that have not ended, soonest first, at most `max`
 * rows. `events` are already today's (use-today-data's eventsOnToday).
 */
export function sidebarAgenda(
  events: readonly SidebarEventInput[],
  now: Date,
  max = SIDEBAR_AGENDA_MAX,
): SidebarAgenda {
  const nowMs = now.getTime();
  let allDay = 0;
  const timed: { row: SidebarAgendaRow; endMs: number }[] = [];
  for (const event of events) {
    if (event.allDay) {
      allDay += 1;
      continue;
    }
    const start = new Date(event.startTime);
    const startMs = start.getTime();
    if (Number.isNaN(startMs)) continue;
    const rawEnd = new Date(event.endTime).getTime();
    const endMs = Number.isNaN(rawEnd) || rawEnd < startMs ? startMs : rawEnd;
    const href = safeMeetingHref(event.meetingLink);
    const provider = knownMeetingProvider(href);
    const running = startMs <= nowMs && nowMs < endMs;
    timed.push({
      endMs,
      row: {
        id: event.id,
        title: event.title,
        start,
        minutes: Math.round((endMs - startMs) / 60_000),
        now: running,
        color: safeColor(event.color),
        provider,
        joinHref: provider ? href : null,
        joinable:
          provider !== null &&
          (running || (startMs >= nowMs && startMs - nowMs <= SIDEBAR_JOIN_WINDOW_MIN * 60_000)),
      },
    });
  }
  // Still to come: not ended yet. A zero-length event counts until its start.
  const upcoming = timed
    .filter(({ row, endMs }) => endMs > nowMs || row.start.getTime() >= nowMs)
    .sort((a, b) => a.row.start.getTime() - b.row.start.getTime())
    .map(({ row }) => row);
  return {
    rows: upcoming.slice(0, max),
    more: Math.max(0, upcoming.length - max),
    timedToday: timed.length,
    allDay,
  };
}

/** A length as i18n parts: minutes under an hour, else hours and minutes. */
export type DurationParts =
  | { kind: "minutes"; minutes: number }
  | { kind: "hours"; hours: number; minutes: number };

export function durationParts(minutes: number): DurationParts | null {
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes < 60) return { kind: "minutes", minutes };
  return { kind: "hours", hours: Math.floor(minutes / 60), minutes: minutes % 60 };
}

// ── Accounts ─────────────────────────────────────────────────────────────

export type SidebarAccountHealth = "synced" | "syncing" | "reconnect";

export interface SidebarAccountRow {
  key: string;
  /** The user's own name for it, else the address, else the provider (Account name). */
  name: string;
  provider: string;
  health: SidebarAccountHealth;
}

/**
 * The connected accounts, primary first, the way the legacy Accounts group
 * reads them (lib/connected-accounts.ts): a primary row without a Google grant
 * is no source and is dropped. A status list, never a switcher (FD-2).
 */
export function sidebarAccounts(
  inboxes: readonly InboxOption[],
  state: { googleConnected: boolean | null; primarySyncing: boolean },
): SidebarAccountRow[] {
  const firstSync = isFirstSync(inboxes, state.primarySyncing);
  return inboxes
    .filter((inbox) => inbox.kind !== "primary" || state.googleConnected !== false)
    .map((inbox, index) => ({
      key: inbox.id ?? `primary-${index}`,
      name: accountName(inbox),
      provider: inbox.provider,
      health: inbox.needsReconnect
        ? "reconnect"
        : inbox.kind === "primary" && firstSync
          ? "syncing"
          : "synced",
    }));
}

/** At most this many account rows; the rest are one "+N" line. */
export const SIDEBAR_ACCOUNTS_MAX = 4;

// ── Team ─────────────────────────────────────────────────────────────────

/** The `GET /api/orgs/current/members` fields the sidebar reads. */
export interface SidebarMemberInput {
  membershipId: string;
  name: string | null;
  email: string;
  role: "OWNER" | "MEMBER";
  sharesFreeBusy: boolean;
  isYou: boolean;
}

/** You first, then the owner, then by name. */
export function orderMembers<M extends SidebarMemberInput>(members: readonly M[]): M[] {
  const label = (m: M) => (m.name?.trim() || m.email).toLocaleLowerCase();
  return [...members].sort(
    (a, b) =>
      Number(b.isYou) - Number(a.isYou) ||
      Number(b.role === "OWNER") - Number(a.role === "OWNER") ||
      label(a).localeCompare(label(b)),
  );
}

/** At most this many member rows; the rest are one "+N" line. */
export const SIDEBAR_MEMBERS_MAX = 5;

/** Up to two initials from a name, else from the address. */
export function initialsOf(name: string | null | undefined, email: string): string {
  const source = name?.trim() || email;
  return source
    .split(/[\s@._-]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

// ── Profile ──────────────────────────────────────────────────────────────

/**
 * The line under the user's name at the foot: their role in the organization
 * when they have one, else their plan. Never the address alone — it is in the
 * menu, and a name over its own address says nothing new.
 */
const PLAN_TIERS = ["FREE", "PRO", "TEAM", "ENTERPRISE"] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export type ProfileSubtitle =
  | { kind: "org"; role: "OWNER" | "MEMBER"; orgName: string }
  | { kind: "plan"; tier: PlanTier };

function isPlanTier(value: string): value is PlanTier {
  return (PLAN_TIERS as readonly string[]).includes(value);
}

export function profileSubtitle(
  user: { plan?: string | null; effectiveTier?: string | null },
  org: { name: string; role: "OWNER" | "MEMBER" } | null,
): ProfileSubtitle {
  if (org) return { kind: "org", role: org.role, orgName: org.name };
  const raw = (user.effectiveTier ?? user.plan ?? "FREE").toUpperCase();
  return { kind: "plan", tier: isPlanTier(raw) ? raw : "FREE" };
}
