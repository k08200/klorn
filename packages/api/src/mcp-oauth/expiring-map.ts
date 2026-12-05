/**
 * A bounded in-memory map whose entries carry their own expiry, for the
 * short-lived state of the MCP OAuth flow (pending authorisation requests,
 * authorisation codes). Same posture as auth/pending-links.ts: one API
 * instance, so a restart loses in-flight entries and the client starts again.
 *
 * One sweep interval per map, running only while the map holds something and
 * unref'd so it never keeps the process alive. A full map refuses new entries
 * (after dropping expired ones) rather than evicting live ones: the callers
 * sit behind unauthenticated routes, and eviction would let a flood push out a
 * real user's flow.
 */

import { newWork } from "../work-context.js";

export interface ExpiringMap<V extends { readonly expiresAt: number }> {
  /** The live entry, or undefined (an expired entry is dropped on the way). */
  get(key: string, now?: number): V | undefined;
  /** False when the map is full of live entries. */
  set(key: string, value: V, now?: number): boolean;
  delete(key: string): void;
  size(): number;
  /** Live entries matching `predicate` (an O(n) scan; the maps are small and bounded). */
  countWhere(predicate: (value: V) => boolean, now?: number): number;
  /** Test hook. */
  clear(): void;
}

export function createExpiringMap<V extends { readonly expiresAt: number }>(opts: {
  readonly maxEntries: number;
  readonly sweepMs: number;
}): ExpiringMap<V> {
  const entries = new Map<string, V>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;

  const stopWhenEmpty = () => {
    if (entries.size > 0 || !sweepTimer) return;
    clearInterval(sweepTimer);
    sweepTimer = null;
  };
  const dropExpired = (now: number) => {
    for (const [key, value] of entries) {
      if (value.expiresAt <= now) entries.delete(key);
    }
    stopWhenEmpty();
  };
  const ensureSweep = () => {
    if (sweepTimer) return;
    sweepTimer = setInterval(
      newWork(() => dropExpired(Date.now())),
      opts.sweepMs,
    );
    sweepTimer.unref?.();
  };

  return {
    get(key, now = Date.now()) {
      const value = entries.get(key);
      if (!value) return undefined;
      if (value.expiresAt > now) return value;
      entries.delete(key);
      stopWhenEmpty();
      return undefined;
    },
    set(key, value, now = Date.now()) {
      if (!entries.has(key) && entries.size >= opts.maxEntries) dropExpired(now);
      if (!entries.has(key) && entries.size >= opts.maxEntries) return false;
      entries.set(key, value);
      ensureSweep();
      return true;
    },
    delete(key) {
      entries.delete(key);
      stopWhenEmpty();
    },
    size: () => entries.size,
    countWhere(predicate, now = Date.now()) {
      let count = 0;
      for (const value of entries.values()) {
        if (value.expiresAt > now && predicate(value)) count += 1;
      }
      return count;
    },
    clear() {
      entries.clear();
      stopWhenEmpty();
    },
  };
}
