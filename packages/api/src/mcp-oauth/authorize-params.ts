/**
 * GET /authorize parameter checks for the MCP OAuth server (step A7).
 *
 * Two phases (RFC 6749 §4.1.2.1). `readClientParams` takes client_id and
 * redirect_uri; until the route has matched redirect_uri against the client's
 * registered URIs, an error must not redirect anywhere. After that,
 * `validateAuthorizationParams` checks the rest and its errors go back to the
 * registered URI. Its result is the complete request the decision will use:
 * nothing is read from the client again.
 */

import type { ApiKeyPermissionWire } from "@klorn/contract";
import type { OAuthClient } from "./clients.js";
import type { McpOAuthSettings } from "./config.js";
import { MCP_READ_SCOPE, MCP_WRITE_SCOPE, OFFLINE_ACCESS_SCOPE } from "./metadata.js";
import type { AuthorizationRequest } from "./pending-authorizations.js";

/** An S256 challenge is base64url(SHA-256) without padding: exactly 43 characters. */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const MAX_STATE_LENGTH = 2048;
const KNOWN_SCOPES = new Set([MCP_READ_SCOPE, MCP_WRITE_SCOPE, OFFLINE_ACCESS_SCOPE]);

export type AuthorizationErrorCode =
  | "invalid_request"
  | "unsupported_response_type"
  | "invalid_scope"
  | "invalid_target";

export type AuthorizationParamsResult =
  | { readonly ok: true; readonly request: AuthorizationRequest }
  | { readonly ok: false; readonly error: AuthorizationErrorCode; readonly state: string | null };

/** A query value that appeared exactly once as a non-empty string. */
function single(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function readClientParams(
  query: Record<string, unknown>,
): { readonly clientId: string; readonly redirectUri: string } | null {
  const clientId = single(query.client_id);
  const redirectUri = single(query.redirect_uri);
  return clientId && redirectUri ? { clientId, redirectUri } : null;
}

/** The state to echo: absent is null; repeated or oversized is refused. */
function readState(value: unknown): { readonly ok: boolean; readonly state: string | null } {
  if (value === undefined) return { ok: true, state: null };
  if (typeof value !== "string" || value.length > MAX_STATE_LENGTH)
    return { ok: false, state: null };
  return { ok: true, state: value };
}

/**
 * Requested scopes, or null when one is unknown. `mcp:write` counts only while
 * write tools exist; otherwise it is dropped (RFC 6749 §3.3 lets the server
 * grant less), so a client holding older metadata still gets a read grant.
 */
function readScopes(
  value: unknown,
  writeToolsEnabled: boolean,
): { readonly write: boolean; readonly offline: boolean } | null {
  if (value === undefined) return { write: false, offline: false };
  if (typeof value !== "string") return null;
  const scopes = value.split(" ").filter((s) => s.length > 0);
  if (scopes.some((s) => !KNOWN_SCOPES.has(s))) return null;
  return {
    write: writeToolsEnabled && scopes.includes(MCP_WRITE_SCOPE),
    offline: scopes.includes(OFFLINE_ACCESS_SCOPE),
  };
}

export function validateAuthorizationParams(
  query: Record<string, unknown>,
  ctx: {
    readonly client: OAuthClient;
    readonly redirectUri: string;
    readonly settings: McpOAuthSettings;
    readonly writeToolsEnabled: boolean;
  },
): AuthorizationParamsResult {
  const stateRead = readState(query.state);
  const state = stateRead.state;
  const fail = (error: AuthorizationErrorCode) => ({ ok: false as const, error, state });

  if (query.response_type !== "code") return fail("unsupported_response_type");
  if (!stateRead.ok) return fail("invalid_request");
  if (query.code_challenge_method !== "S256") return fail("invalid_request");
  const challenge = single(query.code_challenge);
  if (!challenge || !S256_CHALLENGE.test(challenge)) return fail("invalid_request");
  if (query.resource !== ctx.settings.resource) return fail("invalid_target");
  const scopes = readScopes(query.scope, ctx.writeToolsEnabled);
  if (!scopes) return fail("invalid_scope");

  const permissionRequested: ApiKeyPermissionWire = scopes.write ? "read_write" : "read";
  return {
    ok: true,
    request: {
      clientId: ctx.client.clientId,
      clientLabel: ctx.client.label,
      clientOperator: ctx.client.operator,
      redirectHost: ctx.client.redirectHost,
      redirectUri: ctx.redirectUri,
      state,
      codeChallenge: challenge,
      resource: ctx.settings.resource,
      permissionRequested,
      offlineAccess: scopes.offline,
    },
  };
}

/**
 * The client's registered redirect URI plus the response parameters and
 * `iss` (RFC 9207 — on every response, success and error alike). A null value
 * is left out.
 */
export function authorizationResponseUrl(
  redirectUri: string,
  issuer: string,
  params: Readonly<Record<string, string | null>>,
): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.append(name, value);
  }
  url.searchParams.append("iss", issuer);
  return url.href;
}
