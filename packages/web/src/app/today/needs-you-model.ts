/**
 * Today v3 (shell-ia.md §4, §11 S2; behind SHELL_V3) — the pure half of the
 * "Needs you" list and the Brief: which rows show, what each row's one action
 * says and does, which state the block is in, and the header line. No React
 * and no DOM, so the api vitest suite pins it
 * (packages/api/src/__tests__/web-today-needs-you-model.test.ts).
 *
 * "Needs you" is a view, not a lane: the list and its count come from the
 * server (`GET /api/today/needs-you`) and the client never recounts them.
 */

import type { NeedsYouAction, NeedsYouItem, NeedsYouKind, NeedsYouResponse } from "@klorn/contract";

/** Rows shown before "N more" (shell-ia.md §4.2: at most 7, the rest expand in place). */
export const NEEDS_YOU_VISIBLE_ROWS = 7;

/** The Full brief route (shell-ia.md §3.2) that replaces /assistant/briefing under SHELL_V3. */
export const FULL_BRIEF_HREF = "/today/brief";
/** The All approvals list: kept as a route, no longer a nav item (shell-ia.md §3.2). */
export const ALL_APPROVALS_HREF = "/assistant/approvals";
/** Where a briefing that is off gets switched on. */
export const BRIEFING_SETTINGS_HREF = "/settings/notifications";

/**
 * SHELL_V3 for this user: the server flag `user.shellV3`, meaningful only on
 * top of UNIFIED_HOME (shell-ia.md §11). Takes `unknown` so it reads the
 * field whether or not the shared auth `User` type declares it yet.
 */
export function todayShellV3(user: unknown): boolean {
  if (!user || typeof user !== "object") return false;
  const flags = user as { unifiedHome?: unknown; shellV3?: unknown };
  return flags.unifiedHome === true && flags.shellV3 === true;
}

/** The label key of a row's one primary action. */
export function actionLabelKey(action: NeedsYouAction): string {
  return `today.needsYou.action.${action}`;
}

/**
 * What a row's primary action does. `review` never approves: it opens the
 * proposal (the draft, the facts) on Today, and only the card inside offers
 * Approve — a send is a deterministic-floor action and is looked at first
 * (shell-ia.md §4.2). Everything else follows the server's in-app link.
 */
export type RowIntent = { kind: "review"; actionId: string } | { kind: "link"; href: string };

export function rowIntent(item: Pick<NeedsYouItem, "kind" | "sourceId" | "href">): RowIntent {
  if (item.kind === "approval") return { kind: "review", actionId: item.sourceId };
  return { kind: "link", href: safeHref(item.href) };
}

/**
 * Only in-app paths are followed. The server builds every href itself, but a
 * row is a link the user clicks, so anything that is not a plain path (a
 * scheme, a protocol-relative `//host`) falls back to Today.
 */
export function safeHref(href: string): string {
  if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) return "/today";
  if (href.includes("\\")) return "/today";
  return href;
}

/**
 * The row's left rail. PUSH and MEETING mail keep their lane's colour; every
 * non-lane item (a reply deadline, an approval, an account) gets the neutral
 * bar — Needs you is not a 6th lane and gives nothing lane colours of its own
 * (shell-ia.md §3.4, wire W1).
 */
export function railClass(kind: NeedsYouKind): string {
  switch (kind) {
    case "pushMail":
      return "w-0.5 bg-tier-push-ink";
    case "meeting":
      return "w-0.5 bg-tier-meeting-ink";
    default:
      return "w-0.5 bg-ink-3";
  }
}

/** The muted word before the title: what kind of thing the row is. */
export function kindLabelKey(kind: NeedsYouKind): string {
  return `today.needsYou.kind.${kind}`;
}

/**
 * The account label shows only when there is more than one account to tell
 * apart; with one account it would repeat the same word on every row. The
 * server's label (a user-chosen name, else the address) is used as given.
 */
export function rowAccountLabel(
  item: Pick<NeedsYouItem, "inboxLabel">,
  accountCount: number,
): string | null {
  if (accountCount < 2) return null;
  const label = item.inboxLabel?.trim();
  return label ? label : null;
}

/** The first rows, and how many wait behind "N more" (0 when expanded or none). */
export function visibleRows<T>(
  items: readonly T[],
  expanded: boolean,
  limit: number = NEEDS_YOU_VISIBLE_ROWS,
): { shown: readonly T[]; more: number } {
  if (expanded || items.length <= limit) return { shown: items, more: 0 };
  return { shown: items.slice(0, limit), more: items.length - limit };
}

/**
 * Which face the block shows. `first-run` is an account whose first sync is
 * still running with nothing sorted yet: the block says Klorn is sorting
 * rather than "Nothing needs you" — the zero is not true yet (§4.4).
 */
export type NeedsYouState = "loading" | "failed" | "sorting" | "empty" | "list";

export function needsYouState(input: {
  loading: boolean;
  failed: boolean;
  syncing: boolean;
  data: Pick<NeedsYouResponse, "items"> | null;
}): NeedsYouState {
  if (input.data && input.data.items.length > 0) return "list";
  if (input.loading) return "loading";
  if (input.failed || !input.data) return "failed";
  return input.syncing ? "sorting" : "empty";
}

/**
 * The header's "need you" part: the server's count, or nothing while it is
 * unknown. A list that is incomplete (a source failed) is a lower bound, so
 * the count says so instead of passing as exact.
 */
export function needYouPhrase(
  data: Pick<NeedsYouResponse, "needsYouCount" | "incomplete"> | null,
): { key: string; count: string } | null {
  if (!data) return null;
  const count = Math.max(0, Math.trunc(data.needsYouCount));
  if (data.incomplete.length > 0) {
    return { key: "today.v3.header.needYouAtLeast", count: String(count) };
  }
  if (count === 0) return { key: "today.v3.header.nothing", count: "0" };
  return {
    key: count === 1 ? "today.v3.header.needYouOne" : "today.v3.header.needYouMany",
    count: String(count),
  };
}

/** The ids of approval rows in the list: the review sheet only opens on these. */
export function approvalIds(items: readonly Pick<NeedsYouItem, "kind" | "sourceId">[]): string[] {
  return items.filter((item) => item.kind === "approval").map((item) => item.sourceId);
}

/**
 * The Brief paragraph's link: "Full brief" once a briefing exists or one is
 * scheduled, else where to switch briefings on. Never an empty box.
 */
export function briefLink(input: { hasPreview: boolean; scheduled: boolean }): {
  href: string;
  labelKey: string;
} {
  return input.hasPreview || input.scheduled
    ? { href: FULL_BRIEF_HREF, labelKey: "today.v3.brief.full" }
    : { href: BRIEFING_SETTINGS_HREF, labelKey: "today.briefing.setUp" };
}

/**
 * Where the old Briefing page goes under SHELL_V3: the Full brief on Today,
 * with the query and hash kept (deep links from the briefing push and mail).
 * Null when the flag is off and the old page stays.
 */
export function briefingRedirect(v3: boolean, search: string, hash: string): string | null {
  if (!v3) return null;
  const query = search && search !== "?" ? (search.startsWith("?") ? search : `?${search}`) : "";
  const fragment = hash && hash !== "#" ? (hash.startsWith("#") ? hash : `#${hash}`) : "";
  return `${FULL_BRIEF_HREF}${query}${fragment}`;
}
