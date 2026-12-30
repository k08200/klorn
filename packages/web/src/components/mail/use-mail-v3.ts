"use client";

/**
 * MAIL_V3 client hooks: the row density this screen gets (rowDensity), the
 * conversation-view setting, and the once-per-session entry lane.
 */

import type { EmailLaneCounts, LiveTier } from "@klorn/contract";
import { useCallback, useEffect, useState } from "react";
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

/** How long the first list waits for the lane counts before it loads anyway. */
export const ENTRY_WAIT_MS = 1_500;

function enteredThisTab(): boolean {
  try {
    return window.sessionStorage.getItem(ENTRY_STORAGE_KEY) === "1";
  } catch {
    // Storage blocked: treat every mount as the first.
    return false;
  }
}

function markEntered(): void {
  try {
    window.sessionStorage.setItem(ENTRY_STORAGE_KEY, "1");
  } catch {
    // Storage blocked: the next mount counts as the first again.
  }
}

export interface EntryHold {
  /** The entry lane is still to be picked. */
  pending: boolean;
  /** Do not read the list yet: its lane may change. Ends after ENTRY_WAIT_MS. */
  held: boolean;
  /** The lane is settled: picked, or chosen by the person. */
  finish: () => void;
}

/**
 * Holds the first list of a tab until its lane is known. Without it the default
 * lane was read and shown, then emptied for the entry lane, and a key or a tap
 * in between found no mail (#2273). `wanted` is read once, on mount.
 */
export function useEntryHold(wanted: boolean): EntryHold {
  const [pending, setPending] = useState(() => wanted && !enteredThisTab());
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => setLate(true), ENTRY_WAIT_MS);
    return () => clearTimeout(timer);
  }, [pending]);
  const finish = useCallback(() => setPending(false), []);
  return { pending, held: pending && !late, finish };
}

/**
 * F2 / MD-1: the first time Mail opens in a tab it lands on the first lane
 * with mail in it (PUSH first), once the counts are known. Later in the
 * session — back from the reader, or a lane Today preselected — the stored
 * view stands. `skip` holds it off (coming back from the reader). Counts that
 * come after the wait move the lane only while no mail is on screen.
 */
export function useEntryLane(options: {
  enabled: boolean;
  entry: EntryHold;
  skip: boolean;
  counts: EmailLaneCounts | null;
  /** False when the lane does not depend on the counts. */
  needsCounts: boolean;
  hasRows: boolean;
  onLane: (lane: LiveTier) => void;
}): void {
  const { enabled, entry, skip, counts, needsCounts, hasRows, onLane } = options;
  const { pending, finish } = entry;
  useEffect(() => {
    if (!enabled) return;
    if (!pending || skip) {
      markEntered();
      finish();
      return;
    }
    if (needsCounts && !counts) return;
    if (!hasRows) onLane(firstNonEmptyLane(counts));
    finish();
  }, [enabled, pending, finish, skip, counts, needsCounts, hasRows, onLane]);
}
