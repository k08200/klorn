/**
 * How API keys and MCP OAuth tokens are minted: a prefix, then 64 hex
 * characters. The first 40 are random (160 bits). The last 24 are a mark: a
 * 96-bit HMAC of everything before them. So this server can tell its own
 * credentials from made-up ones without a database read, which is what the
 * rate limit of POST /api/mcp needs (routes/mcp.ts).
 *
 * The mark never authenticates: whether a credential is good is still decided
 * by its stored digest alone. One without a valid mark, minted before marks or
 * under an earlier JWT_SECRET, keeps working. It only shares its address's
 * rate limit.
 *
 * Same key construction as notify/push-later-token.ts, with its own purpose
 * string, so this key signs nothing else.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { resolveEffectiveJwtSecret } from "../auth.js";

const MARK_KEY = createHmac("sha256", resolveEffectiveJwtSecret())
  .update("mcp-credential-mark-v1")
  .digest();

/** API key, OAuth access token, OAuth refresh token. */
export type CredentialPrefix = "klorn_sk_" | "klorn_oat_" | "klorn_ort_";

const RANDOM_BYTES = 20;
const MARK_BYTES = 12;
/**
 * Every part is fixed or bounded, so a match costs the same however long the
 * input: the rate limit runs this on the raw header before it counts anything.
 */
const MARKED = /^(klorn_(?:sk|oat|ort)_[0-9a-f]{40})([0-9a-f]{24})$/;

const markOf = (unmarked: string): Buffer =>
  createHmac("sha256", MARK_KEY).update(unmarked).digest().subarray(0, MARK_BYTES);

/** A new credential: `prefix` and 64 hex characters. */
export function mintCredential(prefix: CredentialPrefix): string {
  const unmarked = `${prefix}${randomBytes(RANDOM_BYTES).toString("hex")}`;
  return `${unmarked}${markOf(unmarked).toString("hex")}`;
}

/** Whether this server minted the string. Says nothing about whether it is still good. */
export function hasServerMark(credential: string): boolean {
  const [, unmarked, mark] = MARKED.exec(credential) ?? [];
  if (!unmarked || !mark) return false;
  return timingSafeEqual(Buffer.from(mark, "hex"), markOf(unmarked));
}
