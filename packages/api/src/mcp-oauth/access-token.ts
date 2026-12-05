/**
 * An MCP OAuth access token as the principal of a POST /api/mcp request (step
 * A7 PR 4). It is never a session: requireAuth accepts only session JWTs.
 */

import {
  effectivePermission,
  grantKeyId,
  lastUsedNeedsBump,
  type McpPrincipal,
} from "../mcp/principal.js";
import { captureDbFailure } from "../report-db-failure.js";
import { isAllowedOAuthClient } from "./clients.js";
import type { McpOAuthSettings } from "./config.js";
import { findGrantByAccessToken, recordGrantUse } from "./grants.js";

/**
 * Null unless the token is an unexpired access token of a live grant, held by a
 * client still on the allowlist, for the resource this server serves now. All
 * of it is checked on every call, so a connection ends with the next one.
 */
export async function authenticateAccessToken(
  token: string,
  settings: McpOAuthSettings,
  now = new Date(),
): Promise<McpPrincipal | null> {
  const grant = await findGrantByAccessToken(token, now);
  if (!grant) return null;
  if (!isAllowedOAuthClient(grant.clientId) || grant.resource !== settings.resource) return null;

  if (lastUsedNeedsBump(grant.lastUsedAt, now)) {
    // Not awaited: display metadata must never slow or fail a request.
    void recordGrantUse(grant.id, now).catch((err: unknown) =>
      captureDbFailure("[MCP-OAUTH] grant last-used update failed", err, {
        tags: { scope: "mcp-oauth.last-used" },
        extra: { grantId: grant.id },
      }),
    );
  }
  return {
    userId: grant.userId,
    keyId: grantKeyId(grant.id),
    permission: effectivePermission(grant.permission),
  };
}
