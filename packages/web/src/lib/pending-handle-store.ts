// A single-use handle kept in this tab's sessionStorage while the user signs
// in, then redeemed once: /link/complete (a parked account-link code) and
// /oauth/consent (a parked MCP authorisation request) both send the user
// through the normal web sign-in and come back. Never a URL or a log; it lives
// no longer than the API keeps what it points at. Free of React and Next
// imports so packages/api can test it.

const HANDLE_ONLY = /^[0-9a-f]{64}$/;

export type HandleStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** This tab's sessionStorage, or null outside a browser or when it is blocked. */
export function browserSessionStorage(): HandleStorage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export interface PendingHandleStore {
  store(storage: HandleStorage | null, handle: string, now: number): boolean;
  clear(storage: HandleStorage | null): void;
  /** Is a fresh handle waiting? Leaves it stored; drops a stale one. */
  has(storage: HandleStorage | null, now: number): boolean;
  /** Remove the stored handle and return it if it was fresh: redeemed at most once. */
  take(storage: HandleStorage | null, now: number): string | null;
}

function fieldOf(value: unknown, field: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[field]
    : undefined;
}

export function createPendingHandleStore(key: string, maxAgeMs: number): PendingHandleStore {
  const clear = (storage: HandleStorage | null) => {
    try {
      storage?.removeItem(key);
    } catch {
      // Storage blocked: nothing was stored either.
    }
  };

  /** The stored handle when it is well formed and fresh; null otherwise. Never removes. */
  const readFresh = (storage: HandleStorage | null, now: number): string | null => {
    if (!storage) return null;
    try {
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      const handle = fieldOf(parsed, "h");
      const at = fieldOf(parsed, "at");
      if (typeof handle !== "string" || !HANDLE_ONLY.test(handle) || typeof at !== "number") {
        return null;
      }
      const age = now - at;
      return age >= 0 && age <= maxAgeMs ? handle : null;
    } catch {
      return null;
    }
  };

  return {
    store(storage, handle, now) {
      if (!storage || !HANDLE_ONLY.test(handle)) return false;
      try {
        storage.setItem(key, JSON.stringify({ h: handle, at: now }));
        return true;
      } catch {
        return false;
      }
    },
    clear,
    has(storage, now) {
      const fresh = readFresh(storage, now) !== null;
      if (!fresh) clear(storage);
      return fresh;
    },
    take(storage, now) {
      const handle = readFresh(storage, now);
      clear(storage);
      return handle;
    },
  };
}
