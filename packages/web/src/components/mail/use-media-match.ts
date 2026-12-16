"use client";

import { useEffect, useState } from "react";

/**
 * Whether a media query matches, following changes — null until mounted, so
 * a caller can wait one frame instead of rendering the wrong layout first.
 */
export function useMediaMatch(query: string): boolean | null {
  const [matches, setMatches] = useState<boolean | null>(null);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}
