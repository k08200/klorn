/**
 * The browser binding cookie of the MCP OAuth flow (step A7).
 *
 * GET /authorize runs on the API host in the browser that started the flow
 * and sets this cookie; the consent page on the web app calls the API with
 * `credentials: "include"`. The two hosts share a site (klorn.ai), so even a
 * SameSite=Strict cookie travels on those calls, and a consent link opened in
 * any other browser arrives without it.
 *
 * `__Host-`: the browser accepts it only with Secure, Path=/ and no Domain, so
 * no other host under klorn.ai can plant ("toss") a Domain-scoped cookie of the
 * same name that would bind a victim's browser to an attacker's flow.
 * `__Secure-` with a narrower path would not stop that. HttpOnly, so page
 * script never sees it; it only ever reaches the API host.
 */

import { PENDING_AUTHORIZATION_TTL_MS } from "./pending-authorizations.js";

export const BINDING_COOKIE = "__Host-klorn-mcp-oauth";
const BINDING_VALUE = /^[0-9a-f]{64}$/;

const ATTRIBUTES = "Path=/; HttpOnly; Secure; SameSite=Strict";

export function setBindingCookie(binding: string): string {
  const maxAge = Math.floor(PENDING_AUTHORIZATION_TTL_MS / 1000);
  return `${BINDING_COOKIE}=${binding}; Max-Age=${maxAge}; ${ATTRIBUTES}`;
}

export function clearBindingCookie(): string {
  return `${BINDING_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;
}

/** The binding from a Cookie header, if exactly one well-formed value is present. */
export function readBindingCookie(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const values = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${BINDING_COOKIE}=`))
    .map((part) => part.slice(BINDING_COOKIE.length + 1));
  if (values.length !== 1) return undefined;
  return BINDING_VALUE.test(values[0]) ? values[0] : undefined;
}
