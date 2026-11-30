/**
 * Step A7 PR 2 (docs/mcp/oauth-authorization-server.md) — the in-memory
 * stores behind the authorisation step.
 *
 *  - Pending authorisation requests: parked by GET /authorize under a random
 *    handle, bound to the browser that started them (a binding secret whose
 *    hash is stored), claimed by the first signed-in user who views them,
 *    taken once by the decision.
 *  - Authorisation codes: issued on approval, redeemable once, and a second
 *    redemption is reported as a replay.
 *
 * Both are keyed by SHA-256 of the value handed out, so the stores never hold
 * a redeemable string, and both are bounded.
 */

import { afterEach, describe, expect, it } from "vitest";
import {
  AUTHORIZATION_CODE_TTL_MS,
  type AuthorizationCodeGrant,
  clearAuthorizationCodes,
  issueAuthorizationCode,
  MAX_AUTHORIZATION_CODES,
  redeemAuthorizationCode,
} from "../mcp-oauth/authorization-codes.js";
import { createExpiringMap } from "../mcp-oauth/expiring-map.js";
import {
  type AuthorizationRequest,
  clearPendingAuthorizations,
  MAX_PENDING_AUTHORIZATIONS,
  MAX_PENDING_PER_ORIGIN,
  PENDING_AUTHORIZATION_TTL_MS,
  parkAuthorization,
  takeAuthorization,
  viewAuthorization,
} from "../mcp-oauth/pending-authorizations.js";

const REQUEST: AuthorizationRequest = {
  clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  clientLabel: "Claude",
  clientOperator: "Anthropic",
  redirectHost: "claude.ai",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  state: "st-1",
  codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  resource: "https://api.klorn.ai/api/mcp",
  permissionRequested: "read",
  offlineAccess: true,
};

const ORIGIN = "203.0.113.7";

const GRANT: AuthorizationCodeGrant = {
  userId: "user-1",
  clientId: REQUEST.clientId,
  clientLabel: REQUEST.clientLabel,
  redirectUri: REQUEST.redirectUri,
  codeChallenge: REQUEST.codeChallenge,
  resource: REQUEST.resource,
  permission: "read",
  offlineAccess: true,
  consentedAt: "2026-11-29T00:00:00.000Z",
  consentVersion: "2026-11-29",
};

afterEach(() => {
  clearPendingAuthorizations();
  clearAuthorizationCodes();
});

describe("createExpiringMap", () => {
  it("hides and drops an expired entry on read", () => {
    const map = createExpiringMap<{ expiresAt: number; v: number }>({
      maxEntries: 5,
      sweepMs: 60_000,
    });
    map.set("a", { expiresAt: 100, v: 1 });
    expect(map.get("a", 99)?.v).toBe(1);
    expect(map.get("a", 100)).toBeUndefined();
    expect(map.size()).toBe(0);
    map.clear();
  });

  it("refuses a new entry when full of live entries, after dropping expired ones", () => {
    const map = createExpiringMap<{ expiresAt: number }>({ maxEntries: 2, sweepMs: 60_000 });
    expect(map.set("a", { expiresAt: 10 }, 0)).toBe(true);
    expect(map.set("b", { expiresAt: 1_000 }, 0)).toBe(true);
    expect(map.set("c", { expiresAt: 1_000 }, 5)).toBe(false);
    expect(map.set("c", { expiresAt: 1_000 }, 10)).toBe(true);
    map.clear();
  });
});

describe("createExpiringMap.countWhere", () => {
  it("counts only live entries that match", () => {
    const map = createExpiringMap<{ expiresAt: number; tag: string }>({
      maxEntries: 5,
      sweepMs: 60_000,
    });
    map.set("a", { expiresAt: 100, tag: "x" }, 0);
    map.set("b", { expiresAt: 200, tag: "x" }, 0);
    map.set("c", { expiresAt: 200, tag: "y" }, 0);
    expect(map.countWhere((v) => v.tag === "x", 50)).toBe(2);
    expect(map.countWhere((v) => v.tag === "x", 100)).toBe(1);
    map.clear();
  });
});

describe("pending authorisation requests", () => {
  it("parks a request under a 64-hex handle with a separate 64-hex binding secret", () => {
    const parked = parkAuthorization(REQUEST, ORIGIN);
    expect(parked?.handle).toMatch(/^[0-9a-f]{64}$/);
    expect(parked?.binding).toMatch(/^[0-9a-f]{64}$/);
    expect(parked?.handle).not.toBe(parked?.binding);
  });

  it("shows the request to the first signed-in user who opens it from the right browser", () => {
    const parked = parkAuthorization(REQUEST, ORIGIN);
    if (!parked) throw new Error("park failed");
    expect(viewAuthorization(parked.handle, "user-1", parked.binding)).toEqual({
      ok: true,
      request: REQUEST,
    });
    expect(viewAuthorization(parked.handle, "user-1", parked.binding).ok).toBe(true);
  });

  it("hides a claimed request from every other user", () => {
    const parked = parkAuthorization(REQUEST, ORIGIN);
    if (!parked) throw new Error("park failed");
    viewAuthorization(parked.handle, "user-1", parked.binding);
    expect(viewAuthorization(parked.handle, "user-2", parked.binding)).toEqual({
      ok: false,
      error: "not_found",
    });
    expect(takeAuthorization(parked.handle, "user-2", parked.binding)).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("refuses another browser (no or wrong binding) and does not let it claim", () => {
    const parked = parkAuthorization(REQUEST, ORIGIN);
    if (!parked) throw new Error("park failed");
    for (const binding of [undefined, "", "0".repeat(64), parked.handle]) {
      expect(viewAuthorization(parked.handle, "attacker", binding)).toEqual({
        ok: false,
        error: "wrong_browser",
      });
    }
    expect(viewAuthorization(parked.handle, "user-1", parked.binding).ok).toBe(true);
  });

  it("is taken once: a second decision finds nothing", () => {
    const parked = parkAuthorization(REQUEST, ORIGIN);
    if (!parked) throw new Error("park failed");
    expect(takeAuthorization(parked.handle, "user-1", parked.binding)).toEqual({
      ok: true,
      request: REQUEST,
    });
    expect(takeAuthorization(parked.handle, "user-1", parked.binding)).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("is not burned by a wrong-browser decision", () => {
    const parked = parkAuthorization(REQUEST, ORIGIN);
    if (!parked) throw new Error("park failed");
    expect(takeAuthorization(parked.handle, "user-1", "f".repeat(64)).ok).toBe(false);
    expect(takeAuthorization(parked.handle, "user-1", parked.binding).ok).toBe(true);
  });

  it("expires after ten minutes", () => {
    const parked = parkAuthorization(REQUEST, ORIGIN, 0);
    if (!parked) throw new Error("park failed");
    const late = PENDING_AUTHORIZATION_TTL_MS;
    expect(viewAuthorization(parked.handle, "user-1", parked.binding, late - 1).ok).toBe(true);
    expect(viewAuthorization(parked.handle, "user-1", parked.binding, late)).toEqual({
      ok: false,
      error: "not_found",
    });
  });

  it("answers not_found for an unknown or malformed handle", () => {
    for (const handle of ["", "nope", "a".repeat(64)]) {
      expect(viewAuthorization(handle, "user-1", "b".repeat(64))).toEqual({
        ok: false,
        error: "not_found",
      });
    }
  });

  it("bounds the live requests one client address may hold", () => {
    for (let i = 0; i < MAX_PENDING_PER_ORIGIN; i++) {
      expect(parkAuthorization(REQUEST, ORIGIN, 0)).not.toBeNull();
    }
    expect(parkAuthorization(REQUEST, ORIGIN, 0)).toBeNull();
    expect(parkAuthorization(REQUEST, "198.51.100.9", 0)).not.toBeNull();
    // Once they expire the address may start again.
    expect(parkAuthorization(REQUEST, ORIGIN, PENDING_AUTHORIZATION_TTL_MS)).not.toBeNull();
  });

  it("refuses to park past the global bound", () => {
    for (let i = 0; i < MAX_PENDING_AUTHORIZATIONS; i++) {
      expect(parkAuthorization(REQUEST, `origin-${i}`, 0)).not.toBeNull();
    }
    expect(parkAuthorization(REQUEST, "origin-new", 0)).toBeNull();
  });
});

describe("authorisation codes", () => {
  it("issues a 64-hex code that redeems once to the stored grant", () => {
    const code = issueAuthorizationCode(GRANT, 0);
    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(redeemAuthorizationCode(code ?? "", 1)).toEqual({ ok: true, grant: GRANT });
  });

  it("reports a second redemption as a replay of that grant", () => {
    const code = issueAuthorizationCode(GRANT, 0) ?? "";
    redeemAuthorizationCode(code, 1);
    expect(redeemAuthorizationCode(code, 2)).toEqual({
      ok: false,
      error: "invalid_grant",
      replayOf: { userId: "user-1", clientId: GRANT.clientId },
    });
  });

  it("expires after two minutes", () => {
    const code = issueAuthorizationCode(GRANT, 0) ?? "";
    expect(redeemAuthorizationCode(code, AUTHORIZATION_CODE_TTL_MS)).toEqual({
      ok: false,
      error: "invalid_grant",
      replayOf: null,
    });
  });

  it("answers invalid_grant for an unknown code", () => {
    expect(redeemAuthorizationCode("c".repeat(64), 0)).toEqual({
      ok: false,
      error: "invalid_grant",
      replayOf: null,
    });
  });

  it("refuses to issue past the global bound", () => {
    for (let i = 0; i < MAX_AUTHORIZATION_CODES; i++) {
      expect(issueAuthorizationCode(GRANT, 0)).not.toBeNull();
    }
    expect(issueAuthorizationCode(GRANT, 0)).toBeNull();
  });
});
