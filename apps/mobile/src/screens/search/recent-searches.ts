/**
 * The last few searches, on THIS device only, sealed with the device-only
 * cache key like the drafts (platform/cache-crypto.ts): a search can name a
 * person or a deal, so it is never written in the clear. Sign-out deletes it
 * (auth/session.tsx). Fail closed: without a key nothing is kept.
 */
import { useSyncExternalStore } from "react";
import { cacheKey, openCache, sealCache } from "../../platform/cache-crypto";
import { kv } from "../../platform/kv";

const KEY = "klorn-recent-searches-v1";
export const MAX_RECENT = 8;

let recent: string[] = [];
let loaded = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** The new query first, case-insensitive duplicates dropped, capped. Pure. */
export function nextRecent(list: readonly string[], query: string): string[] {
  const q = query.trim().replace(/\s+/g, " ");
  if (q.length < 2) return [...list];
  const key = q.toLocaleLowerCase();
  return [q, ...list.filter((r) => r.toLocaleLowerCase() !== key)].slice(0, MAX_RECENT);
}

async function persist(): Promise<void> {
  try {
    const key = await cacheKey();
    if (!key) return;
    if (recent.length === 0) {
      await kv.removeItem(KEY);
      return;
    }
    await kv.setItem(KEY, await sealCache(JSON.stringify(recent), key));
  } catch {
    // Recent searches are a convenience.
  }
}

export async function loadRecent(): Promise<void> {
  if (loaded) return;
  loaded = true;
  try {
    const stored = await kv.getItem(KEY);
    if (!stored) return;
    const key = await cacheKey();
    if (!key) return;
    const plain = await openCache(stored, key);
    if (plain === null) {
      await kv.removeItem(KEY);
      return;
    }
    const parsed: unknown = JSON.parse(plain);
    const restored = Array.isArray(parsed)
      ? parsed.filter((q): q is string => typeof q === "string")
      : [];
    recent = restored.reduceRight<string[]>((acc, q) => nextRecent(acc, q), recent);
    emit();
  } catch {
    // Unreadable reads as none.
  }
}

export function rememberSearch(query: string): void {
  const next = nextRecent(recent, query);
  if (next.join("\n") === recent.join("\n")) return;
  recent = next;
  emit();
  void persist();
}

export function forgetSearch(query: string): void {
  recent = recent.filter((r) => r !== query);
  emit();
  void persist();
}

export async function clearRecent(): Promise<void> {
  recent = [];
  loaded = false;
  emit();
  try {
    await kv.removeItem(KEY);
  } catch {
    // Best effort; the key is deleted with the rest of the device cache.
  }
}

export function recentSearches(): readonly string[] {
  return recent;
}

export function useRecentSearches(): readonly string[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => recent,
    () => recent,
  );
}

export function resetRecentForTest(): void {
  recent = [];
  loaded = false;
}
