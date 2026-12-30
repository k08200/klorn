/**
 * The pure logic of the Design System v3 primitives (Kbd, Tooltip,
 * ContextMenu, SplitPane, Toolbar): no React and no JSX, so the api vitest
 * suite can pin it directly (packages/api/src/__tests__/
 * web-ui-primitives-v3.test.ts). Each primitive re-exports what it uses.
 */

import { hotkeyCaps } from "../../lib/hotkeys";

// ── Kbd ───────────────────────────────────────────────────────────────────

const SPOKEN_MAC: Record<string, string> = {
  "⌘": "Command",
  "⇧": "Shift",
  "⌥": "Option",
  "⌃": "Control",
  "↩": "Return",
};

/** The words a screen reader says for `keys`: chords joined by "+", sequences by "then". */
export function spokenKeys(keys: string, isMac: boolean): string {
  return keys
    .split(" ")
    .map((chord) =>
      hotkeyCaps(chord, isMac)
        .map((cap) => (isMac ? (SPOKEN_MAC[cap] ?? cap) : cap))
        .join("+"),
    )
    .join(" then ");
}

// ── Tooltip ───────────────────────────────────────────────────────────────

/** The hover delay before a tooltip opens (§3.8). */
export const TOOLTIP_DELAY_MS = 500;

// ── ContextMenu ───────────────────────────────────────────────────────────

export interface Point {
  x: number;
  y: number;
}

/** Keep a w×h box whose corner is at `at` inside the viewport, 8px from each edge. */
export function clampToViewport(
  at: Point,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 8,
): Point {
  const x = Math.min(at.x, viewport.width - size.width - margin);
  const y = Math.min(at.y, viewport.height - size.height - margin);
  return { x: Math.max(margin, x), y: Math.max(margin, y) };
}

/** Shift+F10 and the Menu (ContextMenu) key open the menu from the keyboard. */
export function isContextMenuKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}

// ── SplitPane ─────────────────────────────────────────────────────────────

export const SPLIT_STORAGE_PREFIX = "klorn.split.";
export const SPLIT_KEY_STEP = 16;
export const SPLIT_KEY_STEP_LARGE = 64;

export function clampSize(size: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, size)));
}

/**
 * How wide the sized pane may be drawn so the pane beside it keeps `room` px.
 * `fits` is false when even the narrowest sized pane leaves less than that.
 */
export function splitRoom(
  container: number,
  room: number,
  min: number,
  max: number,
): { max: number; fits: boolean } {
  const left = Math.floor(container - room);
  return { max: clampSize(left, min, max), fits: left >= min };
}

/** A stored width, or null when nothing usable is stored. */
export function parseStoredSize(raw: string | null, min: number, max: number): number | null {
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? clampSize(value, min, max) : null;
}

/** The width a key press asks for, or null when the key is not the splitter's. */
export function keyResize(
  key: string,
  shiftKey: boolean,
  size: number,
  bounds: { min: number; max: number; defaultSize: number },
): number | null {
  const step = shiftKey ? SPLIT_KEY_STEP_LARGE : SPLIT_KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return clampSize(size - step, bounds.min, bounds.max);
    case "ArrowRight":
      return clampSize(size + step, bounds.min, bounds.max);
    case "Home":
      return bounds.min;
    case "End":
      return bounds.max;
    case "Enter":
      return clampSize(bounds.defaultSize, bounds.min, bounds.max);
    default:
      return null;
  }
}

/**
 * Which pane the divider sizes: `start` (the list | reader split) or `end`
 * (a panel on the right edge, such as the Assistant). Sizing the end pane
 * mirrors the geometry: dragging left grows it, and so does ←.
 */
export type SplitAnchor = "start" | "end";

/** The sized pane's width for a pointer at `clientX` over a container's box. */
export function splitSizeAt(
  clientX: number,
  box: { left: number; right: number },
  anchor: SplitAnchor,
  min: number,
  max: number,
): number {
  return clampSize(anchor === "end" ? box.right - clientX : clientX - box.left, min, max);
}

/** The key `keyResize` should read: ← and → trade places when the end pane is sized. */
export function splitKeyFor(key: string, anchor: SplitAnchor): string {
  if (anchor !== "end") return key;
  if (key === "ArrowLeft") return "ArrowRight";
  if (key === "ArrowRight") return "ArrowLeft";
  return key;
}

// ── Toolbar ───────────────────────────────────────────────────────────────

export const TOOLBAR_ITEM_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled])",
  '[role="button"]:not([aria-disabled="true"])',
  "[data-toolbar-item]",
].join(",");

/** The index a key moves to, or null for keys the toolbar does not handle. */
export function rovingTarget(key: string, at: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowRight":
      return (at + 1 + count) % count;
    case "ArrowLeft":
      return (at - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
