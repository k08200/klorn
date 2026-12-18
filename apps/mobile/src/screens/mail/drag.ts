/**
 * Drag a mail onto a lane (stage 4: iPad and Fold with a trackpad or mouse).
 *
 * With a mouse or trackpad, a row dragged up or down (rather than sideways,
 * which is the swipe) lifts off and follows the pointer; let go over a lane —
 * the sidebar's lanes or Mail's lane tabs — and it moves there exactly as the
 * lane sheet's move does, Undo included. A checked row carries the whole
 * selection. Escape or letting go anywhere else drops nothing. Touch keeps
 * vertical scrolling, so it never starts here; the lane sheet (swipe, the row
 * menu, ⌘L) stays the single-pointer way to move (WCAG 2.5.7).
 *
 * Pointer events, not HTML drag-and-drop: the row's swipe already owns a
 * mouse drag, and this way WebKit and Chromium behave the same. Lanes mark
 * themselves with `data-lane-drop`; whichever Mail screen is showing
 * registers what a drop does.
 */
import type { LiveTier } from "@klorn/contract";
import { useSyncExternalStore } from "react";

export interface MailDrag {
  ids: readonly string[];
  /** What the floating label says: the subject, or "N emails". */
  label: string;
  x: number;
  y: number;
  /** The lane under the pointer, if any. */
  over: LiveTier | null;
}

const LIVE: readonly string[] = ["PUSH", "MEETING", "QUEUE", "INFO", "SILENT"];

let current: MailDrag | null = null;
let onDrop: ((ids: readonly string[], tier: LiveTier) => void) | null = null;
const listeners = new Set<() => void>();

function set(next: MailDrag | null) {
  current = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The lane at a point: the nearest `data-lane-drop` ancestor of what is there. */
export function laneAt(x: number, y: number): LiveTier | null {
  if (typeof document === "undefined") return null;
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-lane-drop]");
  const tier = el?.dataset.laneDrop;
  return tier && LIVE.includes(tier) ? (tier as LiveTier) : null;
}

function onKey(e: KeyboardEvent) {
  if (e.key === "Escape" && current) {
    e.preventDefault();
    e.stopPropagation();
    cancelMailDrag();
  }
}

export function startMailDrag(ids: readonly string[], label: string, x: number, y: number): void {
  if (ids.length === 0) return;
  window.addEventListener("keydown", onKey, true);
  set({ ids, label, x, y, over: laneAt(x, y) });
}

export function moveMailDrag(x: number, y: number): void {
  if (!current) return;
  set({ ...current, x, y, over: laneAt(x, y) });
}

export function isMailDragging(): boolean {
  return current !== null;
}

export function cancelMailDrag(): void {
  window.removeEventListener("keydown", onKey, true);
  if (current) set(null);
}

/** Let go: a drop on the lane under the pointer, if there is one. */
export function endMailDrag(x: number, y: number): void {
  const drag = current;
  cancelMailDrag();
  const tier = drag ? laneAt(x, y) : null;
  if (drag && tier) onDrop?.(drag.ids, tier);
}

/** Mail registers what a drop on a lane does; returns the unregister. */
export function setLaneDropHandler(
  handler: (ids: readonly string[], tier: LiveTier) => void,
): () => void {
  onDrop = handler;
  return () => {
    if (onDrop === handler) onDrop = null;
  };
}

export function useMailDrag(): MailDrag | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

/** Props that make an element a lane a dragged mail can be dropped on. */
export function useLaneDropTarget(tier: LiveTier) {
  const drag = useMailDrag();
  const over = drag?.over === tier;
  return { over, props: { "data-lane-drop": tier, "data-drop-over": over || undefined } };
}
