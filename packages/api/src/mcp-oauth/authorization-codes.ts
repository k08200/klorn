/**
 * MCP OAuth authorisation codes (step A7): issued when the user approves on
 * the consent page, redeemed once at the token endpoint (PR 3).
 *
 * In memory with a two-minute life; clients redeem within seconds. A redeemed
 * code stays behind as a tombstone until it would have expired, so a second
 * redemption is told apart from an unknown code and reported as a replay of
 * that user's grant to that client — the token endpoint revokes what the
 * first redemption minted (RFC 6749 §4.1.2).
 */

import type { ApiKeyPermissionWire } from "@klorn/contract";
import { createExpiringMap } from "./expiring-map.js";
import { newSecret, secretDigest } from "./secrets.js";

export const AUTHORIZATION_CODE_TTL_MS = 2 * 60_000;
export const MAX_AUTHORIZATION_CODES = 1000;
const SWEEP_MS = 60_000;

/** Everything the token endpoint needs to check the redemption and create the grant. */
export interface AuthorizationCodeGrant {
  readonly userId: string;
  readonly clientId: string;
  readonly clientLabel: string;
  readonly redirectUri: string;
  readonly codeChallenge: string;
  readonly resource: string;
  readonly permission: ApiKeyPermissionWire;
  readonly offlineAccess: boolean;
  /** ISO timestamp of the user's approval (Limited Use consent record). */
  readonly consentedAt: string;
  /** Which consent wording the user saw. */
  readonly consentVersion: string;
}

type Entry =
  | { readonly redeemed: false; readonly grant: AuthorizationCodeGrant; readonly expiresAt: number }
  | {
      readonly redeemed: true;
      readonly replayOf: { readonly userId: string; readonly clientId: string };
      readonly expiresAt: number;
    };

export type CodeRedemption =
  | { readonly ok: true; readonly grant: AuthorizationCodeGrant }
  | {
      readonly ok: false;
      readonly error: "invalid_grant";
      readonly replayOf: { readonly userId: string; readonly clientId: string } | null;
    };

const codes = createExpiringMap<Entry>({ maxEntries: MAX_AUTHORIZATION_CODES, sweepMs: SWEEP_MS });

/** Test hook. */
export function clearAuthorizationCodes(): void {
  codes.clear();
}

/** A new single-use code for this grant; null when the store is full. */
export function issueAuthorizationCode(
  grant: AuthorizationCodeGrant,
  now = Date.now(),
): string | null {
  const code = newSecret();
  const entry: Entry = { redeemed: false, grant, expiresAt: now + AUTHORIZATION_CODE_TTL_MS };
  return codes.set(secretDigest(code), entry, now) ? code : null;
}

/** Redeem once. The tombstone keeps the code's original expiry. */
export function redeemAuthorizationCode(code: string, now = Date.now()): CodeRedemption {
  const key = secretDigest(code);
  const entry = codes.get(key, now);
  if (!entry) return { ok: false, error: "invalid_grant", replayOf: null };
  if (entry.redeemed) return { ok: false, error: "invalid_grant", replayOf: entry.replayOf };
  const { userId, clientId } = entry.grant;
  codes.set(
    key,
    { redeemed: true, replayOf: { userId, clientId }, expiresAt: entry.expiresAt },
    now,
  );
  return { ok: true, grant: entry.grant };
}
