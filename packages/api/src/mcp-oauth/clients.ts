/**
 * OAuth client identification for the MCP authorisation server (step A7,
 * docs/mcp/oauth-authorization-server.md): Client ID Metadata Documents
 * (CIMD) against a closed allowlist. There is no dynamic registration.
 *
 * A client_id is accepted only if it is one of the exact URLs below. Only then
 * is its document fetched, so the fetch never reaches a host we did not name;
 * it still goes through the SSRF-safe agent, follows no redirect, and reads at
 * most MAX_DOCUMENT_BYTES within FETCH_TIMEOUT_MS.
 *
 * The document is held to the spec's MUSTs (client_id equal to the URL,
 * client_name and redirect_uris present) plus two pins of our own: redirect
 * URIs must be https on the client's allowlisted host (others are dropped),
 * and the client must be able to use `none`, the only token endpoint auth
 * method we offer. The consent screen shows `label` and `redirectHost` from
 * this file, never the document's self-asserted client_name.
 */

import { request as httpsRequest } from "node:https";
import type { Readable } from "node:stream";
import { ssrfSafeHttpsAgent } from "../notify/ssrf-safe-agent.js";
import { logDbFailure } from "../report-db-failure.js";

/** A failure of our own, named by a code the failure reporters print (no message text). */
function fetchFailure(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export interface AllowedOAuthClient {
  /** The exact CIMD URL the client sends as client_id. */
  readonly clientId: string;
  /** The only host its redirect URIs may use. */
  readonly redirectHost: string;
  /** What the consent screen and the connected-apps list call it. */
  readonly label: string;
  /** Who runs the client. The consent screen names them as the recipient of the data. */
  readonly operator: string;
}

// Sources (2026-11-29): claude.com/docs/connectors/building/authentication and
// enterprise-managed-auth; developers.openai.com/apps-sdk/build/auth. ChatGPT
// uses this fixed client_id only because we send `iss` on every authorisation
// response. Claude Code (loopback redirects) is deliberately absent: it
// connects with an API key today.
export const ALLOWED_OAUTH_CLIENTS: readonly AllowedOAuthClient[] = [
  {
    clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
    redirectHost: "claude.ai",
    label: "Claude",
    operator: "Anthropic",
  },
  {
    clientId: "https://chatgpt.com/oauth/client.json",
    redirectHost: "chatgpt.com",
    label: "ChatGPT",
    operator: "OpenAI",
  },
];

/** Whether a client_id is on the allowlist, by exact string. */
export function isAllowedOAuthClient(clientId: string): boolean {
  return ALLOWED_OAUTH_CLIENTS.some((client) => client.clientId === clientId);
}

export interface OAuthClient extends AllowedOAuthClient {
  readonly redirectUris: readonly string[];
}

export type ResolveOAuthClientError =
  | "unknown_client"
  | "invalid_client_metadata"
  | "client_metadata_unavailable";

export type ResolveOAuthClientResult =
  | { readonly ok: true; readonly client: OAuthClient }
  | { readonly ok: false; readonly error: ResolveOAuthClientError };

export interface ClientDocumentResponse {
  readonly status: number;
  readonly body: string;
  readonly cacheControl?: string;
}

export interface ResolveOAuthClientDeps {
  readonly fetchDocument?: (url: string) => Promise<ClientDocumentResponse>;
  readonly now?: () => number;
}

export const MAX_DOCUMENT_BYTES = 16 * 1024;
const FETCH_TIMEOUT_MS = 5_000;
// Both clients serve max-age=300 (checked 2026-11-29). Capping there too means a
// bad document published upstream lives here for five minutes at most.
const DEFAULT_CACHE_MS = 5 * 60_000;
const MAX_CACHE_MS = 5 * 60_000;
const MAX_REDIRECT_URIS_READ = 20;
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_CLIENT_NAME_LENGTH = 200;

/**
 * A failed fetch or a refused document is remembered briefly too: GET
 * /authorize is unauthenticated, and without this every request while the
 * client's host is down (or slow) would be one more outbound fetch.
 */
const FAILURE_CACHE_MS = 30_000;

const cache = new Map<
  string,
  { readonly result: ResolveOAuthClientResult; readonly expiresAt: number }
>();
const inflight = new Map<string, Promise<ResolveOAuthClientResult>>();

/** Test hook: forget cached documents and pending fetches. */
export function clearOAuthClientCache(): void {
  cache.clear();
  inflight.clear();
}

/** The allowlisted client for this client_id, its document fetched and validated. */
export async function resolveOAuthClient(
  clientId: string,
  deps: ResolveOAuthClientDeps = {},
): Promise<ResolveOAuthClientResult> {
  const allowed = ALLOWED_OAUTH_CLIENTS.find((c) => c.clientId === clientId);
  if (!allowed) return { ok: false, error: "unknown_client" };

  const now = deps.now ?? Date.now;
  const cached = cache.get(clientId);
  if (cached && cached.expiresAt > now()) return cached.result;

  const pending = inflight.get(clientId);
  if (pending) return pending;
  const lookup = fetchAndValidate(allowed, deps.fetchDocument ?? fetchClientDocument, now);
  inflight.set(clientId, lookup);
  try {
    return await lookup;
  } finally {
    inflight.delete(clientId);
  }
}

async function fetchAndValidate(
  allowed: AllowedOAuthClient,
  fetchDocument: (url: string) => Promise<ClientDocumentResponse>,
  now: () => number,
): Promise<ResolveOAuthClientResult> {
  const remember = (result: ResolveOAuthClientResult, lifetimeMs: number) => {
    if (lifetimeMs > 0) cache.set(allowed.clientId, { result, expiresAt: now() + lifetimeMs });
    return result;
  };
  let response: ClientDocumentResponse;
  try {
    response = await fetchDocument(allowed.clientId);
  } catch (error) {
    // SSRF block, timeout, TLS failure and oversize body all land here; the
    // error code (ESSRFBLOCKED, ECONNRESET, CIMD_TIMEOUT, …) tells them apart.
    logDbFailure("[MCP-OAUTH] client metadata fetch failed", error, {
      level: "warn",
      ids: { client: allowed.label },
    });
    return remember({ ok: false, error: "client_metadata_unavailable" }, FAILURE_CACHE_MS);
  }
  const client = response.status === 200 ? parseClientDocument(allowed, response.body) : null;
  if (!client) {
    console.warn(
      `[MCP-OAUTH] client metadata rejected for ${allowed.clientId} (HTTP ${response.status})`,
    );
    return remember({ ok: false, error: "invalid_client_metadata" }, FAILURE_CACHE_MS);
  }
  return remember({ ok: true, client }, cacheLifetimeMs(response.cacheControl));
}

/** The validated client, or null when the document breaks a rule. */
function parseClientDocument(allowed: AllowedOAuthClient, body: string): OAuthClient | null {
  let doc: unknown;
  try {
    doc = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) return null;
  const fields = doc as Record<string, unknown>;

  if (fields.client_id !== allowed.clientId) return null;
  if (!isUsableClientName(fields.client_name)) return null;
  if (!supportsPublicClientAuth(fields)) return null;
  if (!Array.isArray(fields.redirect_uris)) return null;

  const redirectUris = fields.redirect_uris
    .slice(0, MAX_REDIRECT_URIS_READ)
    .filter((uri): uri is string => isPinnedRedirectUri(uri, allowed.redirectHost));
  if (redirectUris.length === 0) return null;
  return { ...allowed, redirectUris };
}

function isUsableClientName(value: unknown): boolean {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= MAX_CLIENT_NAME_LENGTH
  );
}

/**
 * True when the client can use `none`. RFC 7591 defaults an absent
 * token_endpoint_auth_method to client_secret_basic; ChatGPT also publishes the
 * list of methods it supports and uses the intersection with ours.
 */
function supportsPublicClientAuth(fields: Record<string, unknown>): boolean {
  if (fields.token_endpoint_auth_method === "none") return true;
  const supported = fields.token_endpoint_auth_methods_supported;
  return Array.isArray(supported) && supported.includes("none");
}

/**
 * https on the pinned host, no port, credentials or fragment — and already in
 * canonical form (`href` equal to the raw string). The canonical check refuses
 * every string the WHATWG parser would quietly rewrite (`https:claude.ai/x`,
 * backslashes, fullwidth dots, IDN, uppercase, embedded tabs or CR/LF), so the
 * exact-match comparison and the Location header later see one unambiguous
 * string.
 */
function isPinnedRedirectUri(value: unknown, host: string): boolean {
  if (typeof value !== "string" || value.length > MAX_REDIRECT_URI_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.href === value &&
    url.protocol === "https:" &&
    url.hostname === host &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === ""
  );
}

/** How long to keep a good document: its max-age, at most five minutes (also the default). */
function cacheLifetimeMs(cacheControl: string | undefined): number {
  if (!cacheControl) return DEFAULT_CACHE_MS;
  const directives = cacheControl
    .toLowerCase()
    .split(",")
    .map((d) => d.trim());
  if (directives.includes("no-store") || directives.includes("no-cache")) return 0;
  const maxAge = directives.find((d) => d.startsWith("max-age="));
  if (!maxAge) return DEFAULT_CACHE_MS;
  const seconds = Number(maxAge.slice("max-age=".length));
  if (!Number.isFinite(seconds)) return DEFAULT_CACHE_MS;
  if (seconds <= 0) return 0;
  return Math.min(Math.floor(seconds) * 1000, MAX_CACHE_MS);
}

/**
 * The whole stream as UTF-8, or a rejection once it passes `maxBytes`, errors,
 * or closes before `end` (a dropped socket must not leave the promise — and
 * the in-flight entry waiting on it — pending forever).
 */
export function readCappedBody(stream: Readable, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let ended = false;
    stream.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > maxBytes) {
        stream.destroy();
        reject(fetchFailure("CIMD_TOO_LARGE", "client metadata document too large"));
        return;
      }
      chunks.push(buffer);
    });
    stream.on("end", () => {
      ended = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    stream.on("error", reject);
    stream.on("close", () => {
      if (!ended) {
        reject(
          fetchFailure("CIMD_CLOSED_EARLY", "client metadata response closed before it ended"),
        );
      }
    });
  });
}

/** A plain product name: both hosts sit behind bot-mitigating CDNs. No user data. */
const FETCH_USER_AGENT = "Klorn-MCP-OAuth/1.0 (+https://klorn.ai)";

/** GET over the SSRF-safe agent: no redirects (node:https never follows them), one deadline. */
export function fetchClientDocument(url: string): Promise<ClientDocumentResponse> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(url, {
      method: "GET",
      agent: ssrfSafeHttpsAgent,
      headers: { accept: "application/json", "user-agent": FETCH_USER_AGENT },
    });
    // Rejects itself as well as destroying the request: settling must not depend
    // on the socket emitting an event after destroy.
    const deadline = setTimeout(() => {
      const error = fetchFailure("CIMD_TIMEOUT", "client metadata fetch timed out");
      req.destroy(error);
      reject(error);
    }, FETCH_TIMEOUT_MS);
    const fail = (error: Error) => {
      clearTimeout(deadline);
      reject(error);
    };
    req.on("response", (res) => {
      readCappedBody(res, MAX_DOCUMENT_BYTES)
        .then((body) => {
          clearTimeout(deadline);
          resolve({
            status: res.statusCode ?? 0,
            body,
            cacheControl: res.headers["cache-control"],
          });
        })
        .catch(fail);
    });
    req.on("error", fail);
    req.end();
  });
}
