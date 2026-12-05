/**
 * What the two credentials of POST /api/mcp share: an API key (api-keys.ts)
 * and an OAuth access token (mcp-oauth/access-token.ts).
 */

import type { ApiKeyPermissionWire } from "@klorn/contract";
import { mcpWriteToolsEnabled } from "../config.js";

/** Who an authenticated request acts as. */
export interface McpPrincipal {
  readonly userId: string;
  /** The ApiKey id, or grantKeyId's. The write audit and set_tier record it. */
  readonly keyId: string;
  /** The effective permission (effectivePermission), not the stored one. */
  readonly permission: ApiKeyPermissionWire;
}

/** The keyId of an app connected through MCP OAuth. */
export const grantKeyId = (grantId: string): string => `oauth:${grantId}`;

/** How old a stored lastUsedAt may get before a request updates it. */
const LAST_USED_BUMP_MS = 5 * 60_000;

/**
 * lastUsedAt is display metadata at minute granularity, so it is throttled: an
 * MCP client polling every few seconds must not turn authentication into one
 * database write per request.
 */
export function lastUsedNeedsBump(lastUsedAt: Date | null, now: Date): boolean {
  return !lastUsedAt || now.getTime() - lastUsedAt.getTime() > LAST_USED_BUMP_MS;
}

/** The token in a Bearer Authorization header, or null. */
export function bearerToken(header: string | undefined): string | null {
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length).trim() || null;
}

/**
 * read_write only when the stored value is exactly read_write AND
 * MCP_WRITE_TOOLS_ENABLED is on right now. With the flag off, every credential
 * acts as read, so turning it off revokes write use at once. Anything
 * unexpected is read.
 */
export function effectivePermission(stored: string): ApiKeyPermissionWire {
  return stored === "read_write" && mcpWriteToolsEnabled() ? "read_write" : "read";
}
