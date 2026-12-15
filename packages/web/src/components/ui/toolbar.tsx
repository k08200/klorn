"use client";

/**
 * Toolbar (Design System v3, platform-design-system.md §3.8) — a row of
 * controls above a list or the reader (Reply · Done · Later · …), one Tab
 * stop for the whole row.
 *
 * ARIA toolbar pattern with a roving tabindex: only one control is in the
 * Tab order (the last one used, else the first); ←/→ move between controls
 * (wrapping), Home/End jump to the ends. Up/Down are left alone, so a menu
 * button inside still opens with ArrowDown. Disabled controls are skipped.
 * The controls themselves are ordinary Buttons (icon-only ones inside a
 * Tooltip); the toolbar only manages focus.
 */

import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef } from "react";
import { rovingTarget, TOOLBAR_ITEM_SELECTOR } from "./primitive-logic";

export { rovingTarget, TOOLBAR_ITEM_SELECTOR };

export interface ToolbarProps {
  /** Accessible name ("Message actions"). */
  label: string;
  children: ReactNode;
  className?: string;
}

export function Toolbar({ label, children, className = "" }: ToolbarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const activeRef = useRef(0);

  const items = useCallback(
    () => Array.from(ref.current?.querySelectorAll<HTMLElement>(TOOLBAR_ITEM_SELECTOR) ?? []),
    [],
  );

  // One Tab stop: re-applied after every render, since controls can come and go.
  useEffect(() => {
    const all = items();
    if (all.length === 0) return;
    const active = Math.min(activeRef.current, all.length - 1);
    all.forEach((el, index) => {
      el.tabIndex = index === active ? 0 : -1;
    });
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    // ←/→ move the caret inside a text field; only Tab leaves it.
    const current = all[at];
    if (current instanceof HTMLInputElement && current.type !== "checkbox") return;
    const next = rovingTarget(event.key, at, all.length);
    if (next === null) return;
    event.preventDefault();
    all[at].tabIndex = -1;
    all[next].tabIndex = 0;
    activeRef.current = next;
    all[next].focus();
  };

  // A click or programmatic focus moves the Tab stop too.
  const onFocus = () => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    if (at < 0 || at === activeRef.current) return;
    for (const el of all) el.tabIndex = -1;
    all[at].tabIndex = 0;
    activeRef.current = at;
  };

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={label}
      aria-orientation="horizontal"
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      className={`flex items-center gap-1 ${className}`}
    >
      {children}
    </div>
  );
}

export default Toolbar;
