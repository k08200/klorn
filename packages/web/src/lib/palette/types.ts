/**
 * The command palette's frame (shell-ia.md §2.3, D8; §11 "S4 팔레트"): one
 * Ctrl/⌘+K box for going places, running the current screen's actions,
 * opening a settings section, searching mail and asking the Assistant.
 *
 * Every row comes from a SOURCE: a pure function from the context to entries.
 * The frame (components/shell-v3/command-palette-v3.tsx) ranks and renders
 * them; a later track adds a source file under lib/palette/sources/ and one
 * line in lib/palette/index.ts — it never edits the frame (mail W5 adds
 * `sources/mail-actions.ts` this way, shell-ia.md §11 coordination table).
 *
 * Pure: no React, no DOM. Pinned by the api vitest suite.
 */

/** Sections in display order. An entry's group decides where it renders. */
export type PaletteGroup = "go" | "actions" | "settings" | "search" | "ask";

export const PALETTE_GROUPS: readonly PaletteGroup[] = [
  "go",
  "actions",
  "settings",
  "search",
  "ask",
];

/** What choosing an entry does. Routes stay URLs, so every result is shareable (§5.1). */
export type PaletteTarget =
  | { kind: "route"; href: string }
  | { kind: "ask"; text: string }
  | { kind: "run"; run: () => void };

export interface PaletteEntry {
  /** Unique across all sources; becomes the option's DOM id. */
  id: string;
  group: PaletteGroup;
  /** Already translated. */
  label: string;
  /** Secondary text (a hint, or the key caps of an action). */
  sublabel?: string;
  /** Extra words the query also matches (not shown). */
  keywords?: readonly string[];
  /**
   * Shown for every query, after the ranked rows, and never filtered out:
   * the "Search mail for …" and "Ask Klorn: …" rows that echo the query.
   */
  echo?: true;
  target: PaletteTarget;
}

/** A screen action the hotkey table offers (`palette: true` with a mounted handler). */
export interface PaletteAction {
  id: string;
  label: string;
  sublabel?: string;
  run: () => void;
}

export interface PaletteContext {
  /** What the user typed, untrimmed. */
  query: string;
  t: (key: string, vars?: Record<string, string>) => string;
  user: {
    unifiedHome?: boolean;
    shellV3?: boolean;
    /** Mail v3 search (`?q=`, mail W7) needs both, as `mailV3On` reads them. */
    mailV2?: boolean;
    mailV3?: boolean;
    files?: boolean;
    checklist?: boolean;
    role?: string;
  } | null;
  /** The current screen's actions, from the hotkey registry. */
  actions: readonly PaletteAction[];
  /** Mail subscriptions are available (BULK_UNSUBSCRIBE_ENABLED, list loaded). */
  subscriptionsAvailable?: boolean;
}

export interface PaletteSource {
  id: string;
  entries(ctx: PaletteContext): PaletteEntry[];
}
