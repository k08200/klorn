"use client";

/**
 * SplitPane (Design System v3, platform-design-system.md §3.8) — two panes
 * side by side with a draggable divider: the desktop list | reader split.
 * The width of the start pane (or, with `anchor="end"`, the end pane) is
 * remembered per `storageKey` in localStorage (`klorn.split.<storageKey>`).
 *
 * The divider is a focusable window splitter (ARIA `separator`, vertical):
 *   - drag it with a pointer (pointer capture, so a fast drag never drops it);
 *   - ←/→ resize by 16px, Shift+←/→ by 64px, Home/End jump to min/max;
 *   - double-click (or Enter) puts back the default width.
 * aria-valuenow / min / max carry the width in px, aria-controls names the
 * sized pane. The visible line is the 1px hairline; the hit area is 9px wide
 * (and the whole line highlights while hovered, focused or dragged). Dragging
 * is never the only way: the keyboard does everything a pointer does (WCAG
 * 2.5.7).
 */

import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import {
  clampSize,
  keyResize,
  parseStoredSize,
  SPLIT_KEY_STEP,
  SPLIT_KEY_STEP_LARGE,
  SPLIT_STORAGE_PREFIX,
  type SplitAnchor,
  splitKeyFor,
  splitSizeAt,
} from "./primitive-logic";

export {
  clampSize,
  keyResize,
  parseStoredSize,
  SPLIT_KEY_STEP,
  SPLIT_KEY_STEP_LARGE,
  SPLIT_STORAGE_PREFIX,
  type SplitAnchor,
  splitKeyFor,
  splitSizeAt,
};

export interface SplitPaneProps {
  /** The remembered width's key ("mail" → localStorage `klorn.split.mail`). */
  storageKey: string;
  /** Start pane width in px when nothing is stored (and on reset). */
  defaultSize: number;
  min: number;
  max: number;
  /** Accessible name of the divider ("Resize message list"). */
  label: string;
  start: ReactNode;
  end: ReactNode;
  className?: string;
  /**
   * The pane whose width the divider sets: `start` (default) or `end`, for a
   * panel on the right edge (the shell's Assistant). The other pane flexes.
   */
  anchor?: SplitAnchor;
}

function readStored(key: string, min: number, max: number): number | null {
  try {
    return parseStoredSize(window.localStorage.getItem(SPLIT_STORAGE_PREFIX + key), min, max);
  } catch {
    return null;
  }
}

function writeStored(key: string, size: number): void {
  try {
    window.localStorage.setItem(SPLIT_STORAGE_PREFIX + key, String(size));
  } catch {
    // Storage blocked: the width still holds for this page view.
  }
}

export function SplitPane({
  storageKey,
  defaultSize,
  min,
  max,
  label,
  start,
  end,
  className = "",
  anchor = "start",
}: SplitPaneProps) {
  const sizedId = useId();
  // The server and the first client render use the default; the stored
  // width arrives in an effect, so hydration never mismatches.
  const [size, setSize] = useState(() => clampSize(defaultSize, min, max));
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const sizeRef = useRef(size);
  sizeRef.current = size;

  useEffect(() => {
    const stored = readStored(storageKey, min, max);
    if (stored !== null) setSize(stored);
  }, [storageKey, min, max]);

  const commit = useCallback(
    (next: number) => {
      setSize(next);
      writeStored(storageKey, next);
    },
    [storageKey],
  );

  const sizeAt = (clientX: number) => {
    const rect = containerRef.current?.getBoundingClientRect();
    return splitSizeAt(
      clientX,
      { left: rect?.left ?? 0, right: rect?.right ?? 0 },
      anchor,
      min,
      max,
    );
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setSize(sizeAt(event.clientX));
  };

  const endDrag = () => {
    if (!dragging) return;
    setDragging(false);
    writeStored(storageKey, sizeRef.current);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = keyResize(splitKeyFor(event.key, anchor), event.shiftKey, size, {
      min,
      max,
      defaultSize,
    });
    if (next === null) return;
    event.preventDefault();
    commit(next);
  };

  return (
    <div
      ref={containerRef}
      data-dragging={dragging || undefined}
      className={`flex min-h-0 min-w-0 ${dragging ? "cursor-col-resize select-none" : ""} ${className}`}
    >
      {anchor === "start" ? (
        <div id={sizedId} className="min-h-0 shrink-0 overflow-hidden" style={{ width: size }}>
          {start}
        </div>
      ) : (
        <div className="min-h-0 min-w-0 flex-1">{start}</div>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: a focusable window splitter is role="separator" by the ARIA pattern; <hr> cannot take focus or a value */}
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-controls={sizedId}
        aria-valuenow={size}
        aria-valuemin={min}
        aria-valuemax={max}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
        onDoubleClick={() => commit(clampSize(defaultSize, min, max))}
        onKeyDown={onKeyDown}
        className="group/splitter focus-ring relative -mx-1 w-[9px] shrink-0 cursor-col-resize touch-none"
      >
        <span
          aria-hidden="true"
          className={`split-pane-line absolute inset-y-0 left-1 w-px transition-colors duration-120 ease-fluid group-hover/splitter:bg-selected-strong group-focus-visible/splitter:bg-selected-strong ${
            dragging ? "bg-selected-strong" : "bg-hairline"
          }`}
        />
      </div>
      {anchor === "start" ? (
        <div className="min-h-0 min-w-0 flex-1">{end}</div>
      ) : (
        <div id={sizedId} className="min-h-0 shrink-0 overflow-hidden" style={{ width: size }}>
          {end}
        </div>
      )}
    </div>
  );
}

export default SplitPane;
