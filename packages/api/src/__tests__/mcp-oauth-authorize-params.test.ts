/**
 * Step A7 PR 2 — validating GET /authorize.
 *
 * Two phases, as RFC 6749 §4.1.2.1 requires: a missing client_id or a
 * redirect_uri that is not one of the client's registered URIs is answered
 * without redirecting (the redirect target itself is untrusted); every later
 * error goes back to the registered redirect_uri with `error`, `state` and
 * `iss`. Everything the decision needs later is fixed here.
 */

import { describe, expect, it } from "vitest";
import {
  authorizationResponseUrl,
  readClientParams,
  validateAuthorizationParams,
} from "../mcp-oauth/authorize-params.js";
import type { OAuthClient } from "../mcp-oauth/clients.js";
import type { McpOAuthSettings } from "../mcp-oauth/config.js";

const SETTINGS: McpOAuthSettings = {
  issuer: "https://api.klorn.ai",
  resource: "https://api.klorn.ai/api/mcp",
  protectedResourceMetadataUrl: "https://api.klorn.ai/.well-known/oauth-protected-resource/api/mcp",
  authorizationEndpoint: "https://api.klorn.ai/api/mcp-oauth/authorize",
  tokenEndpoint: "https://api.klorn.ai/api/mcp-oauth/token",
  revocationEndpoint: "https://api.klorn.ai/api/mcp-oauth/revoke",
  consentPageUrl: "https://app.klorn.ai/oauth/consent",
};

const CLIENT: OAuthClient = {
  clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  label: "Claude",
  operator: "Anthropic",
  redirectHost: "claude.ai",
  redirectUris: ["https://claude.ai/api/mcp/auth_callback"],
};

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

function query(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    response_type: "code",
    client_id: CLIENT.clientId,
    redirect_uri: CLIENT.redirectUris[0],
    state: "abc",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: SETTINGS.resource,
    scope: "mcp:read offline_access",
  };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete base[key];
    else base[key] = value;
  }
  return base;
}

function validate(q: Record<string, unknown>, writeToolsEnabled = false) {
  return validateAuthorizationParams(q, {
    client: CLIENT,
    redirectUri: CLIENT.redirectUris[0],
    settings: SETTINGS,
    writeToolsEnabled,
  });
}

describe("readClientParams", () => {
  it("reads client_id and redirect_uri as single strings", () => {
    expect(readClientParams(query())).toEqual({
      clientId: CLIENT.clientId,
      redirectUri: CLIENT.redirectUris[0],
    });
  });

  it("is null for a missing, empty, repeated or non-string value", () => {
    for (const overrides of [
      { client_id: undefined },
      { client_id: "" },
      { client_id: [CLIENT.clientId, CLIENT.clientId] },
      { redirect_uri: undefined },
      { redirect_uri: ["a", "b"] },
      { redirect_uri: 7 },
    ]) {
      expect(readClientParams(query(overrides)), JSON.stringify(overrides)).toBeNull();
    }
  });
});

describe("validateAuthorizationParams", () => {
  it("fixes every value the decision will use", () => {
    expect(validate(query())).toEqual({
      ok: true,
      request: {
        clientId: CLIENT.clientId,
        clientLabel: "Claude",
        clientOperator: "Anthropic",
        redirectHost: "claude.ai",
        redirectUri: CLIENT.redirectUris[0],
        state: "abc",
        codeChallenge: CHALLENGE,
        resource: SETTINGS.resource,
        permissionRequested: "read",
        offlineAccess: true,
      },
    });
  });

  it("defaults to mcp:read without a scope and keeps a missing state as null", () => {
    const result = validate(query({ scope: undefined, state: undefined }));
    expect(result.ok && result.request).toMatchObject({
      state: null,
      permissionRequested: "read",
      offlineAccess: false,
    });
  });

  it("asks for read_write only when mcp:write is requested and write tools exist", () => {
    const q = query({ scope: "mcp:read mcp:write" });
    expect(validate(q, true).ok && validate(q, true)).toMatchObject({
      request: { permissionRequested: "read_write" },
    });
    // Write tools off: the scope is not on offer, so the request quietly gets read.
    expect(validate(q, false)).toMatchObject({
      ok: true,
      request: { permissionRequested: "read" },
    });
  });

  it("refuses a repeated scope parameter", () => {
    expect(validate(query({ scope: ["mcp:read", "mcp:read"] }))).toMatchObject({
      ok: false,
      error: "invalid_scope",
    });
  });

  it("refuses an unknown scope", () => {
    expect(validate(query({ scope: "mcp:read admin" }))).toEqual({
      ok: false,
      error: "invalid_scope",
      state: "abc",
    });
  });

  it("refuses anything but response_type=code", () => {
    for (const value of [undefined, "token", "code id_token", ["code", "code"]]) {
      expect(validate(query({ response_type: value })), String(value)).toMatchObject({
        ok: false,
        error: "unsupported_response_type",
      });
    }
  });

  it("requires PKCE S256 with a well-formed challenge", () => {
    for (const overrides of [
      { code_challenge_method: undefined },
      { code_challenge_method: "plain" },
      { code_challenge: undefined },
      { code_challenge: "short" },
      { code_challenge: `${CHALLENGE}=` },
      { code_challenge: `${CHALLENGE.slice(0, 42)}+` },
    ]) {
      expect(validate(query(overrides)), JSON.stringify(overrides)).toMatchObject({
        ok: false,
        error: "invalid_request",
      });
    }
  });

  it("requires the one resource, exactly (RFC 8707 invalid_target)", () => {
    for (const value of [
      undefined,
      `${SETTINGS.resource}/`,
      "https://api.klorn.ai",
      "https://evil.example/api/mcp",
    ]) {
      expect(validate(query({ resource: value })), String(value)).toMatchObject({
        ok: false,
        error: "invalid_target",
      });
    }
  });

  it("refuses an oversized or repeated state and does not echo it", () => {
    for (const value of ["s".repeat(2049), ["a", "b"]]) {
      expect(validate(query({ state: value }))).toEqual({
        ok: false,
        error: "invalid_request",
        state: null,
      });
    }
  });
});

describe("authorizationResponseUrl", () => {
  it("appends the parameters and iss to the registered redirect URI", () => {
    const url = new URL(
      authorizationResponseUrl(CLIENT.redirectUris[0], SETTINGS.issuer, {
        code: "c0de",
        state: "a b&c",
      }),
    );
    expect(url.origin + url.pathname).toBe(CLIENT.redirectUris[0]);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      code: "c0de",
      state: "a b&c",
      iss: "https://api.klorn.ai",
    });
  });

  it("omits a null state and keeps an existing query", () => {
    const url = new URL(
      authorizationResponseUrl("https://chatgpt.com/cb?x=1", SETTINGS.issuer, {
        error: "access_denied",
        state: null,
      }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      x: "1",
      error: "access_denied",
      iss: "https://api.klorn.ai",
    });
  });
});
