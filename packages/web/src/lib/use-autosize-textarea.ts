"use client";

import { type RefObject, useCallback, useEffect, useLayoutEffect } from "react";
import { autosizeStyle, composerMaxHeight } from "./textarea-autosize";

/**
 * Grows the textarea to its content (lib/textarea-autosize.ts). It re-measures
 * whenever `value` changes — typing, a voice transcript, a question handed
 * over from another surface, and the reset to empty after a send — and when
 * the window resizes (the cap follows the viewport).
 */
export function useAutosizeTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  /** A lower ceiling in px, for a composer inside a small panel. */
  ceiling?: number,
) {
  const resize = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // Measure the content, not the box: shrink to auto first, or the height
    // could only ever grow.
    el.style.height = "auto";
    const max = Math.min(
      composerMaxHeight(window.innerHeight),
      ceiling ?? Number.POSITIVE_INFINITY,
    );
    const { height, overflowY } = autosizeStyle(el.scrollHeight, max);
    el.style.height = `${height}px`;
    el.style.overflowY = overflowY;
  }, [ref, ceiling]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure on every value change
  useLayoutEffect(resize, [resize, value]);

  useEffect(() => {
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [resize]);

  /** Re-measure now: for a textarea that mounts after its value was set (a panel opening). */
  return resize;
}
