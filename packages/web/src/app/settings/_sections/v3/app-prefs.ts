/**
 * Settings → Appearance (density) and Settings → Keyboard & app (shortcuts,
 * Quick Ask) — the pure half, pinned by the api vitest suite
 * (web-settings-v3.test.ts). No DOM at import.
 */

import {
  HOTKEYS,
  type HotkeyContext,
  type HotkeyDef,
  type HotkeyGroup,
  type HotkeyScope,
} from "../../../../lib/hotkeys";
import { DENSITY_STORAGE_KEY, isDensity } from "../../../../lib/platform-stamp";

// ─── Density ─────────────────────────────────────────────────────────────

/**
 * The Density row's choices (founder decision F2): Automatic follows the
 * platform default (compact on a wide fine-pointer window or in the desktop
 * shell, comfortable on touch), or the person pins Compact or Comfortable.
 */
export const DENSITY_CHOICES = ["auto", "compact", "comfortable"] as const;
export type DensityChoice = (typeof DENSITY_CHOICES)[number];

/** The stored `klorn.density` value as a row choice; anything else is Automatic. */
export function densityChoiceFromStored(stored: string | null): DensityChoice {
  return stored === "compact" || stored === "comfortable" ? stored : "auto";
}

/** What `setDensity` stores for a choice: null forgets it (Automatic). */
export function storedDensityFor(choice: DensityChoice): "compact" | "comfortable" | null {
  return choice === "auto" ? null : choice;
}

export { DENSITY_STORAGE_KEY, isDensity };

// ─── Quick Ask ───────────────────────────────────────────────────────────

/**
 * Quick Ask (README F3): a small window a global hotkey opens from any app —
 * Ctrl+Alt+K on Windows, ⌥⌘K on a Mac. ON by default; this is the off switch.
 * The preference lives on the device (the hotkey is registered by the desktop
 * shell of that device), in localStorage under this key, and every change is
 * announced as a `QUICK_ASK_EVENT` CustomEvent `{ enabled }` for the shell.
 */
export const QUICK_ASK_STORAGE_KEY = "klorn.quickAsk.enabled";
export const QUICK_ASK_EVENT = "klorn:quick-ask-pref";
/** HOTKEYS notation: Ctrl+Alt+K / ⌘⌥K. */
export const QUICK_ASK_HOTKEY = "mod+alt+k";

/** ON unless the person turned it off ("0"). Missing or unreadable = ON. */
export function quickAskEnabledFromStored(stored: string | null): boolean {
  return stored !== "0";
}

export function storedQuickAskFor(enabled: boolean): "1" | "0" {
  return enabled ? "1" : "0";
}

// ─── Shortcuts ───────────────────────────────────────────────────────────

const ALL_SCOPES: ReadonlySet<HotkeyScope> = new Set<HotkeyScope>([
  "global",
  "mail-list",
  "mail-detail",
  "mail-reader",
  "approvals",
]);

/** Group order in the list; the same order as the `?` sheet. */
export const SHORTCUT_GROUP_ORDER: readonly HotkeyGroup[] = [
  "general",
  "navigate",
  "triage",
  "lane",
  "select",
  "go",
];

export interface ShortcutRow {
  labelKey: string;
  keys: string[];
}

export interface ShortcutGroupRows {
  group: HotkeyGroup;
  rows: ShortcutRow[];
}

/**
 * Every shortcut that works for this person, wherever it applies — the `?`
 * sheet shows the current screen's, this lists them all. With
 * KEYBOARD_TRIAGE off only the always-on chords (⌘K, ⌘J, ⌘/) exist, so only
 * those are listed: the page never advertises a key that does nothing. So is
 * Forward while WEB_FORWARD_ENABLED is off: no mail shows its button then.
 * Entries that share a label (`?` and ⌘/ both open help) merge into one row.
 */
export function shortcutGroups(
  ctx: Pick<HotkeyContext, "triage" | "unifiedHome" | "states"> & { forward: boolean },
  table: readonly HotkeyDef[] = HOTKEYS,
): ShortcutGroupRows[] {
  const { forward, ...rest } = ctx;
  const full: HotkeyContext = { ...rest, scopes: ALL_SCOPES };
  const byGroup = new Map<HotkeyGroup, Map<string, string[]>>();
  for (const def of table) {
    if (!def.enabled(full) || (def.id === "mail.forward" && !forward)) continue;
    const rows = byGroup.get(def.group) ?? new Map<string, string[]>();
    const keys = rows.get(def.labelKey) ?? [];
    for (const key of def.keys) if (!keys.includes(key)) keys.push(key);
    rows.set(def.labelKey, keys);
    byGroup.set(def.group, rows);
  }
  return SHORTCUT_GROUP_ORDER.flatMap((group) => {
    const rows = byGroup.get(group);
    if (!rows || rows.size === 0) return [];
    return [{ group, rows: [...rows.entries()].map(([labelKey, keys]) => ({ labelKey, keys })) }];
  });
}
