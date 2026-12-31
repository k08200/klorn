"use client";

import { type FocusEvent, type RefObject, useEffect, useLayoutEffect, useState } from "react";

/** One row of 44 px targets with 6 px around it. */
const LOW = 56;

/**
 * LIQUID_GLASS: the list's head scrolls away with the rows; once it is gone,
 * one row of it stands over them. While it is searched in, and when the keyboard
 * reaches it, it is whole over the rows (`data-open`). What the one row lacks in
 * height it keeps as a margin, so the rows never jump.
 */
export function useLowHead(head: RefObject<HTMLElement | null>, on: boolean) {
  const [height, setHeight] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(0);
  const low = on && scrolled && !open;

  useEffect(() => {
    const el = head.current;
    const pane = el?.closest<HTMLElement>("[data-mail-scroll]") ?? el?.closest("main");
    if (!on || !el || !pane) return;
    // Where the whole head ends in what is scrolled.
    let end = 0;
    const look = () => setScrolled(end > 0 && pane.scrollTop >= end);
    const sized = new ResizeObserver(() => {
      if (!el.hasAttribute("data-away")) return;
      setHeight(el.offsetHeight);
      const { bottom } = el.getBoundingClientRect();
      end = bottom - pane.getBoundingClientRect().top + pane.scrollTop;
      look();
    });
    sized.observe(el);
    pane.addEventListener("scroll", look, { passive: true });
    return () => {
      sized.disconnect();
      pane.removeEventListener("scroll", look);
    };
  }, [head, on]);

  useLayoutEffect(() => {
    if (searching > 0) head.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [head, searching]);

  return {
    low,
    openSearch: () => {
      setOpen(true);
      setSearching((n) => n + 1);
    },
    props: on
      ? {
          "data-low": low ? "" : undefined,
          "data-away": low || open ? undefined : "",
          style: low ? { marginBottom: height - LOW } : undefined,
          onFocus: (event: FocusEvent<HTMLElement>) => {
            if (event.target.matches(":focus-visible")) setOpen(true);
          },
          onBlur: (event: FocusEvent<HTMLElement>) => {
            const { currentTarget, relatedTarget } = event;
            if (currentTarget.contains(relatedTarget)) return;
            // Another window came to the front: the field is still the active one.
            if (currentTarget.contains(document.activeElement)) return;
            setOpen(false);
          },
        }
      : {},
  };
}
