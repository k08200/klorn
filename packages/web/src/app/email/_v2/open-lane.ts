"use client";

/**
 * The lane the Mail list on screen shows, for the sidebar's lane rows; null
 * while no list is open or its view is not one lane. Mail publishes it
 * (use-view-state.ts), so a lane picked inside Mail marks the sidebar too.
 */

import { useSyncExternalStore } from "react";
import type { LaneView } from "./model";

let openLane: LaneView | null = null;
const listeners = new Set<() => void>();

export function setOpenMailLane(lane: LaneView | null): void {
  if (lane === openLane) return;
  openLane = lane;
  for (const listener of listeners) listener();
}

export function getOpenMailLane(): LaneView | null {
  return openLane;
}

export function subscribeOpenMailLane(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOpenMailLane(): LaneView | null {
  return useSyncExternalStore(subscribeOpenMailLane, getOpenMailLane, () => null);
}
