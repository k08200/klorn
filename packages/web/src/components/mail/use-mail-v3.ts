"use client";

/**
 * MAIL_V3 client hooks: the row density this screen gets (rowDensity), the
 * conversation-view setting, and the once-per-session entry lane.
 */

import type { EmailLaneCounts, LiveTier } from "@klorn/contract";
import { useEffect, useRef, useState } from "react";
import { densityV3Enabled, usePlatform } from "../../lib/platform";
import {
  CONVERSATIONS_STORAGE_KEY,
  firstNonEmptyLane,
  parseConversations,
  type RowDensity,
  rowDensity,
} from "./mail-v3-model";

function readMedia() {
  const matches = (query: string) => window.matchMedia?.(query).matches ?? false;
  return {
    width: window.innerWidth,
    finePointer: matches("(pointer: fine)"),
    coarsePointer: matches("(pointer: coarse)"),
  };
}

/** The row density for this window, following resizes and pointer changes. */
export function useRowDensity(): RowDensity {
  const platform = usePlatform();
  const [media, setMedia] = useState(() =>
    typeof window === "undefined"
      ? { width: 0, finePointer: false, coarsePointer: false }
      : readMedia(),
  );
  useEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setMedia(readMedia()));
    };
    window.addEventListener("resize", update);
    const pointer = window.matchMedia?.("(pointer: coarse)");
    pointer?.addEventListener("change", update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", update);
      pointer?.removeEventListener("change", update);
    };
  }, []);
  return rowDensity({
    stamped: platform.density,
    densityV3: densityV3Enabled(),
    shell: platform.shell,
    ...media,
  });
}

/** Conversation view (Q9): ON unless the person turned it off. */
export function useConversations(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return parseConversations(window.localStorage.getItem(CONVERSATIONS_STORAGE_KEY));
    } catch {
      return true;
    }
  });
  const set = (next: boolean) => {
    setOn(next);
    try {
      window.localStorage.setItem(CONVERSATIONS_STORAGE_KEY, next ? "1" : "0");
    } catch {
      // Storage blocked: the choice holds for this page view.
    }
  };
  return [on, set];
}

/** Set once Mail has opened in this tab: later visits keep the person's lane. */
export const ENTRY_STORAGE_KEY = "klorn.mailV3.entered";

/**
 * F2 / MD-1: the first time Mail opens in a tab it lands on the first lane
 * with mail in it (PUSH first), once the counts are known. Later in the
 * session — back from the reader, or a lane Today preselected — the stored
 * view stands. `skip` holds it off (coming back from the reader).
 */
export function useEntryLane(options: {
  enabled: boolean;
  skip: boolean;
  counts: EmailLaneCounts | null;
  countsLoaded: boolean;
  onLane: (lane: LiveTier) => void;
}): void {
  const done = useRef(false);
  const { enabled, skip, counts, countsLoaded, onLane } = options;
  useEffect(() => {
    if (!enabled || done.current || !countsLoaded) return;
    done.current = true;
    let entered = false;
    try {
      entered = window.sessionStorage.getItem(ENTRY_STORAGE_KEY) === "1";
      window.sessionStorage.setItem(ENTRY_STORAGE_KEY, "1");
    } catch {
      // Storage blocked: treat every mount as the first.
    }
    if (entered || skip) return;
    onLane(firstNonEmptyLane(counts));
  }, [enabled, skip, counts, countsLoaded, onLane]);
}
