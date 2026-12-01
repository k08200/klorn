/**
 * MCP OAuth authorisation codes (step A7): issued when the user approves on
 * the consent page, redeemed once at the token endpoint (token-exchange.ts).
 *
 * In memory with a two-minute life; clients redeem within seconds. Each code
 * carries the id of the one grant its redemption may create. A redeemed code
 * stays behind as a tombstone for two more minutes, so a second redemption is
 * told apart from an unknown code and names exactly that grant for the token
 * endpoint to revoke (RFC 6749 §4.1.2), never another connection of the same
 * user. The tombstone also remembers that a replay happened: one
 * that lands while the first redemption is still writing its grant finds no
 * row to revoke, so the first redemption asks afterwards
 * (authorizationCodeReplayed) and revokes it itself.
 */

import crypto from "node:crypto";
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
  | {
      readonly redeemed: false;
      readonly grantId: string;
      readonly grant: AuthorizationCodeGrant;
      readonly expiresAt: number;
    }
  | {
      readonly redeemed: true;
      readonly grantId: string;
      readonly replayed: boolean;
      readonly expiresAt: number;
    };

export type CodeRedemption =
  | { readonly ok: true; readonly grantId: string; readonly grant: AuthorizationCodeGrant }
  | {
      readonly ok: false;
      readonly error: "invalid_grant";
      /** Set when the code was already redeemed: the grant to revoke. */
      readonly replayedGrantId: string | null;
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
  const entry: Entry = {
    redeemed: false,
    grantId: crypto.randomUUID(),
    grant,
    expiresAt: now + AUTHORIZATION_CODE_TTL_MS,
  };
  return codes.set(secretDigest(code), entry, now) ? code : null;
}

/**
 * Redeem once. The tombstone lives a full TTL from the redemption, not from
 * issue, so even for a code redeemed just before it expired it outlasts the
 * first redemption's write (one insert, against a two-minute tombstone).
 */
export function redeemAuthorizationCode(code: string, now = Date.now()): CodeRedemption {
  const key = secretDigest(code);
  const entry = codes.get(key, now);
  if (!entry) return { ok: false, error: "invalid_grant", replayedGrantId: null };
  const { grantId } = entry;
  if (entry.redeemed) {
    codes.set(key, { ...entry, replayed: true }, now);
    return { ok: false, error: "invalid_grant", replayedGrantId: grantId };
  }
  const expiresAt = now + AUTHORIZATION_CODE_TTL_MS;
  codes.set(key, { redeemed: true, grantId, replayed: false, expiresAt }, now);
  return { ok: true, grantId, grant: entry.grant };
}

/** Whether a redeemed code has been presented again. */
export function authorizationCodeReplayed(code: string, now = Date.now()): boolean {
  const entry = codes.get(secretDigest(code), now);
  return entry?.redeemed === true && entry.replayed;
}
