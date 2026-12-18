/**
 * Hardware-keyboard shortcuts (stage 4: iPad, Galaxy Fold / Tab with a
 * keyboard). Every shortcut takes the platform modifier — ⌘ on Apple, Ctrl
 * elsewhere — or is Escape, so no single character key acts on its own
 * (WCAG 2.1.4 Character Key Shortcuts) and typing is never taken over.
 *
 * Pure: `shortcutOf` maps a key event to a shortcut, the app/Shortcuts.tsx
 * listener acts on it, and SHORTCUT_GROUPS is the list the help sheet shows.
 */

export type Shortcut =
  | "tab:today"
  | "tab:mail"
  | "tab:calendar"
  | "tab:files"
  | "tab:assistant"
  | "compose"
  | "search"
  | "help"
  | "mail:next"
  | "mail:prev"
  | "mail:done"
  | "mail:lane"
  | "mail:close";

export interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  /** An IME (Korean, Japanese, Chinese) is mid-composition: the key is the IME's. */
  isComposing?: boolean;
  /** Whether focus is in a text field — Escape there belongs to the field. */
  editable?: boolean;
}

const MOD_KEYS: Record<string, Shortcut> = {
  "1": "tab:today",
  "2": "tab:mail",
  "3": "tab:calendar",
  "4": "tab:files",
  "5": "tab:assistant",
  n: "compose",
  f: "search",
  k: "search",
  "/": "help",
  arrowdown: "mail:next",
  arrowup: "mail:prev",
  backspace: "mail:done",
  l: "mail:lane",
};

/** The shortcut this key press means, or null. `apple` picks ⌘ over Ctrl. */
export function shortcutOf(e: KeyLike, apple: boolean): Shortcut | null {
  if (e.isComposing || e.altKey) return null;
  const key = e.key.toLowerCase();
  const mod = apple ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod) {
    if (key === "escape" && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.editable) {
      return "mail:close";
    }
    return null;
  }
  // ⌘? on layouts where / needs Shift.
  if (e.shiftKey) return key === "?" ? "help" : null;
  const shortcut = MOD_KEYS[key];
  if (!shortcut) return null;
  // ⌘⌫ / ⌘↑ / ⌘↓ / ⌘L inside a text field are the field's own editing keys.
  if (e.editable && shortcut.startsWith("mail:")) return null;
  return shortcut;
}

/** Whether ⌘ (not Ctrl) is the modifier on this device. */
export function appleKeyboard(
  platform: "ios" | "android" | "web",
  nav?: { platform?: string; userAgent?: string },
): boolean {
  if (platform === "ios") return true;
  if (platform === "android") return false;
  const hint = `${nav?.platform ?? ""} ${nav?.userAgent ?? ""}`;
  return /Mac|iPhone|iPad|iPod/.test(hint);
}

export interface ShortcutRow {
  id: Shortcut;
  /** Keys after the modifier, as shown; null for a key with no modifier. */
  keys: string;
  mod: boolean;
}

export const SHORTCUT_GROUPS: readonly { title: "go" | "mail"; rows: readonly ShortcutRow[] }[] = [
  {
    title: "go",
    rows: [
      { id: "tab:today", keys: "1", mod: true },
      { id: "tab:mail", keys: "2", mod: true },
      { id: "tab:calendar", keys: "3", mod: true },
      { id: "tab:files", keys: "4", mod: true },
      { id: "tab:assistant", keys: "5", mod: true },
      { id: "search", keys: "F", mod: true },
      { id: "compose", keys: "N", mod: true },
      { id: "help", keys: "/", mod: true },
    ],
  },
  {
    title: "mail",
    rows: [
      { id: "mail:next", keys: "↓", mod: true },
      { id: "mail:prev", keys: "↑", mod: true },
      { id: "mail:done", keys: "⌫", mod: true },
      { id: "mail:lane", keys: "L", mod: true },
      { id: "mail:close", keys: "Esc", mod: false },
    ],
  },
];
