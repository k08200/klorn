/**
 * Settings section registry (productization plan §1). One route per section
 * under `/settings/[section]`. Shared by the server route (static params) and
 * the client shell, so it stays free of client-only imports.
 *
 * Two navs share the routes:
 *  - the legacy flat list (`SETTINGS_SECTIONS`, its order is the nav order),
 *    shown while SHELL_V3 is off;
 *  - the SHELL_V3 grouped nav (shell-ia.md §6.1: You · Mail & AI · Workspace),
 *    which adds Profile & sign-in, Keyboard & app and Plan & usage and folds
 *    "Account & billing" into Profile and Plan.
 * Every id of both is a static route; a section that does not exist in the
 * current mode redirects (`sectionRedirect`) instead of rendering.
 */

export const SETTINGS_SECTIONS = [
  { id: "accounts", labelKey: "settings.nav.accounts" },
  { id: "lanes", labelKey: "settings.nav.lanes" },
  { id: "assistant", labelKey: "settings.nav.assistant" },
  { id: "notifications", labelKey: "settings.nav.notifications" },
  { id: "team", labelKey: "settings.nav.team" },
  { id: "integrations", labelKey: "settings.nav.integrations" },
  { id: "appearance", labelKey: "settings.nav.appearance" },
  { id: "account-billing", labelKey: "settings.nav.accountBilling" },
  { id: "data", labelKey: "settings.nav.data" },
] as const;

/** Sections that exist only under SHELL_V3. */
export const SETTINGS_V3_ONLY_SECTIONS = [
  { id: "profile", labelKey: "settings.nav.profile" },
  { id: "app", labelKey: "settings.nav.app" },
  { id: "plan", labelKey: "settings.nav.plan" },
] as const;

/** Every section route, either mode: the static params of `/settings/[section]`. */
export const ALL_SETTINGS_SECTIONS = [...SETTINGS_SECTIONS, ...SETTINGS_V3_ONLY_SECTIONS] as const;

export type SettingsSectionId = (typeof ALL_SETTINGS_SECTIONS)[number]["id"];

export const DEFAULT_SETTINGS_SECTION: SettingsSectionId = "accounts";

export interface SettingsGroup {
  id: "you" | "mailAi" | "workspace";
  labelKey: string;
  sections: readonly SettingsSectionId[];
}

/** The SHELL_V3 nav (shell-ia.md §6.1, wireframe W4), in display order. */
export const SETTINGS_V3_GROUPS: readonly SettingsGroup[] = [
  {
    id: "you",
    labelKey: "settings.group.you",
    sections: ["profile", "appearance", "notifications"],
  },
  {
    id: "mailAi",
    labelKey: "settings.group.mailAi",
    sections: ["accounts", "lanes", "assistant", "app"],
  },
  {
    id: "workspace",
    labelKey: "settings.group.workspace",
    sections: ["plan", "team", "integrations", "data"],
  },
];

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return ALL_SETTINGS_SECTIONS.some((section) => section.id === value);
}

export function settingsSectionHref(id: SettingsSectionId): string {
  return `/settings/${id}`;
}

export function sectionLabelKey(id: SettingsSectionId): string {
  return ALL_SETTINGS_SECTIONS.find((section) => section.id === id)?.labelKey ?? "";
}

/** The sections the nav offers in a mode, in nav order. */
export function settingsSectionsFor(v3: boolean): readonly SettingsSectionId[] {
  return v3
    ? SETTINGS_V3_GROUPS.flatMap((group) => group.sections)
    : SETTINGS_SECTIONS.map((section) => section.id);
}

/**
 * Where a section that does not exist in this mode lives instead, or null
 * when it renders as is. SHELL_V3 moves "Account & billing" (name, password)
 * to Profile & sign-in; with the flag off the three new ids fall back to the
 * legacy section holding their content, so a link never dead-ends.
 */
export function sectionRedirect(id: SettingsSectionId, v3: boolean): SettingsSectionId | null {
  if (v3) return id === "account-billing" ? "profile" : null;
  if (id === "profile" || id === "plan") return "account-billing";
  if (id === "app") return "notifications";
  return null;
}

/** `path` plus `location.search` / `location.hash`, each only when well-formed. */
export function withQueryAndFragment(path: string, search: string, hash: string): string {
  const query = search.startsWith("?") ? search : "";
  const fragment = hash.startsWith("#") ? hash : "";
  return `${path}${query}${fragment}`;
}

/** The list of the pages on a phone; elsewhere it forwards to the first section. */
export const SETTINGS_INDEX = "/settings";

/**
 * Where `/settings` forwards to: the first section, carrying the query and
 * fragment along so OAuth callbacks (`?google=…`, `?inbox=…`), stored
 * notification links and pre-split `#anchor` links keep working. Takes
 * `location.search` / `location.hash`; anything not shaped like them is
 * dropped rather than appended to the path.
 */
export function settingsIndexTarget(search: string, hash: string): string {
  return withQueryAndFragment(settingsSectionHref(DEFAULT_SETTINGS_SECTION), search, hash);
}

/** Element ids of the two blocks inside Plan & usage. */
export const PLAN_BILLING_ANCHOR = "billing";
export const PLAN_USAGE_ANCHOR = "usage";

/**
 * `/billing` and `/usage` under SHELL_V3: both live in Settings → Plan & usage.
 * The query is kept whole — a checkout return (`?checkout=done`, Paddle's
 * `_ptxn`, `?success=`) must reach the billing view that now handles it — and
 * `/usage` without a fragment of its own lands on the usage block.
 */
export function planRouteTarget(from: "billing" | "usage", search: string, hash: string): string {
  const fragment = hash.startsWith("#") ? hash : from === "usage" ? `#${PLAN_USAGE_ANCHOR}` : "";
  return withQueryAndFragment(settingsSectionHref("plan"), search, fragment);
}

/**
 * `/settings#<anchor>` targets from before the split, mapped to the section
 * that now holds the element. The keys are the element ids the single page
 * exposed (they are unchanged, so the fragment still scrolls to the control)
 * plus each section's own id.
 */
const LEGACY_ANCHOR_SECTION: ReadonlyMap<string, SettingsSectionId> = new Map<
  string,
  SettingsSectionId
>([
  ...SETTINGS_SECTIONS.map((section) => [section.id, section.id] as const),
  ["profile-name", "account-billing"],
  ["current-pw", "account-billing"],
  ["new-pw", "account-billing"],
  ["set-pw", "account-billing"],
  ["profile-lang", "appearance"],
  ["profile-tz", "appearance"],
  ["reply-tone", "assistant"],
  ["auto-guideline", "assistant"],
  ["agent-interval", "assistant"],
  ["notification-language", "notifications"],
  ["briefing-time", "notifications"],
  ["quiet-hours-start", "notifications"],
  ["quiet-hours-end", "notifications"],
]);

/**
 * A Map, not an object: `#constructor` must not resolve to a prototype member.
 * Under SHELL_V3 the answer follows `sectionRedirect` (name and password live
 * in Profile & sign-in).
 */
export function legacyAnchorSection(anchor: string, v3 = false): SettingsSectionId | null {
  const section = LEGACY_ANCHOR_SECTION.get(anchor) ?? null;
  if (!section) return null;
  return sectionRedirect(section, v3) ?? section;
}

export interface SearchableSection {
  id: SettingsSectionId;
  /** The translated section name. */
  label: string;
  /** Translated words for what the section holds ("password, sign in"). */
  keywords: string;
}

/**
 * Settings search (shell-ia.md §6.1): a section matches when every word of the
 * query appears in its label or keyword list. Case- and accent-insensitive; an
 * empty query matches every section.
 */
export function matchSettingsSections(
  query: string,
  sections: readonly SearchableSection[],
): SettingsSectionId[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return sections.map((section) => section.id);
  return sections
    .filter((section) => {
      const haystack = fold(`${section.label} ${section.keywords}`);
      return words.every((word) => haystack.includes(word));
    })
    .map((section) => section.id);
}

function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}
