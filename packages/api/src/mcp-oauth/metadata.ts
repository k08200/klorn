/**
 * Discovery documents for the MCP OAuth authorisation server (step A7,
 * docs/mcp/oauth-authorization-server.md).
 *
 * The fields here are the ones Claude and ChatGPT gate on:
 *  - `client_id_metadata_document_supported` plus `none` as the only token
 *    endpoint auth method: Claude uses CIMD only with both, and ChatGPT uses
 *    the intersection of methods. No `registration_endpoint`: no DCR.
 *  - `code_challenge_methods_supported: ["S256"]`: clients must refuse a
 *    server without it.
 *  - `authorization_response_iss_parameter_supported`: every authorisation
 *    response carries `iss` (RFC 9207). ChatGPT uses its fixed client_id and
 *    redirect only when this holds.
 *  - `offline_access` in the AS scopes (refresh tokens) but never in PRM, as
 *    the MCP spec asks.
 */

import type { McpOAuthSettings } from "./config.js";

export const MCP_READ_SCOPE = "mcp:read";
export const MCP_WRITE_SCOPE = "mcp:write";
export const OFFLINE_ACCESS_SCOPE = "offline_access";

/** Resource scopes on offer; `mcp:write` only while write tools can be used at all. */
export function resourceScopes(writeToolsEnabled: boolean): string[] {
  return writeToolsEnabled ? [MCP_READ_SCOPE, MCP_WRITE_SCOPE] : [MCP_READ_SCOPE];
}

/** RFC 8414 authorisation server metadata. */
export function authorizationServerMetadata(
  settings: McpOAuthSettings,
  writeToolsEnabled: boolean,
): Record<string, unknown> {
  return {
    issuer: settings.issuer,
    authorization_endpoint: settings.authorizationEndpoint,
    token_endpoint: settings.tokenEndpoint,
    revocation_endpoint: settings.revocationEndpoint,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...resourceScopes(writeToolsEnabled), OFFLINE_ACCESS_SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/**
 * The WWW-Authenticate value of a 401 from POST /api/mcp: where a client finds
 * the server to sign in with (RFC 9728 §5.1). `error` only when a token was
 * presented (RFC 6750 §3.1). No `scope`, so clients ask for the
 * `scopes_supported` below.
 */
export function bearerChallenge(settings: McpOAuthSettings, tokenPresented: boolean): string {
  const metadata = `Bearer resource_metadata="${settings.protectedResourceMetadataUrl}"`;
  return tokenPresented ? `${metadata}, error="invalid_token"` : metadata;
}

/** RFC 9728 protected resource metadata for POST /api/mcp. */
export function protectedResourceMetadata(
  settings: McpOAuthSettings,
  writeToolsEnabled: boolean,
): Record<string, unknown> {
  return {
    resource: settings.resource,
    authorization_servers: [settings.issuer],
    scopes_supported: resourceScopes(writeToolsEnabled),
    bearer_methods_supported: ["header"],
    resource_name: "Klorn",
  };
}
