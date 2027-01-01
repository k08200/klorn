/**
 * The tablet sidebar's sections (sidebar v2, shell-ia.md §5.1, 2026-12-21),
 * mirrored from the web's packages/web/src/lib/sidebar-v3.ts: the Me / Team
 * switch, the mail lanes, today's agenda, the connected accounts, the team's
 * members and the profile line. Settings reuses the profile and team parts on
 * phones (no sidebar there).
 *
 * Pure: no React, no DOM (sidebar-model.test.ts pins it).
 */
import type {
  EmailLaneCounts,
  InboxOption,
  LiveTier,
  OrgMemberWire,
  OrgRoleWire,
} from "@klorn/contract";
import type { CalendarEventWire } from "../api/wire";
import { safeMeetingHref } from "../platform/meeting-link";
import { VISIBLE_LANES } from "../router/routes";
import { meetingService } from "../screens/today/model";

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
 * show (no organization, the flag closed, still loading, a failed read).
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

// ── Today's agenda ───────────────────────────────────────────────────────

export type SidebarEventInput = Pick<
  CalendarEventWire,
  "id" | "title" | "startTime" | "endTime" | "allDay" | "color" | "meetingLink"
>;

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
  /** Join is offered now: running, or starting within SIDEBAR_JOIN_WINDOW_MIN. */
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
export function safeColor(color: string | null | undefined): string | null {
  return typeof color === "string" && /^#[0-9a-f]{3,8}$/i.test(color) ? color : null;
}

/**
 * Today's timed events that have not ended, soonest first, at most `max`
 * rows. `events` are already today's (Today's own calendar read).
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
    const provider = meetingService(href);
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
  /** The user's own name for it, else the address, else the provider. */
  name: string;
  inbox: InboxOption;
  health: SidebarAccountHealth;
}

/** The account's name: the user's label, else the address, else the provider. */
export function accountName(inbox: Pick<InboxOption, "label" | "email" | "provider">): string {
  return inbox.label?.trim() || inbox.email || inbox.provider;
}

/** The accounts row's open / closed choice, on this device. */
export const SIDEBAR_ACCOUNTS_STORAGE_KEY = "klorn.sidebar.accounts";
/** At most this many marks on the closed row. */
export const SIDEBAR_ACCOUNT_MARKS_MAX = 3;

/**
 * The connected accounts, as a status list — never a switcher (FD-2). The
 * primary row without a Google grant is no source and is dropped (the
 * Accounts screen's connectedInboxes rule).
 */
export function sidebarAccounts(
  inboxes: readonly InboxOption[],
  state: { googleConnected: boolean | undefined; primarySyncing: boolean },
): SidebarAccountRow[] {
  return inboxes
    .filter((inbox) => inbox.kind !== "primary" || state.googleConnected !== false)
    .map(
      (inbox, index): SidebarAccountRow => ({
        key: inbox.id ?? `primary-${index}`,
        name: accountName(inbox),
        inbox,
        health: inbox.needsReconnect
          ? "reconnect"
          : inbox.kind === "primary" && state.primarySyncing
            ? "syncing"
            : "synced",
      }),
    );
}

export interface SidebarAccountsSummary {
  /** The worst state among them: needs sign-in, then syncing, then synced. */
  health: SidebarAccountHealth;
  /** The one account the row is about; null when it is about several. */
  name: string | null;
  /** One account per service, so the same mark is not drawn twice. */
  marks: SidebarAccountRow[];
}

/** What the closed accounts row says, or null with no account (the web's rule). */
export function accountsSummary(
  accounts: readonly SidebarAccountRow[],
): SidebarAccountsSummary | null {
  const broken = accounts.filter((a) => a.health === "reconnect");
  const about = broken.length > 0 ? broken : accounts;
  const [first] = about;
  if (!first) return null;
  return {
    health:
      broken.length > 0
        ? "reconnect"
        : accounts.some((a) => a.health === "syncing")
          ? "syncing"
          : "synced",
    name: about.length === 1 ? first.name : null,
    marks: about
      .filter((a, i) => about.findIndex((b) => b.inbox.provider === a.inbox.provider) === i)
      .slice(0, SIDEBAR_ACCOUNT_MARKS_MAX),
  };
}

// ── Team ─────────────────────────────────────────────────────────────────

export type SidebarMemberInput = Pick<
  OrgMemberWire,
  "membershipId" | "name" | "email" | "role" | "sharesFreeBusy" | "isYou"
>;

/** You first, then the owner, then by name (else address). */
export function orderMembers<M extends SidebarMemberInput>(members: readonly M[]): M[] {
  const label = (m: M) => (m.name?.trim() || m.email).toLocaleLowerCase();
  return [...members].sort(
    (a, b) =>
      Number(b.isYou) - Number(a.isYou) ||
      Number(b.role === "OWNER") - Number(a.role === "OWNER") ||
      label(a).localeCompare(label(b)),
  );
}

/** At most this many member rows; the rest are one "N more" line. */
export const SIDEBAR_MEMBERS_MAX = 5;
/** Teammates' initials stacked beside the profile name, at most this many. */
export const PROFILE_STACK_MAX = 3;

export function sidebarMembers<M extends SidebarMemberInput>(
  members: readonly M[],
  max = SIDEBAR_MEMBERS_MAX,
): { rows: M[]; more: number } {
  const ordered = orderMembers(members);
  const rows = ordered.slice(0, max);
  return { rows, more: ordered.length - rows.length };
}

/** The teammates (you left out) whose initials stack beside the profile name. */
export function teammateStack<M extends SidebarMemberInput>(
  members: readonly M[] | null | undefined,
  max = PROFILE_STACK_MAX,
): { shown: M[]; total: number } {
  const others = orderMembers(members ?? []).filter((m) => !m.isYou);
  return { shown: others.slice(0, max), total: others.length };
}

/**
 * The org card's second line: seats when the team pays for them, else the
 * head count once the members are known, else nothing.
 */
export type OrgCaption =
  | { kind: "seats"; used: number; total: number }
  | { kind: "members"; count: number }
  | null;

export function orgCaption(
  seats: { purchased: number; used: number },
  memberCount: number | null,
): OrgCaption {
  if (seats.purchased > 0) return { kind: "seats", used: seats.used, total: seats.purchased };
  return memberCount === null ? null : { kind: "members", count: memberCount };
}

// ── Profile ──────────────────────────────────────────────────────────────

/**
 * The line under the user's name: their role in the organization when they
 * have one ("Owner · Acme"), else their plan ("Pro plan"). Never the address
 * alone — it heads the menu.
 */
const PLAN_TIERS = ["FREE", "PRO", "MAX", "TEAM", "ENTERPRISE"] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export type ProfileSubtitle =
  | { kind: "org"; role: OrgRoleWire; orgName: string }
  | { kind: "plan"; tier: PlanTier };

function isPlanTier(value: string): value is PlanTier {
  return (PLAN_TIERS as readonly string[]).includes(value);
}

export function profileSubtitle(
  user: { plan?: string | null; effectiveTier?: string | null },
  org: { name: string; role: OrgRoleWire } | null,
): ProfileSubtitle {
  if (org) return { kind: "org", role: org.role, orgName: org.name };
  const raw = (user.effectiveTier ?? user.plan ?? "FREE").toUpperCase();
  return { kind: "plan", tier: isPlanTier(raw) ? raw : "FREE" };
}
