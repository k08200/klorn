/**
 * Issuer and endpoint URLs for the MCP OAuth authorisation server (step A7,
 * docs/mcp/oauth-authorization-server.md).
 *
 * Claude and ChatGPT compare the AS metadata `issuer`, the PRM
 * `authorization_servers` entry and the RFC 9207 `iss` response parameter as
 * exact strings, with no normalisation. So the configured issuer must already
 * be a canonical origin (scheme, lowercase host, no default port, no path, no
 * trailing slash), and every other URL is derived from that one string. A value
 * that is not exactly its own origin is refused rather than repaired: silently
 * rewriting it would publish a different string from the one the operator set.
 */

import { mcpOAuthEnabled } from "../config.js";
import { isDevOrTestEnv } from "../env.js";

/** Where POST /api/mcp is mounted; the OAuth resource is `<issuer>` + this. */
export const MCP_RESOURCE_PATH = "/api/mcp";
/** Prefix of the authorize / token / revoke / consent routes. */
export const MCP_OAUTH_ROUTE_PREFIX = "/api/mcp-oauth";
/** RFC 9728 well-known prefix; the path-suffixed form appends MCP_RESOURCE_PATH. */
export const PROTECTED_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";
/** RFC 8414 well-known path for an issuer with no path component. */
export const AUTHORIZATION_SERVER_METADATA_PATH = "/.well-known/oauth-authorization-server";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);

export interface McpOAuthSettings {
  readonly issuer: string;
  readonly resource: string;
  readonly protectedResourceMetadataUrl: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint: string;
  /** The web app's consent page; GET /authorize sends the browser there. */
  readonly consentPageUrl: string;
}

/** Where the web app runs when WEB_URL is unset in development and test (other flows agree). */
const DEV_WEB_URL = "http://localhost:8001";
export const CONSENT_PAGE_PATH = "/oauth/consent";

/**
 * The consent page URL under WEB_URL (the web app's base, as the login and
 * link flows use it), or null when WEB_URL is missing outside development and
 * test, unparsable, or not https (loopback http allowed in development).
 */
export function consentPageUrl(
  raw: string | undefined,
  opts: { allowLoopbackHttp: boolean },
): string | null {
  const value = (raw ?? "").trim() || (opts.allowLoopbackHttp ? DEV_WEB_URL : "");
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  const loopbackHttp =
    url.protocol === "http:" && opts.allowLoopbackHttp && LOOPBACK_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !loopbackHttp) return null;
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}${CONSENT_PAGE_PATH}`;
}

/**
 * The issuer if `raw` is exactly an https origin (or a loopback http origin
 * when `allowLoopbackHttp`), else null.
 */
export function parseIssuer(
  raw: string | undefined,
  opts: { allowLoopbackHttp: boolean },
): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.origin !== value) return null;
  // `https://api.klorn.ai.` is its own origin but a different string from the
  // host clients are given; refuse it rather than publish a near-miss issuer.
  if (url.hostname.endsWith(".")) return null;
  if (url.protocol === "https:") return value;
  if (url.protocol === "http:" && opts.allowLoopbackHttp && LOOPBACK_HOSTS.has(url.hostname)) {
    return value;
  }
  return null;
}

/**
 * The live settings, or null while the server must stay dark (flag off, or
 * MCP_OAUTH_ISSUER or WEB_URL unusable). Read per request so a flip needs no
 * redeploy.
 */
export function mcpOAuthSettings(): McpOAuthSettings | null {
  if (!mcpOAuthEnabled()) return null;
  // Fails closed: an unset or unexpected NODE_ENV counts as a real deployment.
  const allowLoopbackHttp = isDevOrTestEnv();
  const issuer = parseIssuer(process.env.MCP_OAUTH_ISSUER, { allowLoopbackHttp });
  const consent = consentPageUrl(process.env.WEB_URL, { allowLoopbackHttp });
  if (!issuer || !consent) return null;
  return {
    consentPageUrl: consent,
    issuer,
    resource: `${issuer}${MCP_RESOURCE_PATH}`,
    protectedResourceMetadataUrl: `${issuer}${PROTECTED_RESOURCE_METADATA_PATH}${MCP_RESOURCE_PATH}`,
    authorizationEndpoint: `${issuer}${MCP_OAUTH_ROUTE_PREFIX}/authorize`,
    tokenEndpoint: `${issuer}${MCP_OAUTH_ROUTE_PREFIX}/token`,
    revocationEndpoint: `${issuer}${MCP_OAUTH_ROUTE_PREFIX}/revoke`,
  };
}
