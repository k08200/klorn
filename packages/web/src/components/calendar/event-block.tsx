"use client";

/**
 * EventBlock (calendar.md §5.1, §6) — one event in the time grid: a 3px bar in
 * the calendar's colour, a faint wash of it behind ink text (the wash never
 * carries the contrast: text is always `ink` on the panel), the title, the time
 * when the block is tall enough, and ⚠ when it overlaps another (text, not
 * colour alone, WCAG 1.4.1). A read-only linked calendar's block says so in its
 * tooltip and its peek. A draft (unsaved) event is a dashed outline with a
 * "Draft" chip.
 *
 * It is a button: Enter / Space opens the peek. Its accessible name is built
 * by the caller ("Call with Lee, Thursday 15:00 to 15:30, work@acme.com,
 * overlaps Investor call"). On a coarse pointer the hit area grows to 44px
 * even when the block is drawn shorter (WCAG 2.5.8).
 */

import type { CSSProperties, KeyboardEvent, Ref } from "react";

export interface EventBlockProps {
  title: string;
  timeLabel: string;
  ariaLabel: string;
  color: string | null;
  /** Pixel box inside the day column. */
  style: CSSProperties;
  /** Drawn height in px (decides whether the time line fits). */
  heightPx: number;
  overlaps: boolean;
  readOnly: boolean;
  draft?: boolean;
  selected: boolean;
  tabIndex: number;
  buttonRef?: Ref<HTMLButtonElement>;
  onOpen: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onFocus?: () => void;
  draftLabel: string;
  readOnlyLabel: string;
  /**
   * PEOPLE_HOME: one flat tint, grey once it is over. `beside`: the right half is
   * covered, so the title ends before it and the time is left to the tooltip.
   */
  flat?: { past: boolean; beside: boolean };
}

export function EventBlock({
  title,
  timeLabel,
  ariaLabel,
  color,
  style,
  heightPx,
  overlaps,
  readOnly,
  draft = false,
  selected,
  tabIndex,
  buttonRef,
  onOpen,
  onKeyDown,
  onFocus,
  draftLabel,
  readOnlyLabel,
  flat,
}: EventBlockProps) {
  const bar = color ?? "var(--color-accent)";
  const wash = `color-mix(in srgb, ${bar} 12%, var(--color-surface-panel))`;
  const showTime = heightPx >= (flat ? 44 : 34) && !flat?.beside;
  return (
    <button
      ref={buttonRef}
      type="button"
      tabIndex={tabIndex}
      aria-label={ariaLabel}
      title={readOnly ? `${ariaLabel} — ${readOnlyLabel}` : ariaLabel}
      onClick={onOpen}
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      data-calendar-event=""
      data-past={flat?.past || undefined}
      data-beside={flat?.beside || undefined}
      data-draft={draft || undefined}
      data-selected={selected || undefined}
      style={
        flat
          ? style
          : { ...style, borderLeftColor: bar, backgroundColor: draft ? "transparent" : wash }
      }
      className={
        flat
          ? "ph-cal-event focus-ring absolute"
          : `focus-ring absolute flex min-h-[18px] flex-col overflow-hidden rounded-chip border-l-[3px] py-0.5 pr-1 pl-1.5 text-left text-role-caption text-ink transition-colors duration-120 hover:brightness-[0.97] pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3 pointer-coarse:after:content-[''] ${
              draft
                ? "border border-dashed border-y-hairline-control border-r-hairline-control"
                : ""
            } ${selected ? "ring-2 ring-focus" : ""}`
      }
    >
      <span aria-hidden="true" className="flex min-w-0 items-center gap-1">
        {draft && (
          <span className="shrink-0 rounded-chip border border-hairline-control px-1 text-role-caption text-ink-2">
            {draftLabel}
          </span>
        )}
        {overlaps && <span className="shrink-0 text-state-warn-ink">⚠</span>}
        <span className="truncate font-medium">{title}</span>
      </span>
      {showTime && (
        <span aria-hidden="true" className="truncate tabular-nums text-ink-2">
          {timeLabel}
        </span>
      )}
    </button>
  );
}

export default EventBlock;
