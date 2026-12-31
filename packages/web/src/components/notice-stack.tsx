"use client";

import { type ReactNode, useEffect, useRef } from "react";
import { clearOfNotices } from "../lib/scroll-pane";

/** Also where the line about missing files goes (lib/missing-files.ts, plain script). */
const STACK_ID = "klorn-notices";

/**
 * The notices that stand at the bottom until somebody answers: one above the
 * other, never on each other. While any stands, its room is published as
 * `--notice-room`: the People home's sheet ends above it (people-home.css), or
 * with liquid glass runs on under it and scrolls clear (liquid.css), and
 * what comes and goes there (Undo, short messages) shows over it. The last one
 * is the most urgent. Low windows, phones and a new mail's window: globals.css.
 */
export default function NoticeStack({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const stack = ref.current;
    if (!stack) return;
    const root = document.documentElement;
    const clear = () => {
      root.removeAttribute("data-notices");
      root.style.removeProperty("--notice-room");
    };
    const watch = new ResizeObserver(() => {
      const height = Math.ceil(stack.getBoundingClientRect().height);
      if (height === 0) return clear();
      root.setAttribute("data-notices", "");
      root.style.setProperty("--notice-room", `${height + 12}px`);
    });
    watch.observe(stack);
    // Without liquid glass the page ends above them.
    const clearOf = (target: EventTarget | null, typing: boolean) => {
      if (!root.hasAttribute("data-liquid") || !root.hasAttribute("data-notices")) return;
      if (target instanceof Element && target.closest(".ph-sheet"))
        clearOfNotices(target, stack, typing);
    };
    // Never for a pointer: words that move away under it between down and up
    // would be selected, and the next key would replace them.
    let pointer = false;
    const onPointer = () => {
      pointer = true;
    };
    const onKey = () => {
      pointer = false;
    };
    const onFocus = ({ target }: FocusEvent) => {
      if (!pointer) clearOf(target, false);
    };
    // A field grows after what was typed is in it.
    const onInput = ({ target }: Event) =>
      requestAnimationFrame(() => {
        if (!pointer) clearOf(target, true);
      });
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("input", onInput);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("input", onInput);
      watch.disconnect();
      clear();
    };
  }, []);
  return (
    <div
      ref={ref}
      id={STACK_ID}
      className="pointer-events-none fixed left-1/2 bottom-[calc(74px+env(safe-area-inset-bottom))] z-[100] flex w-[min(92vw,28rem)] -translate-x-1/2 flex-col gap-2 *:pointer-events-auto rail:bottom-6"
    >
      {children}
    </div>
  );
}
