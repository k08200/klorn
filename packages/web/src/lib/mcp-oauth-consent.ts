// The pure half of /oauth/consent (step A7, docs/mcp/oauth-authorization-
// server.md): where the consent API lives, reading the request handle from the
// fragment, and what each API answer means for the page. Free of React and
// Next imports so packages/api can test it (the web package has no unit-test
// runner).

import { createPendingHandleStore } from "./pending-handle-store";

/**
 * The page talks only to this origin, from the build switch
 * NEXT_PUBLIC_MCP_OAUTH_API_URL — never from the URL. The browser binding
 * cookie lives on the OAuth issuer host (api.klorn.ai), which is same-site with
 * the web app; production's API base (klorn-api.onrender.com) is another site,
 * where the cookie would never be sent. Taking the host from the link instead
 * would hand the session token to whoever wrote the link.
 */
export function mcpOAuthApiBase(
  raw: string | undefined,
  opts: { readonly allowLoopbackHttp: boolean },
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
  if (url.protocol === "https:") return value;
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  return url.protocol === "http:" && opts.allowLoopbackHttp && loopback ? value : null;
}

const HANDLE_FRAGMENT = /^#request=([0-9a-f]{64})$/;

/** The handle in a `#request=<64 hex>` fragment, or null for anything else. */
export function readConsentHandle(hash: string): string | null {
  return HANDLE_FRAGMENT.exec(hash)?.[1] ?? null;
}

/** Kept while the user signs in; the API parks the request for ten minutes. */
export const MCP_CONSENT_STORAGE_KEY = "klorn-pending-mcp-consent";
export const MCP_CONSENT_MAX_AGE_MS = 10 * 60 * 1000;
export const consentHandles = createPendingHandleStore(
  MCP_CONSENT_STORAGE_KEY,
  MCP_CONSENT_MAX_AGE_MS,
);

/** The existing web sign-in, told to return here. */
export const MCP_CONSENT_SIGN_IN_HREF = `/login?next=${encodeURIComponent("/oauth/consent")}`;

export type ConsentPermission = "read" | "read_write";

export interface ConsentDetails {
  readonly client: {
    readonly label: string;
    readonly operator: string;
    readonly redirectHost: string;
  };
  readonly permissionRequested: ConsentPermission;
  readonly account: { readonly email: string };
  readonly consentVersion: string;
}

/** Every answer that is not "show the screen" or "leave for the client". */
export type ConsentProblem =
  | { readonly kind: "signIn" }
  | { readonly kind: "wrongBrowser" }
  | { readonly kind: "needsPro" }
  | { readonly kind: "expired" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "failed" };

export type ConsentViewOutcome =
  | { readonly kind: "ready"; readonly details: ConsentDetails }
  | ConsentProblem;
export type DecisionOutcome = { readonly kind: "navigate"; readonly url: string } | ConsentProblem;

function fieldOf(value: unknown, field: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[field]
    : undefined;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 320;
}

/** A failed answer's meaning, from its status and the API's `code`. */
function problemOf(status: number, body: unknown): ConsentProblem {
  const code = fieldOf(body, "code");
  if (status === 401) return { kind: "signIn" };
  if (status === 403 && code === "WRONG_BROWSER") return { kind: "wrongBrowser" };
  if (status === 403 && code === "ENTITLEMENT_REQUIRED") return { kind: "needsPro" };
  if (status === 404 && code === "REQUEST_NOT_FOUND") return { kind: "expired" };
  // A 404 without our code is the server's own: the feature is switched off.
  if (status === 404) return { kind: "unavailable" };
  return { kind: "failed" };
}

function readDetails(body: unknown): ConsentDetails | null {
  const client = fieldOf(body, "client");
  const label = fieldOf(client, "label");
  const operator = fieldOf(client, "operator");
  const redirectHost = fieldOf(client, "redirectHost");
  const permission = fieldOf(body, "permissionRequested");
  const email = fieldOf(fieldOf(body, "account"), "email");
  const consentVersion = fieldOf(body, "consentVersion");
  if (![label, operator, redirectHost, email, consentVersion].every(isText)) return null;
  if (permission !== "read" && permission !== "read_write") return null;
  return {
    client: {
      label: label as string,
      operator: operator as string,
      redirectHost: redirectHost as string,
    },
    permissionRequested: permission,
    account: { email: email as string },
    consentVersion: consentVersion as string,
  };
}

/** What GET /api/mcp-oauth/requests/:handle answered. */
export function consentViewOutcome(status: number, body: unknown): ConsentViewOutcome {
  if (status !== 200) return problemOf(status, body);
  const details = readDetails(body);
  return details ? { kind: "ready", details } : { kind: "failed" };
}

/**
 * What POST .../decision answered. The page leaves only for an https URL on the
 * client's own redirect host (the one the screen showed): the server builds the
 * URL from the client's registered redirect URI, and this keeps a response that
 * says otherwise from becoming an open redirect.
 */
export function decisionOutcome(
  status: number,
  body: unknown,
  redirectHost: string,
): DecisionOutcome {
  if (status !== 200) return problemOf(status, body);
  const redirectTo = fieldOf(body, "redirectTo");
  if (typeof redirectTo !== "string") return { kind: "failed" };
  let url: URL;
  try {
    url = new URL(redirectTo);
  } catch {
    return { kind: "failed" };
  }
  const safe =
    url.protocol === "https:" &&
    url.hostname === redirectHost &&
    url.port === "" &&
    url.username === "" &&
    url.password === "";
  return safe ? { kind: "navigate", url: url.href } : { kind: "failed" };
}
