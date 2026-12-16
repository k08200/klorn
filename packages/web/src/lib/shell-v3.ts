/**
 * The SHELL_V3 app shell (docs/design/redesign-2026-12/shell-ia.md §3, §5.1,
 * §8): Today · Mail · Calendar in the nav, the Assistant as a right panel
 * (Ctrl/⌘+J), the bell's For you / Activity tabs and the one number badge.
 *
 * Pure: no React, no DOM, so the api vitest suite can pin it (the web package
 * has no unit-test runner). The components live in components/shell-v3/.
 */

import type { InboxOption, NeedsYouAction } from "@klorn/contract";
import type { IconName } from "../components/icons/concepts";
import { ASSISTANT_CHAT, ASSISTANT_ROUTES, FILES_HOME, showFilesNav, TODAY_HOME } from "./home";

/** The `/api/auth/me` fields the shell reads. */
export interface ShellV3User {
  shellV3?: boolean;
  unifiedHome?: boolean;
  files?: boolean;
  role?: string;
}

/**
 * SHELL_V3 is on for this session. The server only reports it on top of
 * UNIFIED_HOME; both are checked so an older server or a stale cache never
 * shows the new shell over the pre-unified routes. Anything but an explicit
 * `true` (older API, signed out, still loading) is off.
 */
export function shellV3On(user: ShellV3User | null | undefined): boolean {
  return user?.shellV3 === true && user?.unifiedHome === true;
}

/** `GET /api/today/needs-you` — the one number and its list (shell S0, #1945). */
export const NEEDS_YOU_PATH = "/api/today/needs-you";

/** React Query key for the needs-you list; one cache for the nav, the tab bar and the bell. */
export const NEEDS_YOU_QUERY_KEY = ["shell", "needs-you"] as const;

/**
 * The badge text for `needsYouCount`: nothing at zero or unknown (a fake zero
 * is never shown), the number up to 99, then "99+".
 */
export function needsYouBadgeText(count: number | null | undefined): string {
  if (typeof count !== "number" || !Number.isFinite(count) || count <= 0) return "";
  return count > 99 ? "99+" : String(Math.floor(count));
}

const TITLE_BADGE = /^\(\d+\+?\)\s/;

/**
 * The browser tab's title with the needs-you count in front — `(4) Today —
 * Klorn` (shell-ia.md §5.1): how a web user with many tabs knows from another
 * tab. Idempotent: an earlier prefix is replaced, and a zero count removes it.
 */
export function titleWithNeedsYou(title: string, count: number | null | undefined): string {
  const bare = title.replace(TITLE_BADGE, "");
  const badge = needsYouBadgeText(count);
  return badge ? `(${badge}) ${bare}` : bare;
}

/**
 * The Assistant panel's width. 360px by default (shell-ia.md §5.1), resizable
 * with the SplitPane primitive and remembered as `klorn.split.assistant`.
 */
export const ASSISTANT_PANEL = {
  storageKey: "assistant",
  defaultSize: 360,
  min: 320,
  max: 560,
} as const;

/**
 * How the panel sits at a viewport width (shell-ia.md §5.1):
 * - `push` from 1200px: beside the content, which narrows (never covered);
 * - `overlay` from 600px: a sheet over the right edge of the content;
 * - `page` below 600px: the phone opens the Assistant as a full screen route.
 */
export type PanelMode = "push" | "overlay" | "page";

export const PANEL_PUSH_MIN_PX = 1200;
export const PHONE_MAX_PX = 600;

export function panelModeFor(viewportWidth: number): PanelMode {
  if (viewportWidth >= PANEL_PUSH_MIN_PX) return "push";
  if (viewportWidth >= PHONE_MAX_PX) return "overlay";
  return "page";
}

/** Media queries for the same steps, in rem as globals.css writes them. */
export const PANEL_PUSH_QUERY = "(width >= 75rem)";
export const PHONE_QUERY = "(width < 37.5rem)";

/** The phone's Assistant: the chat route, full screen (chat owns its content). */
export const ASSISTANT_PAGE = ASSISTANT_CHAT;

export interface ShellNavItem {
  href: string;
  labelKey: string;
  /** A concept from the icon vocabulary (components/icons). */
  icon: IconName;
  /** Routes that light this item up; defaults to its own href. */
  routes?: readonly string[];
  /** Carries the one number badge (needsYouCount). Only Today does. */
  needsYou?: true;
}

const TODAY_ITEM: ShellNavItem = {
  href: TODAY_HOME,
  labelKey: "nav.v2.today",
  icon: "today",
  needsYou: true,
};
const MAIL_ITEM: ShellNavItem = { href: "/email", labelKey: "nav.mail", icon: "mail" };
const CALENDAR_ITEM: ShellNavItem = {
  href: "/calendar",
  labelKey: "nav.calendar",
  icon: "calendar",
};
const FILES_ITEM: ShellNavItem = { href: FILES_HOME, labelKey: "nav.files", icon: "files" };
const ASSISTANT_TAB: ShellNavItem = {
  href: ASSISTANT_PAGE,
  labelKey: "nav.assistant",
  icon: "assistant",
  routes: ASSISTANT_ROUTES,
};

/**
 * The sidebar's and the rail's destinations: Today · Mail · Calendar, plus
 * Files once a drive source exists (FD-7). The Assistant is not a
 * destination on a wide screen: it is the panel (shell-ia.md §3.3).
 */
export function shellV3Nav(user: ShellV3User | null | undefined): ShellNavItem[] {
  // Appended, not `withFiles` (which slots Files in before a trailing
  // Assistant item the v3 nav no longer has).
  const nav = [TODAY_ITEM, MAIL_ITEM, CALENDAR_ITEM];
  return showFilesNav(user) ? [...nav, FILES_ITEM] : nav;
}

/**
 * The phone's bottom tabs: the same destinations plus Assistant, which opens
 * the chat full screen (there is no side to put a panel on). Files joins
 * before Assistant, so Assistant stays the last tab.
 */
export function shellV3Tabs(user: ShellV3User | null | undefined): ShellNavItem[] {
  return [...shellV3Nav(user), ASSISTANT_TAB];
}

export function isNavItemActive(pathname: string, item: ShellNavItem): boolean {
  return (item.routes ?? [item.href]).some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

/** The bell's two tabs (shell-ia.md §8.1). For you carries the badge; Activity never does. */
export type BellTab = "forYou" | "activity";
export const BELL_TABS: readonly BellTab[] = ["forYou", "activity"];

/**
 * Arrow-key movement across the bell's tablist (ARIA tabs pattern, automatic
 * activation): Left/Right wrap, Home/End jump. Null for any other key.
 */
export function bellTabForKey(current: BellTab, key: string): BellTab | null {
  const index = BELL_TABS.indexOf(current);
  const last = BELL_TABS.length - 1;
  switch (key) {
    case "ArrowRight":
      return BELL_TABS[index === last ? 0 : index + 1];
    case "ArrowLeft":
      return BELL_TABS[index === 0 ? last : index - 1];
    case "Home":
      return BELL_TABS[0];
    case "End":
      return BELL_TABS[last];
    default:
      return null;
  }
}

/** The i18n key of each needs-you row's one action (contract `NeedsYouAction`). */
export const NEEDS_YOU_ACTION_KEY: Record<NeedsYouAction, string> = {
  reply: "shellV3.needsYou.action.reply",
  open: "shellV3.needsYou.action.open",
  respond: "shellV3.needsYou.action.respond",
  setDeadline: "shellV3.needsYou.action.setDeadline",
  review: "shellV3.needsYou.action.review",
  reconnect: "shellV3.needsYou.action.reconnect",
  checkAccount: "shellV3.needsYou.action.checkAccount",
};

/**
 * An account's name everywhere the shell shows one: the user's own label
 * (MAIL_V3, "Work"), else the address, else the provider. The same rule the
 * needs-you rows follow on the server.
 */
export function accountName(inbox: Pick<InboxOption, "label" | "email" | "provider">): string {
  return inbox.label?.trim() || inbox.email || inbox.provider;
}

export interface AccountChipModel {
  /** Connected mail accounts. */
  count: number;
  /** The first account that needs sign-in again, named; null when none. */
  problem: string | null;
  /** Up to five account names for the chip's stacked initials, primary first. */
  names: string[];
}

/**
 * The sidebar's one-line account chip (shell-ia.md §3.3, D6): a count, and one
 * warning line only while an account needs the user. A status summary, never
 * a switcher (FD-2): it opens Settings → Accounts.
 */
export function accountChipModel(inboxes: readonly InboxOption[]): AccountChipModel {
  const problem = inboxes.find((inbox) => inbox.needsReconnect);
  return {
    count: inboxes.length,
    problem: problem ? accountName(problem) : null,
    names: inboxes.slice(0, 5).map(accountName),
  };
}

export const ACCOUNTS_SETTINGS_HREF = "/settings/accounts";
/**
 * Plan & usage (shell-ia.md §6.1). Linked through /billing, which forwards to
 * /settings/plan under SHELL_V3 once the settings track has landed, and is
 * the billing page itself until then.
 */
export const PLAN_USAGE_HREF = "/billing";

/**
 * The Assistant composer after a question is handed over (palette "Ask
 * Klorn: …", Today's ask box): the question, unless the user already typed a
 * draft — that is never overwritten.
 */
export function seededComposerInput(current: string, handed: string): string {
  const text = handed.trim();
  if (!text || current.trim()) return current;
  return text;
}
