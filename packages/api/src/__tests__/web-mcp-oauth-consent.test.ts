/**
 * Step A7 PR 2b — the pure half of the web consent page
 * (packages/web/src/lib/mcp-oauth-consent.ts) and the shared pending-handle
 * store it uses with /link/complete.
 */

import { describe, expect, it } from "vitest";
import {
  consentHandles,
  consentViewOutcome,
  decisionOutcome,
  MCP_CONSENT_MAX_AGE_MS,
  MCP_CONSENT_SIGN_IN_HREF,
  mcpOAuthApiBase,
  readConsentHandle,
} from "../../../web/src/lib/mcp-oauth-consent";
import type { HandleStorage } from "../../../web/src/lib/pending-handle-store";

const HANDLE = "a".repeat(64);

function memoryStorage(): HandleStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

const DETAILS = {
  client: { label: "Claude", operator: "Anthropic", redirectHost: "claude.ai" },
  permissionRequested: "read",
  account: { email: "me@example.com" },
  consentVersion: "2026-11-29",
};

describe("mcpOAuthApiBase", () => {
  const prod = { allowLoopbackHttp: false };
  const dev = { allowLoopbackHttp: true };

  it("is the configured https origin", () => {
    expect(mcpOAuthApiBase("https://api.klorn.ai", prod)).toBe("https://api.klorn.ai");
  });

  it("is null when unset, or anything but an exact origin", () => {
    for (const raw of [
      undefined,
      "",
      "https://api.klorn.ai/",
      "https://api.klorn.ai/api",
      "http://api.klorn.ai",
      "https://u@api.klorn.ai",
      "javascript:alert(1)",
    ]) {
      expect(mcpOAuthApiBase(raw, prod), String(raw)).toBeNull();
    }
  });

  it("allows loopback http only in development", () => {
    expect(mcpOAuthApiBase("http://localhost:3001", dev)).toBe("http://localhost:3001");
    expect(mcpOAuthApiBase("http://localhost:3001", prod)).toBeNull();
  });
});

describe("readConsentHandle", () => {
  it("reads exactly #request=<64 hex>", () => {
    expect(readConsentHandle(`#request=${HANDLE}`)).toBe(HANDLE);
    for (const hash of ["", `#request=${HANDLE}&x=1`, `#h=${HANDLE}`, "#request=nope"]) {
      expect(readConsentHandle(hash), hash).toBeNull();
    }
  });
});

describe("consentHandles", () => {
  it("keeps a handle for ten minutes and gives it back once", () => {
    const storage = memoryStorage();
    expect(consentHandles.store(storage, HANDLE, 0)).toBe(true);
    expect(consentHandles.has(storage, MCP_CONSENT_MAX_AGE_MS)).toBe(true);
    expect(consentHandles.take(storage, MCP_CONSENT_MAX_AGE_MS)).toBe(HANDLE);
    expect(consentHandles.take(storage, MCP_CONSENT_MAX_AGE_MS)).toBeNull();
  });

  it("drops a stale handle", () => {
    const storage = memoryStorage();
    consentHandles.store(storage, HANDLE, 0);
    expect(consentHandles.take(storage, MCP_CONSENT_MAX_AGE_MS + 1)).toBeNull();
  });

  it("returns to the consent page after sign-in", () => {
    expect(MCP_CONSENT_SIGN_IN_HREF).toBe("/login?next=%2Foauth%2Fconsent");
  });
});

describe("consentViewOutcome", () => {
  it("is ready with well-formed details", () => {
    expect(consentViewOutcome(200, DETAILS)).toEqual({ kind: "ready", details: DETAILS });
  });

  it("fails on a malformed 200", () => {
    for (const body of [
      null,
      { ...DETAILS, permissionRequested: "admin" },
      { ...DETAILS, client: { label: "Claude", redirectHost: "claude.ai" } },
      { ...DETAILS, account: {} },
    ]) {
      expect(consentViewOutcome(200, body), JSON.stringify(body)).toEqual({ kind: "failed" });
    }
  });

  it("maps every API refusal to what the page should say", () => {
    expect(consentViewOutcome(401, {})).toEqual({ kind: "signIn" });
    expect(consentViewOutcome(403, { code: "WRONG_BROWSER" })).toEqual({ kind: "wrongBrowser" });
    expect(consentViewOutcome(403, { code: "ENTITLEMENT_REQUIRED" })).toEqual({
      kind: "needsPro",
    });
    expect(consentViewOutcome(404, { code: "REQUEST_NOT_FOUND" })).toEqual({ kind: "expired" });
    expect(consentViewOutcome(404, { message: "Route GET:/x not found" })).toEqual({
      kind: "unavailable",
    });
    expect(consentViewOutcome(500, {})).toEqual({ kind: "failed" });
  });
});

describe("decisionOutcome", () => {
  const ok = (redirectTo: unknown) => decisionOutcome(200, { redirectTo }, "claude.ai");

  it("navigates to an https URL on the client's redirect host", () => {
    expect(ok("https://claude.ai/api/mcp/auth_callback?code=c&state=s&iss=x")).toEqual({
      kind: "navigate",
      url: "https://claude.ai/api/mcp/auth_callback?code=c&state=s&iss=x",
    });
  });

  it("refuses anywhere else", () => {
    for (const redirectTo of [
      "https://evil.example/cb",
      "http://claude.ai/cb",
      "https://claude.ai.evil.example/cb",
      "https://claude.ai:8443/cb",
      "https://u@claude.ai/cb",
      "javascript:alert(1)",
      "/relative",
      42,
    ]) {
      expect(ok(redirectTo), String(redirectTo)).toEqual({ kind: "failed" });
    }
  });

  it("maps refusals like the view does", () => {
    expect(decisionOutcome(404, { code: "REQUEST_NOT_FOUND" }, "claude.ai")).toEqual({
      kind: "expired",
    });
    expect(decisionOutcome(403, { code: "WRONG_BROWSER" }, "claude.ai")).toEqual({
      kind: "wrongBrowser",
    });
  });
});
