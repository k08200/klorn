/**
 * Step A7 PR 2 (docs/mcp/oauth-authorization-server.md) — the authorisation
 * step: GET /authorize, the consent API the web page calls, and the decision.
 *
 *  - Dark while MCP_OAUTH_ENABLED is off: an unregistered route's 404.
 *  - /authorize never redirects before client_id and redirect_uri are proven
 *    (unknown client, unregistered redirect URI); after that every error goes
 *    back to the registered URI with `iss`.
 *  - A valid request is parked and the browser goes to the consent page with
 *    a binding cookie; the consent API refuses any other browser, any other
 *    user, and a second decision.
 *  - Approval returns the registered redirect URI with a single-use code
 *    whose grant records the user, the permission and the consent wording.
 */

import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken } from "../auth.js";

const resolveOAuthClientMock = vi.hoisted(() => vi.fn());
const requireEntitledMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("../mcp-oauth/clients.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcp-oauth/clients.js")>()),
  resolveOAuthClient: resolveOAuthClientMock,
}));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: requireEntitledMock,
  requireTaste: () => async () => {},
  requirePaidUntilNewPlans: requireEntitledMock,
  requireSendOnNewPlans: async () => {},
  onlyWhatIsThere: () => false,
  askedFor: () => true,
}));
vi.mock("../db.js", () => {
  const prisma = {
    user: {
      findUnique: vi.fn(async () => ({ id: "user-1", email: "me@example.com", plan: "PRO" })),
    },
    device: {
      findUnique: vi.fn(async () => ({ id: "d1" })),
      count: vi.fn(async () => 1),
      update: vi.fn(async () => ({})),
    },
  };
  return { prisma, db: prisma };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

const { mcpOAuthRoutes } = await import("../routes/mcp-oauth.js");
const { mcpOAuthTokenRoutes } = await import("../routes/mcp-oauth-token.js");
const { answerRouteNotFound } = await import("../security/request-log.js");
const { clearPendingAuthorizations } = await import("../mcp-oauth/pending-authorizations.js");
const {
  clearAuthorizationCodes,
  issueAuthorizationCode,
  MAX_AUTHORIZATION_CODES,
  redeemAuthorizationCode,
} = await import("../mcp-oauth/authorization-codes.js");
const { CONSENT_VERSION } = await import("../routes/mcp-oauth.js");

const ISSUER = "https://api.klorn.ai";
const RESOURCE = `${ISSUER}/api/mcp`;
const CLAUDE_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const CLIENT = {
  clientId: CLAUDE_ID,
  label: "Claude",
  operator: "Anthropic",
  redirectHost: "claude.ai",
  redirectUris: [CALLBACK],
};

const ORIGINAL = {
  flag: process.env.MCP_OAUTH_ENABLED,
  issuer: process.env.MCP_OAUTH_ISSUER,
  webUrl: process.env.WEB_URL,
  write: process.env.MCP_WRITE_TOOLS_ENABLED,
};

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const sessionFor = (userId: string) => ({
  authorization: `Bearer ${signToken({ userId, email: `${userId}@example.com` })}`,
});

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.setNotFoundHandler(answerRouteNotFound);
  await app.register(mcpOAuthRoutes, { prefix: "/api/mcp-oauth" });
  return app;
}

function authorizeUrl(overrides: Record<string, string | undefined> = {}): string {
  const params: Record<string, string | undefined> = {
    response_type: "code",
    client_id: CLAUDE_ID,
    redirect_uri: CALLBACK,
    state: "st-1",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope: "mcp:read offline_access",
    ...overrides,
  };
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.append(key, value);
  }
  return `/api/mcp-oauth/authorize?${search.toString()}`;
}

/** Run GET /authorize and return the handle and the binding cookie pair. */
async function startFlow(app: FastifyInstance, overrides: Record<string, string | undefined> = {}) {
  const res = await app.inject({ method: "GET", url: authorizeUrl(overrides) });
  expect(res.statusCode).toBe(302);
  const location = new URL(String(res.headers.location));
  const handle = new URLSearchParams(location.hash.slice(1)).get("request") ?? "";
  const setCookie = String(res.headers["set-cookie"]);
  const cookie = setCookie.split(";")[0];
  return { handle, cookie, location, setCookie };
}

beforeEach(() => {
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.MCP_OAUTH_ISSUER = ISSUER;
  process.env.WEB_URL = "https://app.klorn.ai";
  delete process.env.MCP_WRITE_TOOLS_ENABLED;
  resolveOAuthClientMock.mockResolvedValue({ ok: true, client: CLIENT });
  requireEntitledMock.mockImplementation(async () => {});
});

afterEach(() => {
  restore("MCP_OAUTH_ENABLED", ORIGINAL.flag);
  restore("MCP_OAUTH_ISSUER", ORIGINAL.issuer);
  restore("WEB_URL", ORIGINAL.webUrl);
  restore("MCP_WRITE_TOOLS_ENABLED", ORIGINAL.write);
  clearPendingAuthorizations();
  clearAuthorizationCodes();
  vi.clearAllMocks();
});

describe("dark while off", () => {
  it("answers an unregistered route's 404 on every route", async () => {
    delete process.env.MCP_OAUTH_ENABLED;
    const app = await buildApp();
    const bare = Fastify();
    bare.setNotFoundHandler(answerRouteNotFound);
    const handle = "a".repeat(64);
    for (const [method, url] of [
      ["GET", authorizeUrl()],
      ["GET", `/api/mcp-oauth/requests/${handle}`],
      ["POST", `/api/mcp-oauth/requests/${handle}/decision`],
    ] as const) {
      const res = await app.inject({ method, url, headers: sessionFor("user-1") });
      const unregistered = await bare.inject({ method, url, headers: sessionFor("user-1") });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).toBe(unregistered.body);
    }
    expect(resolveOAuthClientMock).not.toHaveBeenCalled();
  });
});

describe("GET /authorize — before the redirect target is proven", () => {
  it("answers 400 without redirecting when client_id or redirect_uri is missing", async () => {
    const app = await buildApp();
    for (const overrides of [{ client_id: undefined }, { redirect_uri: undefined }]) {
      const res = await app.inject({ method: "GET", url: authorizeUrl(overrides) });
      expect(res.statusCode).toBe(400);
      expect(res.headers.location).toBeUndefined();
      expect(res.json()).toMatchObject({ error: "invalid_request" });
    }
  });

  it("answers 400 invalid_client for a client outside the allowlist", async () => {
    resolveOAuthClientMock.mockResolvedValue({ ok: false, error: "unknown_client" });
    const res = await (await buildApp()).inject({ method: "GET", url: authorizeUrl() });
    expect(res.statusCode).toBe(400);
    expect(res.headers.location).toBeUndefined();
    expect(res.json()).toMatchObject({ error: "invalid_client" });
  });

  it("answers 503 when the client's metadata document cannot be fetched", async () => {
    resolveOAuthClientMock.mockResolvedValue({ ok: false, error: "client_metadata_unavailable" });
    const res = await (await buildApp()).inject({ method: "GET", url: authorizeUrl() });
    expect(res.statusCode).toBe(503);
    expect(res.headers.location).toBeUndefined();
    expect(res.json()).toMatchObject({ error: "temporarily_unavailable" });
  });

  it("never redirects to a redirect_uri the client did not register", async () => {
    const app = await buildApp();
    for (const uri of [
      "https://evil.example/cb",
      `${CALLBACK}/`,
      `${CALLBACK}?x=1`,
      "https://claude.ai/other",
    ]) {
      const res = await app.inject({ method: "GET", url: authorizeUrl({ redirect_uri: uri }) });
      expect(res.statusCode, uri).toBe(400);
      expect(res.headers.location, uri).toBeUndefined();
      expect(res.headers["set-cookie"], uri).toBeUndefined();
    }
  });
});

describe("GET /authorize — after the redirect target is proven", () => {
  it("sends a parameter error back to the registered URI with state and iss", async () => {
    const res = await (await buildApp()).inject({
      method: "GET",
      url: authorizeUrl({ code_challenge_method: "plain" }),
    });
    expect(res.statusCode).toBe(302);
    const location = new URL(String(res.headers.location));
    expect(location.origin + location.pathname).toBe(CALLBACK);
    expect(Object.fromEntries(location.searchParams)).toEqual({
      error: "invalid_request",
      state: "st-1",
      iss: ISSUER,
    });
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("parks a valid request and sends the browser to the consent page with a binding cookie", async () => {
    const { handle, location, setCookie } = await startFlow(await buildApp());
    expect(location.origin + location.pathname).toBe("https://app.klorn.ai/oauth/consent");
    // The handle rides in the fragment: no query string, nothing for the web host to log.
    expect(location.search).toBe("");
    expect([...new URLSearchParams(location.hash.slice(1)).keys()]).toEqual(["request"]);
    expect(handle).toMatch(/^[0-9a-f]{64}$/);
    expect(setCookie).toMatch(/^__Host-klorn-mcp-oauth=[0-9a-f]{64}; /);
    for (const attribute of ["Max-Age=600", "Path=/;", "HttpOnly", "Secure", "SameSite=Strict"]) {
      expect(setCookie).toContain(attribute);
    }
    expect(setCookie).not.toMatch(/Domain=/i);
  });
});

describe("GET /requests/:handle — the consent screen's data", () => {
  it("requires a session", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/mcp-oauth/requests/${handle}`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(401);
  });

  it("requires entitlement (the same guard as the chat surface)", async () => {
    requireEntitledMock.mockImplementation(async (_request: unknown, reply: never) => {
      (reply as { code: (n: number) => { send: (b: unknown) => void } })
        .code(403)
        .send({ code: "ENTITLEMENT_REQUIRED" });
    });
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/mcp-oauth/requests/${handle}`,
      headers: { ...sessionFor("user-1"), cookie },
    });
    expect(res.statusCode).toBe(403);
  });

  it("shows the allowlisted client, the redirect host, the permission and the signed-in account", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/mcp-oauth/requests/${handle}`,
      headers: { ...sessionFor("user-1"), cookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      client: { label: "Claude", operator: "Anthropic", redirectHost: "claude.ai" },
      permissionRequested: "read",
      account: { email: "me@example.com" },
      consentVersion: CONSENT_VERSION,
    });
  });

  it("refuses a browser without the binding cookie, with a code the page can explain", async () => {
    const app = await buildApp();
    const { handle } = await startFlow(app);
    const res = await app.inject({
      method: "GET",
      url: `/api/mcp-oauth/requests/${handle}`,
      headers: sessionFor("user-1"),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "WRONG_BROWSER" });
  });

  it("hides a request claimed by another user", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    const url = `/api/mcp-oauth/requests/${handle}`;
    await app.inject({ method: "GET", url, headers: { ...sessionFor("user-1"), cookie } });
    const res = await app.inject({
      method: "GET",
      url,
      headers: { ...sessionFor("user-2"), cookie },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: "REQUEST_NOT_FOUND" });
  });

  it("answers 404 for a malformed or unknown handle", async () => {
    const app = await buildApp();
    for (const handle of ["nope", "a".repeat(64)]) {
      const res = await app.inject({
        method: "GET",
        url: `/api/mcp-oauth/requests/${handle}`,
        headers: sessionFor("user-1"),
      });
      expect(res.statusCode, handle).toBe(404);
    }
  });
});

describe("POST /requests/:handle/decision", () => {
  async function decide(
    app: FastifyInstance,
    handle: string,
    cookie: string,
    body: unknown,
    userId = "user-1",
  ) {
    return app.inject({
      method: "POST",
      url: `/api/mcp-oauth/requests/${handle}/decision`,
      headers: { ...sessionFor(userId), cookie, "content-type": "application/json" },
      payload: JSON.stringify(body),
    });
  }

  it("approves: the registered URI with a single-use code, state and iss; the cookie is cleared", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    const res = await decide(app, handle, cookie, { approve: true });
    expect(res.statusCode).toBe(200);
    const redirectTo = new URL(res.json().redirectTo);
    expect(redirectTo.origin + redirectTo.pathname).toBe(CALLBACK);
    expect(redirectTo.searchParams.get("state")).toBe("st-1");
    expect(redirectTo.searchParams.get("iss")).toBe(ISSUER);
    expect(String(res.headers["set-cookie"])).toMatch(/^__Host-klorn-mcp-oauth=; Max-Age=0; /);

    const redeemed = redeemAuthorizationCode(redirectTo.searchParams.get("code") ?? "");
    expect(redeemed.ok && redeemed.grant).toMatchObject({
      userId: "user-1",
      clientId: CLAUDE_ID,
      clientLabel: "Claude",
      redirectUri: CALLBACK,
      codeChallenge: CHALLENGE,
      resource: RESOURCE,
      permission: "read",
      offlineAccess: true,
      consentVersion: CONSENT_VERSION,
    });
  });

  it("denies: access_denied back to the registered URI, no code", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    const res = await decide(app, handle, cookie, { approve: false });
    expect(res.statusCode).toBe(200);
    const redirectTo = new URL(res.json().redirectTo);
    expect(Object.fromEntries(redirectTo.searchParams)).toEqual({
      error: "access_denied",
      state: "st-1",
      iss: ISSUER,
    });
  });

  it("is decided once", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    expect((await decide(app, handle, cookie, { approve: true })).statusCode).toBe(200);
    expect((await decide(app, handle, cookie, { approve: true })).statusCode).toBe(404);
  });

  it("refuses another browser and another user without burning the request", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    await app.inject({
      method: "GET",
      url: `/api/mcp-oauth/requests/${handle}`,
      headers: { ...sessionFor("user-1"), cookie },
    });
    expect((await decide(app, handle, "x=1", { approve: true })).statusCode).toBe(403);
    expect((await decide(app, handle, cookie, { approve: true }, "user-2")).statusCode).toBe(404);
    expect((await decide(app, handle, cookie, { approve: true })).statusCode).toBe(200);
  });

  it("rejects a malformed body before touching the request", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    for (const body of [{}, { approve: "yes" }, { approve: true, permission: "admin" }]) {
      expect((await decide(app, handle, cookie, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await decide(app, handle, cookie, { approve: true })).statusCode).toBe(200);
  });

  it("grants read_write only when it was requested, write tools are on, and the user chose it", async () => {
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const app = await buildApp();
    const permissionOf = async (scope: string, chosen?: string) => {
      const { handle, cookie } = await startFlow(app, { scope });
      const res = await decide(app, handle, cookie, { approve: true, permission: chosen });
      const code = new URL(res.json().redirectTo).searchParams.get("code") ?? "";
      const redeemed = redeemAuthorizationCode(code);
      return redeemed.ok ? redeemed.grant.permission : null;
    };
    expect(await permissionOf("mcp:read mcp:write", "read_write")).toBe("read_write");
    expect(await permissionOf("mcp:read mcp:write", "read")).toBe("read");
    expect(await permissionOf("mcp:read mcp:write")).toBe("read");
    expect(await permissionOf("mcp:read", "read_write")).toBe("read");
  });

  it("downgrades to read if write tools were switched off between authorize and decision", async () => {
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app, { scope: "mcp:read mcp:write" });
    delete process.env.MCP_WRITE_TOOLS_ENABLED;
    const res = await decide(app, handle, cookie, { approve: true, permission: "read_write" });
    const code = new URL(res.json().redirectTo).searchParams.get("code") ?? "";
    const redeemed = redeemAuthorizationCode(code);
    expect(redeemed.ok && redeemed.grant.permission).toBe("read");
  });
});

describe("bounds", () => {
  it("turns a sixth live request from one address away, back to the client and with no cookie", async () => {
    const app = await buildApp();
    for (let i = 0; i < 5; i++) await startFlow(app);
    const res = await app.inject({ method: "GET", url: authorizeUrl() });
    expect(res.statusCode).toBe(302);
    const location = new URL(String(res.headers.location));
    expect(location.origin + location.pathname).toBe(CALLBACK);
    expect(location.searchParams.get("error")).toBe("temporarily_unavailable");
    expect(location.searchParams.get("iss")).toBe(ISSUER);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("answers temporarily_unavailable, not a code, when the code store is full", async () => {
    const app = await buildApp();
    const { handle, cookie } = await startFlow(app);
    const filler = {
      userId: "x",
      clientId: CLAUDE_ID,
      clientLabel: "Claude",
      redirectUri: CALLBACK,
      codeChallenge: CHALLENGE,
      resource: RESOURCE,
      permission: "read" as const,
      offlineAccess: false,
      consentedAt: "2026-11-29T00:00:00.000Z",
      consentVersion: CONSENT_VERSION,
    };
    for (let i = 0; i < MAX_AUTHORIZATION_CODES; i++) issueAuthorizationCode(filler);
    const res = await app.inject({
      method: "POST",
      url: `/api/mcp-oauth/requests/${handle}/decision`,
      headers: { ...sessionFor("user-1"), cookie, "content-type": "application/json" },
      payload: JSON.stringify({ approve: true }),
    });
    const redirectTo = new URL(res.json().redirectTo);
    expect(redirectTo.searchParams.get("error")).toBe("temporarily_unavailable");
    expect(redirectTo.searchParams.has("code")).toBe(false);
  });
});

describe("beside the token endpoint (registered as in register-api-routes.ts)", () => {
  it("still refuses a form-encoded decision, which a cross-site page could post", async () => {
    const app = Fastify();
    await app.register(mcpOAuthRoutes, { prefix: "/api/mcp-oauth" });
    await app.register(mcpOAuthTokenRoutes, { prefix: "/api/mcp-oauth" });
    const form = { "content-type": "application/x-www-form-urlencoded" };
    const { handle, cookie } = await startFlow(app);
    const decision = await app.inject({
      method: "POST",
      url: `/api/mcp-oauth/requests/${handle}/decision`,
      headers: { ...form, ...sessionFor("user-1"), cookie },
      payload: "approve=true",
    });
    expect(decision.statusCode).toBe(415);
    const token = await app.inject({
      method: "POST",
      url: "/api/mcp-oauth/token",
      headers: form,
      payload: "grant_type=password&client_id=x",
    });
    expect(token.json()).toEqual({ error: "unsupported_grant_type" });
  });
});

describe("rate limits", () => {
  async function buildLimitedApp(): Promise<FastifyInstance> {
    const app = Fastify();
    app.setNotFoundHandler(answerRouteNotFound);
    await app.register(rateLimit, { max: 1000, timeWindow: "1 minute" });
    await app.register(mcpOAuthRoutes, { prefix: "/api/mcp-oauth" });
    return app;
  }

  it("while dark, keeps the global limit, so a burst sees 404s like an unknown route", async () => {
    delete process.env.MCP_OAUTH_ENABLED;
    const app = await buildLimitedApp();
    for (let i = 0; i < 15; i++) {
      expect((await app.inject({ method: "GET", url: authorizeUrl() })).statusCode).toBe(404);
    }
  });

  it("while live, allows ten authorize requests a minute per address", async () => {
    resolveOAuthClientMock.mockResolvedValue({ ok: false, error: "unknown_client" });
    const app = await buildLimitedApp();
    for (let i = 0; i < 10; i++) {
      expect((await app.inject({ method: "GET", url: authorizeUrl() })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: "GET", url: authorizeUrl() })).statusCode).toBe(429);
  });
});
