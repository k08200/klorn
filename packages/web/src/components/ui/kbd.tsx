"use client";

/**
 * Kbd (Design System v3, platform-design-system.md §3.8) — a keyboard
 * shortcut drawn as key caps, rendered per OS: `mod+shift+k` is ⌘ ⇧ K on a
 * Mac and Ctrl Shift K elsewhere (lib/hotkeys `hotkeyCaps`, OS from
 * lib/platform `usePlatform`). Takes the HOTKEYS table notation, so a menu
 * item, a tooltip and the `?` sheet show the same keys.
 *
 * Semantics: one outer <kbd> for the whole combination, with a styled span
 * per cap (Biome counts a nested <kbd> as focusable, so the caps cannot be
 * aria-hidden <kbd>s). The caps are aria-hidden and a visually hidden spoken
 * form ("Command+Shift+K", "G then M") is read instead, because screen
 * readers say nothing useful for "⌘" or "⇧".
 */

import { hotkeyCaps } from "../../lib/hotkeys";
import { usePlatform } from "../../lib/platform";
import { spokenKeys } from "./primitive-logic";

export { spokenKeys };

export interface KbdProps {
  /** HOTKEYS notation: "mod+k", "g m", "shift+j", "Escape". */
  keys: string;
  /** `inverse` for a cap on a dark tooltip. */
  tone?: "default" | "inverse";
  className?: string;
}

const CAP_CLASS = {
  default: "border-hairline-control bg-surface-canvas text-ink-2",
  inverse: "border-white/25 bg-white/10 text-current",
} as const;

export function Kbd({ keys, tone = "default", className = "" }: KbdProps) {
  const isMac = usePlatform().os === "mac";
  const caps = hotkeyCaps(keys, isMac);
  return (
    <kbd className={`inline-flex shrink-0 items-center gap-0.5 font-sans ${className}`}>
      <span className="sr-only">{spokenKeys(keys, isMac)}</span>
      {caps.map((cap, index) => (
        <span
          // Caps can repeat ("g g"), so the index is part of the key.
          // biome-ignore lint/suspicious/noArrayIndexKey: static, never reordered
          key={`${cap}-${index}`}
          aria-hidden="true"
          className={`inline-flex h-5 min-w-5 items-center justify-center rounded-chip border px-1 text-role-caption tabular-nums ${CAP_CLASS[tone]}`}
        >
          {cap}
        </span>
      ))}
    </kbd>
  );
}

export default Kbd;
