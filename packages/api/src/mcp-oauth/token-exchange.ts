/**
 * What the token and revocation endpoints do with a well-formed request (step
 * A7 PR 3; "Security requirements" in docs/mcp/oauth-authorization-server.md).
 */

import crypto from "node:crypto";
import type { ApiKeyPermissionWire } from "@klorn/contract";
import { mcpWriteToolsEnabled } from "../config.js";
import { noteAppConnected } from "../notify/app-connected-notice.js";
import { isDataWipeFenceError } from "../privacy/data-wipe-fence-error.js";
import { captureError } from "../sentry.js";
import {
  type AuthorizationCodeGrant,
  authorizationCodeReplayed,
  redeemAuthorizationCode,
} from "./authorization-codes.js";
import { mayUseMcp } from "./entitlement.js";
import {
  createGrant,
  findToken,
  type IssuedTokens,
  revokeGrant,
  rotateRefreshToken,
} from "./grants.js";
import { OFFLINE_ACCESS_SCOPE, resourceScopes } from "./metadata.js";
import type {
  AuthorizationCodeRequest,
  RefreshTokenRequest,
  TokenErrorCode,
} from "./token-params.js";
import { ACCESS_TOKEN_TTL_SECONDS, REFRESH_REUSE_GRACE_MS } from "./tokens.js";

export interface TokenResponse {
  readonly access_token: string;
  readonly token_type: "Bearer";
  readonly expires_in: number;
  readonly scope: string;
  readonly refresh_token?: string;
}

export type TokenOutcome =
  | { readonly ok: true; readonly response: TokenResponse }
  | { readonly ok: false; readonly error: TokenErrorCode; readonly description?: string };

const refuse = (error: TokenErrorCode, description?: string): TokenOutcome => ({
  ok: false,
  error,
  description,
});
const NO_SUBSCRIPTION = "An active Klorn subscription is required.";

/** RFC 7636 §4.1. */
const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;

function verifierMatches(verifier: string, challenge: string): boolean {
  if (!CODE_VERIFIER.test(verifier)) return false;
  return crypto.createHash("sha256").update(verifier).digest("base64url") === challenge;
}

/** Bound to the resource this server serves now, and to any the client names. */
function resourceMatches(granted: string, requested: string | null, served: string): boolean {
  return granted === served && (requested === null || requested === granted);
}

/** The scope the tokens carry today: write only while write tools are on, as for API keys. */
function tokenResponse(tokens: IssuedTokens, permission: ApiKeyPermissionWire): TokenOutcome {
  const scopes = resourceScopes(permission === "read_write" && mcpWriteToolsEnabled());
  const base = {
    access_token: tokens.accessToken,
    token_type: "Bearer" as const,
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
  };
  if (!tokens.refreshToken) return { ok: true, response: { ...base, scope: scopes.join(" ") } };
  const scope = [...scopes, OFFLINE_ACCESS_SCOPE].join(" ");
  return { ok: true, response: { ...base, scope, refresh_token: tokens.refreshToken } };
}

/**
 * Revoke a grant whose code or refresh token came back. A credential used
 * twice means someone else may hold it, so it is reported, once per grant and
 * by ids only.
 */
async function revokeAfterReplay(
  credential: "code" | "refresh token",
  grantId: string,
  now: Date,
): Promise<void> {
  if (!(await revokeGrant(grantId, now))) return;
  console.warn(`[MCP-OAUTH] a ${credential} was replayed; grant ${grantId} revoked`);
  captureError(new Error(`MCP OAuth ${credential} replayed; grant revoked`), {
    tags: { scope: "mcp-oauth.replay" },
    extra: { grantId },
  });
}

function boundToRequest(
  approved: AuthorizationCodeGrant,
  request: AuthorizationCodeRequest,
): boolean {
  return (
    approved.clientId === request.clientId &&
    (request.redirectUri === null || request.redirectUri === approved.redirectUri) &&
    verifierMatches(request.codeVerifier, approved.codeChallenge)
  );
}

/** Null when the data-wipe fence refused it: the approval predates the wipe. */
async function createGrantUnlessWiped(
  grantId: string,
  approved: AuthorizationCodeGrant,
  now: Date,
): Promise<IssuedTokens | null> {
  try {
    return await createGrant(grantId, approved, now);
  } catch (err) {
    if (isDataWipeFenceError(err)) return null;
    throw err;
  }
}

/** grant_type=authorization_code. Any attempt spends the code, a wrong one included. */
export async function exchangeAuthorizationCode(
  request: AuthorizationCodeRequest,
  servedResource: string,
  now = new Date(),
): Promise<TokenOutcome> {
  const redeemed = redeemAuthorizationCode(request.code, now.getTime());
  if (!redeemed.ok) {
    if (redeemed.replayedGrantId) await revokeAfterReplay("code", redeemed.replayedGrantId, now);
    return refuse("invalid_grant");
  }
  const { grant: approved, grantId } = redeemed;
  if (!boundToRequest(approved, request)) return refuse("invalid_grant");
  if (!resourceMatches(approved.resource, request.resource, servedResource)) {
    return refuse("invalid_target");
  }
  if (!(await mayUseMcp(approved.userId))) return refuse("invalid_grant", NO_SUBSCRIPTION);

  const tokens = await createGrantUnlessWiped(grantId, approved, now);
  if (!tokens) return refuse("invalid_grant");
  // A replay during the insert found no grant to revoke, so it is ended here.
  // One that arrives after this check finds the committed row.
  if (authorizationCodeReplayed(request.code, now.getTime())) {
    await revokeAfterReplay("code", grantId, now);
    return refuse("invalid_grant");
  }
  // After that check, so it does not announce a connection the check just
  // ended. Not awaited: the code is spent, so if a slow notice made the app
  // give up waiting, the user would have to connect it again.
  void noteAppConnected({
    userId: approved.userId,
    grantId,
    name: approved.clientLabel,
    permission: approved.permission,
  });
  return tokenResponse(tokens, approved.permission);
}

/**
 * grant_type=refresh_token. Every check that can fail without proving theft
 * comes before the rotation, so a refused request never spends the token.
 */
export async function refreshGrant(
  request: RefreshTokenRequest,
  servedResource: string,
  now = new Date(),
): Promise<TokenOutcome> {
  const stored = await findToken(request.refreshToken);
  if (stored?.kind !== "refresh") return refuse("invalid_grant");
  const { grant } = stored;
  if (grant.clientId !== request.clientId || grant.revokedAt) return refuse("invalid_grant");
  // Before the expiry check: a thief's rotated chain outlives the stolen token.
  // Its row is evidence until the grant's next refresh after it expired drops it.
  if (stored.rotatedAt) {
    if (now.getTime() - stored.rotatedAt.getTime() > REFRESH_REUSE_GRACE_MS) {
      await revokeAfterReplay("refresh token", grant.id, now);
    }
    return refuse("invalid_grant");
  }
  if (stored.expiresAt <= now) return refuse("invalid_grant");
  if (!resourceMatches(grant.resource, request.resource, servedResource)) {
    return refuse("invalid_target");
  }
  if (!(await mayUseMcp(grant.userId))) return refuse("invalid_grant", NO_SUBSCRIPTION);

  const tokens = await rotateRefreshToken(stored, now);
  return tokens ? tokenResponse(tokens, grant.permission) : refuse("invalid_grant");
}

/**
 * RFC 7009. Holding a token is the authority to end its grant, whichever of the
 * two it is (§2.1 lets an access token take its refresh token along); an
 * expired one no longer has that authority. Nothing is returned, so the answer
 * never says whether the token existed.
 */
export async function revokeByToken(token: string, now = new Date()): Promise<void> {
  const stored = await findToken(token);
  if (!stored || stored.expiresAt <= now) return;
  await revokeGrant(stored.grant.id, now);
}
