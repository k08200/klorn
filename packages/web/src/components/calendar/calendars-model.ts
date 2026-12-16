/**
 * Calendar v2 (CALENDAR_V2): the rail's Calendars list and the event → calendar
 * mapping behind per-calendar colours and show/hide (calendar.md §4, §5.1).
 * Import-free (types only), pinned by the api package's vitest.
 *
 * Vocabulary (docs/product-vocabulary.md): a group is an ACCOUNT, titled by its
 * address — "inbox" is never a screen and lanes never colour events.
 */

import type { CalendarAccountCalendars, CalendarListResponse, CalendarRef } from "@klorn/contract";

/** The flags this screen reads from /api/auth/me (server-driven, cohort-aware). */
export interface CalendarClientFlags {
  calendarV2: boolean;
  schedulingPanel: boolean;
}

/**
 * Read the calendar flags off the /me user. Takes `unknown` so it works with
 * any shape of the auth user type (the fields are added by the API, and the
 * web type does not have to know them): anything but `true` is off.
 */
export function calendarFlagsOf(user: unknown): CalendarClientFlags {
  const u = (user ?? {}) as { calendarV2?: unknown; schedulingPanel?: unknown };
  return { calendarV2: u.calendarV2 === true, schedulingPanel: u.schedulingPanel === true };
}

/** The fields of an event row this model reads. */
export interface EventCalendarFields {
  sourceAccountId?: string | null;
  /** CalendarEvent.calendarId: the provider's calendar ("primary" = the account's own). */
  calendarId?: string | null;
  color?: string | null;
}

export const PRIMARY = "primary";

/** One key per calendar: `<account>:<calendarId>`. The account's own calendar is `<account>:primary`. */
export function refKey(ref: CalendarRef): string {
  return `${ref.account}:${ref.calendarId}`;
}

/** The key of a whole account (used when its calendars are not listed). */
export function accountKey(account: string): string {
  return `${account}:*`;
}

/** The calendar an event row belongs to. A row that does not know its calendar is in the account's own. */
export function eventCalendarKey(event: EventCalendarFields): string {
  return `${event.sourceAccountId ?? PRIMARY}:${event.calendarId ?? PRIMARY}`;
}

export interface RailCalendar {
  key: string;
  ref: CalendarRef | null;
  name: string;
  color: string | null;
  writable: boolean;
  primary: boolean;
}

export interface RailAccount {
  account: string;
  /** The account address; the provider name when it has none. */
  label: string;
  provider: string;
  readOnlyReason: CalendarAccountCalendars["readOnlyReason"];
  calendars: RailCalendar[];
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A colour safe to put in a style attribute; null for anything else (provider data is untrusted). */
export function safeColor(color: string | null | undefined): string | null {
  return color && HEX.test(color) ? color : null;
}

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  GOOGLE: "Google",
  OUTLOOK: "Outlook",
  ICLOUD: "iCloud",
  NAVER: "Naver",
  DEVICE: "Device",
};

export function providerName(provider: string): string {
  return PROVIDER_NAMES[provider.toUpperCase()] ?? provider;
}

/**
 * Group the calendar list for the rail. An account whose calendars were not
 * listed (a read-only linked account, unless `?include=readonly`) still gets
 * one row standing for all of it, so its events can be shown or hidden.
 */
export function railAccounts(list: CalendarListResponse | null | undefined): RailAccount[] {
  if (!list) return [];
  return list.accounts.map((account) => {
    const calendars: RailCalendar[] = account.calendars.map((c) => ({
      key: refKey(c.ref),
      ref: c.ref,
      name: c.name,
      color: safeColor(c.color),
      writable: c.writable,
      primary: c.primary,
    }));
    if (calendars.length === 0) {
      calendars.push({
        key: accountKey(account.account),
        ref: null,
        name: account.email ?? providerName(account.provider),
        color: null,
        writable: false,
        primary: true,
      });
    }
    // The account's own calendar first, then by name.
    calendars.sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
    return {
      account: account.account,
      label: account.email ?? providerName(account.provider),
      provider: account.provider,
      readOnlyReason: account.readOnlyReason,
      calendars,
    };
  });
}

/** Every calendar the composer can save to, account by account. */
export function writableCalendars(
  accounts: readonly RailAccount[],
): Array<RailCalendar & { accountLabel: string }> {
  return accounts.flatMap((a) =>
    a.calendars.filter((c) => c.writable && c.ref).map((c) => ({ ...c, accountLabel: a.label })),
  );
}

/** True when the event's calendar (or its whole account) is hidden. */
export function isEventHidden(event: EventCalendarFields, hidden: ReadonlySet<string>): boolean {
  if (hidden.size === 0) return false;
  return (
    hidden.has(eventCalendarKey(event)) || hidden.has(accountKey(event.sourceAccountId ?? PRIMARY))
  );
}

/**
 * The colour an event is drawn with: its own (the provider's per-event or
 * per-calendar colour, as synced), else its calendar's from the list, else
 * null (the block falls back to the accent token).
 */
export function eventColor(
  event: EventCalendarFields,
  colorByKey: ReadonlyMap<string, string | null>,
): string | null {
  return (
    safeColor(event.color) ??
    colorByKey.get(eventCalendarKey(event)) ??
    colorByKey.get(accountKey(event.sourceAccountId ?? PRIMARY)) ??
    null
  );
}

export function colorMap(accounts: readonly RailAccount[]): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const a of accounts) for (const c of a.calendars) map.set(c.key, c.color);
  return map;
}

/** The account label an event shows (its SourceBadge text). */
export function eventAccountLabel(
  event: EventCalendarFields,
  accounts: readonly RailAccount[],
): string | null {
  const account = event.sourceAccountId ?? PRIMARY;
  return accounts.find((a) => a.account === account)?.label ?? null;
}

// ── Hidden calendars, persisted per device ───────────────────────────────

export const HIDDEN_STORAGE_KEY = "klorn.calendar.hidden";

export function parseHidden(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const value = JSON.parse(raw) as unknown;
    return new Set(
      Array.isArray(value)
        ? value.filter((v): v is string => typeof v === "string").slice(0, 200)
        : [],
    );
  } catch {
    return new Set();
  }
}

export function serializeHidden(hidden: ReadonlySet<string>): string {
  return JSON.stringify([...hidden].sort());
}

export function toggleHidden(hidden: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(hidden);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}
