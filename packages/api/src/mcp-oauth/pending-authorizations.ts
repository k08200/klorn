/**
 * Pending MCP OAuth authorisation requests (step A7, docs/mcp/oauth-
 * authorization-server.md): what GET /authorize validated, waiting for the
 * user's decision on the web consent page.
 *
 * The request, not the user, is the untrusted party here: anyone can start a
 * flow in their own Claude or ChatGPT account and send the consent link to a
 * victim. So each request is
 *  - bound to the browser that started it: GET /authorize sets a binding
 *    secret as a cookie and only its digest is stored; viewing or deciding
 *    without that cookie fails with `wrong_browser`, and never claims;
 *  - claimed by the first signed-in user who views it from that browser, and
 *    invisible (`not_found`) to everyone else;
 *  - taken once, by the decision.
 * Every value the decision uses (redirect URI, state, PKCE challenge,
 * resource, permission) was fixed at authorize time and is never read again
 * from the client.
 */

import type { ApiKeyPermissionWire } from "@klorn/contract";
import { createExpiringMap } from "./expiring-map.js";
import { matchesDigest, newSecret, secretDigest } from "./secrets.js";

export const PENDING_AUTHORIZATION_TTL_MS = 10 * 60_000;
export const MAX_PENDING_AUTHORIZATIONS = 1000;
/**
 * Live requests one client address (an IPv6 /64, see clientAddressBucket) may
 * hold. GET /authorize is unauthenticated and its client_id / redirect_uri are
 * public, so without this a handful of addresses could fill the store for ten
 * minutes and turn every real flow away. A person connecting needs one.
 */
export const MAX_PENDING_PER_ORIGIN = 5;
const SWEEP_MS = 60_000;

export interface AuthorizationRequest {
  readonly clientId: string;
  readonly clientLabel: string;
  readonly clientOperator: string;
  readonly redirectHost: string;
  readonly redirectUri: string;
  readonly state: string | null;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly permissionRequested: ApiKeyPermissionWire;
  readonly offlineAccess: boolean;
}

interface Entry {
  readonly request: AuthorizationRequest;
  readonly bindingDigest: string;
  readonly claimedBy: string | null;
  /** The client address bucket that parked it (in memory only, for the per-origin bound). */
  readonly origin: string;
  readonly expiresAt: number;
}

export type AuthorizationLookup =
  | { readonly ok: true; readonly request: AuthorizationRequest }
  | { readonly ok: false; readonly error: "not_found" | "wrong_browser" };

const pending = createExpiringMap<Entry>({
  maxEntries: MAX_PENDING_AUTHORIZATIONS,
  sweepMs: SWEEP_MS,
});

/** Test hook. */
export function clearPendingAuthorizations(): void {
  pending.clear();
}

/** Park a validated request; null when the store, or this origin's share of it, is full. */
export function parkAuthorization(
  request: AuthorizationRequest,
  origin: string,
  now = Date.now(),
): { readonly handle: string; readonly binding: string } | null {
  if (pending.countWhere((e) => e.origin === origin, now) >= MAX_PENDING_PER_ORIGIN) return null;
  const handle = newSecret();
  const binding = newSecret();
  const entry: Entry = {
    request,
    bindingDigest: secretDigest(binding),
    claimedBy: null,
    origin,
    expiresAt: now + PENDING_AUTHORIZATION_TTL_MS,
  };
  return pending.set(secretDigest(handle), entry, now) ? { handle, binding } : null;
}

/** The entry this user may act on from this browser, or why not. */
function lookup(
  handle: string,
  userId: string,
  binding: string | undefined,
  now: number,
):
  | { readonly key: string; readonly entry: Entry }
  | { readonly error: "not_found" | "wrong_browser" } {
  const key = secretDigest(handle);
  const entry = pending.get(key, now);
  if (!entry) return { error: "not_found" };
  if (!matchesDigest(binding, entry.bindingDigest)) return { error: "wrong_browser" };
  if (entry.claimedBy !== null && entry.claimedBy !== userId) return { error: "not_found" };
  return { key, entry };
}

/** For the consent screen: claims the request for this user on first view. */
export function viewAuthorization(
  handle: string,
  userId: string,
  binding: string | undefined,
  now = Date.now(),
): AuthorizationLookup {
  const found = lookup(handle, userId, binding, now);
  if ("error" in found) return { ok: false, error: found.error };
  if (found.entry.claimedBy === null) {
    pending.set(found.key, { ...found.entry, claimedBy: userId }, now);
  }
  return { ok: true, request: found.entry.request };
}

/** For the decision: removes the request, so it can be decided once. */
export function takeAuthorization(
  handle: string,
  userId: string,
  binding: string | undefined,
  now = Date.now(),
): AuthorizationLookup {
  const found = lookup(handle, userId, binding, now);
  if ("error" in found) return { ok: false, error: found.error };
  pending.delete(found.key);
  return { ok: true, request: found.entry.request };
}
