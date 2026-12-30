/**
 * Approvals the user already decided on that have not reached the server yet:
 * the 10 s send window, the 5 s undo window, and the round trip after it.
 * Every count of pending approvals (the segment label, the tab badge, Today)
 * leaves these out, so the number matches the cards on screen.
 */
import { useSyncExternalStore } from "react";

let held: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function publish(next: Set<string>) {
  held = next;
  for (const l of listeners) l();
}

export function holdApproval(id: string): void {
  if (held.has(id)) return;
  publish(new Set(held).add(id));
}

export function releaseApproval(id: string): void {
  if (!held.has(id)) return;
  const next = new Set(held);
  next.delete(id);
  publish(next);
}

export function heldApprovals(): ReadonlySet<string> {
  return held;
}

export function useHeldApprovals(): ReadonlySet<string> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => held,
    () => held,
  );
}

/**
 * Approvals whose answer was lost, by when: they may have gone through. The old
 * "pending" row must not offer Send or Edit again until the list has been read
 * after that moment; a read that fails does not count.
 */
let lost: ReadonlyMap<string, number> = new Map();

export function markApprovalLost(id: string): void {
  lost = new Map(lost).set(id, Date.now());
  for (const l of listeners) l();
}

/** The list was read at `readAt`: what it says now holds for these again. */
export function settleLostApprovals(readAt: number): void {
  const next = new Map([...lost].filter(([, at]) => at >= readAt));
  if (next.size === lost.size) return;
  lost = next;
  for (const l of listeners) l();
}

export function useLostApprovals(): ReadonlyMap<string, number> {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => lost,
    () => lost,
  );
}
