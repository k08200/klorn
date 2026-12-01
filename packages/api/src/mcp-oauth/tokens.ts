/**
 * MCP OAuth token format and lifetimes (step A7 PR 3). Opaque strings, minted
 * like API keys (mcp/credential-mark.ts): only the SHA-256 digest is stored, so
 * the database never holds a usable token. The prefixes are distinct from
 * `klorn_sk_`, so each credential is told apart by shape before any database
 * read.
 */

import { type CredentialPrefix, mintCredential } from "../mcp/credential-mark.js";
import { secretDigest } from "./secrets.js";

export type McpOAuthTokenKind = "access" | "refresh";

const PREFIX: Record<McpOAuthTokenKind, CredentialPrefix> = {
  access: "klorn_oat_",
  refresh: "klorn_ort_",
};
const TOKEN_SHAPE = /^klorn_o([ar])t_[0-9a-f]{64}$/;

const DAY_MS = 24 * 60 * 60_000;
export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
export const REFRESH_TOKEN_TTL_MS = 30 * DAY_MS;
/**
 * A rotated refresh token presented again this soon is taken for a client
 * racing itself and only refused; later, for theft, and the grant is revoked.
 */
export const REFRESH_REUSE_GRACE_MS = 30_000;

export interface MintedToken {
  /** Handed to the client once; never stored. */
  readonly token: string;
  readonly row: {
    readonly kind: McpOAuthTokenKind;
    readonly tokenHash: string;
    readonly expiresAt: Date;
  };
}

export function mintToken(kind: McpOAuthTokenKind, now: Date): MintedToken {
  const token = mintCredential(PREFIX[kind]);
  const ttl = kind === "access" ? ACCESS_TOKEN_TTL_SECONDS * 1000 : REFRESH_TOKEN_TTL_MS;
  return {
    token,
    row: { kind, tokenHash: secretDigest(token), expiresAt: new Date(now.getTime() + ttl) },
  };
}

/** Which kind of token a string is by its exact shape, or null. */
export function tokenKindOf(value: string): McpOAuthTokenKind | null {
  const match = TOKEN_SHAPE.exec(value);
  if (!match) return null;
  return match[1] === "a" ? "access" : "refresh";
}
