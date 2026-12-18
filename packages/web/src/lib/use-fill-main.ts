"use client";

import { useLayoutEffect, useState } from "react";

/**
 * The height a full-screen section should take: whatever <main> has left below
 * the section's top, measured, never assumed from the viewport. `100dvh - N`
 * guesses break whenever something else takes room: <main>'s own bottom
 * clearance (`--main-clear`, 72px with the rail), the Windows app's custom title
 * bar, or a tab row above the section. Undefined until measured or while
 * inactive, so the caller's class height holds as the first frame's guess.
 */
export function useFillMain(
  active: boolean,
  sectionRef: { current: HTMLElement | null },
  minPx: number,
): number | undefined {
  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const section = sectionRef.current;
    const main = section?.closest("main");
    if (!active || !section || !main) {
      setHeight(undefined);
      return;
    }
    const measure = () => {
      const padBottom = Number.parseFloat(getComputedStyle(main).paddingBottom) || 0;
      // The section's top inside <main>'s scrolled content, so a scrolled
      // <main> measures the same as an unscrolled one.
      const top =
        section.getBoundingClientRect().top -
        main.getBoundingClientRect().top -
        main.clientTop +
        main.scrollTop;
      const next = Math.max(minPx, Math.floor(main.clientHeight - padBottom - top));
      setHeight((prev) => (prev === next ? prev : next));
    };
    measure();
    // <main> resizes with the window, the tab bar, the title bar and the
    // rail / sidebar switching over. Its other children move the section's top:
    // a card shown above the page after the first frame (TimeZonePrompt,
    // IosInstallHint) or dismissed, so each is observed too, and a child added
    // or removed re-measures and is observed in turn.
    const observer = new ResizeObserver(measure);
    const observeAll = () => {
      observer.disconnect();
      observer.observe(main);
      for (const child of Array.from(main.children)) observer.observe(child);
    };
    observeAll();
    const children = new MutationObserver(() => {
      observeAll();
      measure();
    });
    children.observe(main, { childList: true });
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      children.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [active, sectionRef, minPx]);
  return height;
}
