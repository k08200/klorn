/**
 * Step A7 PR 3 (docs/mcp/oauth-authorization-server.md) — reading a token
 * request (RFC 6749 §3.2, §4.1.3, §6).
 *
 *  - Public clients only: any client credential is refused, not ignored.
 *  - A repeated parameter is an error; an empty one counts as absent.
 *  - Nothing here touches a code or token, so a malformed request burns none.
 */

import { describe, expect, it } from "vitest";
import { readTokenRequest } from "../mcp-oauth/token-params.js";

const CLIENT = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CODE = "a".repeat(64);
const VERIFIER = "v".repeat(43);

const codeBody = (overrides: Record<string, unknown> = {}) => ({
  grant_type: "authorization_code",
  client_id: CLIENT,
  code: CODE,
  code_verifier: VERIFIER,
  redirect_uri: "https://claude.ai/api/mcp/auth_callback",
  resource: "https://api.klorn.ai/api/mcp",
  ...overrides,
});

const refreshBody = (overrides: Record<string, unknown> = {}) => ({
  grant_type: "refresh_token",
  client_id: CLIENT,
  refresh_token: "klorn_ort_x",
  ...overrides,
});

describe("readTokenRequest", () => {
  it("reads an authorisation code request", () => {
    expect(readTokenRequest(codeBody())).toEqual({
      ok: true,
      request: {
        grantType: "authorization_code",
        clientId: CLIENT,
        code: CODE,
        codeVerifier: VERIFIER,
        redirectUri: "https://claude.ai/api/mcp/auth_callback",
        resource: "https://api.klorn.ai/api/mcp",
      },
    });
  });

  it("reads a refresh request, with the optional parameters absent", () => {
    expect(readTokenRequest(refreshBody())).toEqual({
      ok: true,
      request: {
        grantType: "refresh_token",
        clientId: CLIENT,
        refreshToken: "klorn_ort_x",
        resource: null,
      },
    });
  });

  it("treats redirect_uri and resource as optional on a code request", () => {
    const read = readTokenRequest(codeBody({ redirect_uri: undefined, resource: "" }));
    expect(read.ok && read.request).toMatchObject({ redirectUri: null, resource: null });
  });

  it.each([
    ["client_secret", { client_secret: "s" }],
    ["client_assertion", { client_assertion: "jwt" }],
    ["client_assertion_type", { client_assertion_type: "urn:x" }],
    ["a repeated client_secret", { client_secret: ["a", "b"] }],
  ])("refuses client credentials: %s", (_name, extra) => {
    expect(readTokenRequest(codeBody(extra))).toEqual({ ok: false, error: "invalid_client" });
    expect(readTokenRequest(refreshBody(extra))).toEqual({ ok: false, error: "invalid_client" });
  });

  it("treats an empty client_secret as absent (RFC 6749 §3.2)", () => {
    expect(readTokenRequest(codeBody({ client_secret: "" })).ok).toBe(true);
  });

  it.each([
    "grant_type",
    "client_id",
    "code",
    "code_verifier",
  ])("needs %s on a code request", (name) => {
    expect(readTokenRequest(codeBody({ [name]: undefined }))).toEqual({
      ok: false,
      error: "invalid_request",
    });
    expect(readTokenRequest(codeBody({ [name]: "" }))).toEqual({
      ok: false,
      error: "invalid_request",
    });
  });

  it.each(["client_id", "refresh_token"])("needs %s on a refresh request", (name) => {
    expect(readTokenRequest(refreshBody({ [name]: undefined }))).toEqual({
      ok: false,
      error: "invalid_request",
    });
  });

  it.each([
    "grant_type",
    "client_id",
    "code",
    "code_verifier",
    "redirect_uri",
    "resource",
  ])("refuses a repeated %s", (name) => {
    expect(readTokenRequest(codeBody({ [name]: ["x", "y"] }))).toEqual({
      ok: false,
      error: "invalid_request",
    });
  });

  it("refuses an overlong value", () => {
    expect(readTokenRequest(codeBody({ code: "a".repeat(2049) }))).toEqual({
      ok: false,
      error: "invalid_request",
    });
  });

  it("refuses any other grant type", () => {
    for (const grantType of ["client_credentials", "password", "constructor"]) {
      expect(readTokenRequest(codeBody({ grant_type: grantType }))).toEqual({
        ok: false,
        error: "unsupported_grant_type",
      });
    }
  });

  it.each([[undefined], [null], ["grant_type=x"], [42], [[]]])("refuses the body %j", (body) => {
    expect(readTokenRequest(body)).toEqual({ ok: false, error: "invalid_request" });
  });
});
