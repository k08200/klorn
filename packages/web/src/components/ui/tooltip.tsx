"use client";

/**
 * Tooltip (Design System v3, platform-design-system.md §3.8) — the label of
 * an icon-only control and its keyboard shortcut, shown as a Kbd. Every
 * icon-only button gets one: it is how a keyboard shortcut is learned.
 *
 * Behaviour (WCAG 1.4.13, content on hover or focus):
 *   - opens 500ms after the pointer rests on the trigger, at once when the
 *     trigger takes keyboard focus (:focus-visible), never on touch;
 *   - stays open while the pointer is over the trigger or the tooltip itself
 *     (hoverable), and until the pointer leaves or focus moves (persistent);
 *   - Escape closes it without moving focus (dismissible).
 *
 * Semantics: the bubble is role="tooltip" and the trigger is described by it
 * (aria-describedby). A trigger with no accessible name of its own takes the
 * label as its aria-label, so an icon-only button is never nameless. The
 * bubble is drawn in the inverted ink (ink on light, near-white on dark).
 */

import {
  cloneElement,
  type FocusEvent,
  isValidElement,
  type PointerEvent,
  type ReactElement,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Kbd } from "./kbd";
import { TOOLTIP_DELAY_MS } from "./primitive-logic";

export { TOOLTIP_DELAY_MS };

export interface TooltipProps {
  /** What the control does ("Archive"). Also its name if it has none. */
  label: string;
  /** HOTKEYS notation of the control's shortcut ("e", "mod+j"). */
  shortcut?: string;
  side?: "top" | "bottom";
  align?: "start" | "center" | "end";
  /** The one focusable trigger (a Button, a link). */
  children: ReactElement<TriggerProps>;
  className?: string;
}

interface TriggerProps {
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

const SIDE_CLASS = { top: "bottom-full mb-1.5", bottom: "top-full mt-1.5" } as const;
const ALIGN_CLASS = {
  start: "left-0",
  center: "left-1/2 -translate-x-1/2",
  end: "right-0",
} as const;

export function Tooltip({
  label,
  shortcut,
  side = "bottom",
  align = "center",
  children,
  className = "",
}: TooltipProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = undefined;
  }, []);

  const hide = useCallback(() => {
    clearTimer();
    setOpen(false);
  }, [clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  // Escape dismisses the tooltip only; focus stays on the trigger.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  const onPointerEnter = (event: PointerEvent<HTMLSpanElement>) => {
    if (event.pointerType === "touch") return;
    clearTimer();
    timerRef.current = window.setTimeout(() => setOpen(true), TOOLTIP_DELAY_MS);
  };

  const onFocus = (event: FocusEvent<HTMLSpanElement>) => {
    // Keyboard focus only: a click focuses the button too, and a tooltip
    // popping up under the pointer on every click is noise.
    if (event.target instanceof Element && event.target.matches(":focus-visible")) {
      clearTimer();
      setOpen(true);
    }
  };

  const onBlur = (event: FocusEvent<HTMLSpanElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hide();
  };

  if (!isValidElement(children)) return children;
  const props = children.props;
  const named = Boolean(props["aria-label"] || props["aria-labelledby"]);
  const trigger = cloneElement(children, {
    "aria-label": named ? props["aria-label"] : label,
    "aria-describedby": [props["aria-describedby"], id].filter(Boolean).join(" "),
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover/focus wrapper; the trigger inside is the control
    <span
      className={`relative inline-flex ${className}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={hide}
      onFocus={onFocus}
      onBlur={onBlur}
    >
      {trigger}
      <span
        id={id}
        role="tooltip"
        hidden={!open}
        className={`pointer-events-auto absolute z-[110] flex w-max max-w-64 items-center gap-2 rounded-chip bg-ink px-2 py-1 text-role-caption text-surface-canvas shadow-menu ${SIDE_CLASS[side]} ${ALIGN_CLASS[align]}`}
      >
        <span>{label}</span>
        {shortcut && <Kbd keys={shortcut} tone="inverse" />}
      </span>
    </span>
  );
}

export default Tooltip;
