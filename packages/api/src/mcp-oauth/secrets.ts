/**
 * Random values handed out by the MCP OAuth flow (request handles, browser
 * binding secrets, authorisation codes) and the one way they are stored: as a
 * SHA-256 hex digest, so no store ever holds a redeemable string.
 */

import crypto from "node:crypto";

/** 32 random bytes as 64 lowercase hex characters. */
export function newSecret(): string {
  return crypto.randomBytes(32).toString("hex");
}

/** The storage key for a handed-out value. */
export function secretDigest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** Constant-time check of a presented value against a stored digest. */
export function matchesDigest(presented: string | undefined, digest: string): boolean {
  if (!presented) return false;
  const a = Buffer.from(secretDigest(presented), "hex");
  const b = Buffer.from(digest, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
