// The pure half of /link/complete: reading the parked-link handle from the
// fragment, and deciding what the completion response means. Free of React and
// Next imports so packages/api can test it (the web package has no unit-test
// runner).

import {
  browserSessionStorage,
  createPendingHandleStore,
  type HandleStorage,
} from "./pending-handle-store";
import { safeRelativePath } from "./safe-path";

const HANDLE_FRAGMENT = /^#h=([0-9a-f]{64})$/;

/** The handle in a `#h=<64 hex>` fragment, or null for anything else. */
export function readLinkHandle(hash: string): string | null {
  return HANDLE_FRAGMENT.exec(hash)?.[1] ?? null;
}

/**
 * A `next` the page may navigate to: a same-origin relative path only. The
 * server only ever sends paths from a fixed set; this keeps a response that
 * says otherwise from becoming an open redirect.
 */
export function safeNextPath(next: unknown): string | null {
  return safeRelativePath(next);
}

export type LinkCompleteOutcome =
  | { kind: "redirect"; path: string }
  | { kind: "mismatch"; path: string | null }
  | { kind: "expired" }
  | { kind: "signIn" }
  | { kind: "failed" };

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
/** The body code of the API's "no such handle" 404; any other 404 is a failure. */
const LINK_EXPIRED = "LINK_EXPIRED";

function fieldOf(body: unknown, field: string): unknown {
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)[field]
    : undefined;
}

function nextOf(body: unknown): string | null {
  return safeNextPath(fieldOf(body, "next"));
}

/** What POST /api/auth/link/complete's answer means for the page. */
export function linkCompleteOutcome(status: number, body: unknown): LinkCompleteOutcome {
  if (status === HTTP_OK) {
    const path = nextOf(body);
    return path ? { kind: "redirect", path } : { kind: "failed" };
  }
  if (status === HTTP_CONFLICT) return { kind: "mismatch", path: nextOf(body) };
  if (status === HTTP_NOT_FOUND) {
    return fieldOf(body, "code") === LINK_EXPIRED ? { kind: "expired" } : { kind: "failed" };
  }
  if (status === HTTP_UNAUTHORIZED) return { kind: "signIn" };
  return { kind: "failed" };
}

// ---------------------------------------------------------------------------
// Sign in, then come back. A native shell (Capacitor, Tauri) opens consent in
// the system browser, which usually has no Klorn session. The handle is kept
// in this tab's sessionStorage (never a URL or a log) while the user signs in,
// then /link/complete redeems it once. It lives no longer than the API keeps
// the parked code.

export const PENDING_LINK_STORAGE_KEY = "klorn-pending-link";
export const PENDING_LINK_MAX_AGE_MS = 5 * 60 * 1000;

/** The existing web sign-in, told to return here (login's own `?next=`). */
export const LINK_COMPLETE_SIGN_IN_HREF = `/login?next=${encodeURIComponent("/link/complete")}`;

const linkHandles = createPendingHandleStore(PENDING_LINK_STORAGE_KEY, PENDING_LINK_MAX_AGE_MS);

export { browserSessionStorage, type HandleStorage };

export function storePendingHandle(
  storage: HandleStorage | null,
  handle: string,
  now: number,
): boolean {
  return linkHandles.store(storage, handle, now);
}

export function clearPendingHandle(storage: HandleStorage | null): void {
  linkHandles.clear(storage);
}

/** Is a fresh handle waiting for this tab to sign in? Leaves it stored. */
export function hasPendingHandle(storage: HandleStorage | null, now: number): boolean {
  return linkHandles.has(storage, now);
}

/** Remove the stored handle and return it if it was fresh: it is redeemed at most once. */
export function takePendingHandle(storage: HandleStorage | null, now: number): string | null {
  return linkHandles.take(storage, now);
}
