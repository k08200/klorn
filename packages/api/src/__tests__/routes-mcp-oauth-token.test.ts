/**
 * Step A7 PR 3 (docs/mcp/oauth-authorization-server.md) — POST /token and
 * POST /revoke, through the real routes and an in-memory database.
 *
 *  - Dark while MCP_OAUTH_ENABLED is off: an unregistered route's 404, form
 *    bodies included.
 *  - A code buys one grant, for the client, redirect URI, resource and PKCE
 *    verifier it was issued to; a wrong attempt burns it; a replay revokes
 *    exactly the grant it created, whichever request finishes first.
 *  - A refresh token is rotated on every use. Reuse within the grace only
 *    fails; later it revokes the grant.
 *  - Entitlement is checked again on both, without burning a refresh token.
 *  - Only digests are stored, and every answer is no-store.
 */

import { createHash } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  db: null as unknown as ReturnType<
    typeof import("./helpers/fake-mcp-oauth-db.js").createFakeMcpOAuthDb
  >,
}));
const entitlement = vi.hoisted(() => ({ mayUseMcp: vi.fn() }));
const sentry = vi.hoisted(() => ({ captureError: vi.fn() }));
const notice = vi.hoisted(() => ({ noteAppConnected: vi.fn() }));

vi.mock("../db.js", async () => {
  const { createFakeMcpOAuthDb } = await import("./helpers/fake-mcp-oauth-db.js");
  fake.db = createFakeMcpOAuthDb();
  return { prisma: fake.db.client, db: fake.db.client, INTERACTIVE_TX_OPTIONS: {} };
});
vi.mock("../mcp-oauth/entitlement.js", () => entitlement);
vi.mock("../sentry.js", () => sentry);
vi.mock("../notify/app-connected-notice.js", () => notice);

const { mcpOAuthTokenRoutes } = await import("../routes/mcp-oauth-token.js");
const { answerRouteNotFound } = await import("../security/request-log.js");
const { clearAuthorizationCodes, issueAuthorizationCode, AUTHORIZATION_CODE_TTL_MS } = await import(
  "../mcp-oauth/authorization-codes.js"
);
const { DataWipeFenceError } = await import("../privacy/data-wipe-fence-error.js");

const ISSUER = "https://api.klorn.ai";
const RESOURCE = `${ISSUER}/api/mcp`;
const CLAUDE_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const CHATGPT_ID = "https://chatgpt.com/oauth/client.json";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const START = new Date("2026-12-01T00:00:00.000Z");
const FORM = { "content-type": "application/x-www-form-urlencoded" };
const ACCESS_SHAPE = /^klorn_oat_[0-9a-f]{64}$/;
const REFRESH_SHAPE = /^klorn_ort_[0-9a-f]{64}$/;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

const ENV = ["MCP_OAUTH_ENABLED", "MCP_OAUTH_ISSUER", "WEB_URL", "MCP_WRITE_TOOLS_ENABLED"];
const ORIGINAL = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

type Params = Record<string, string | undefined>;

function form(params: Params): string {
  const body = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) body.append(name, value);
  }
  return body.toString();
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.setNotFoundHandler(answerRouteNotFound);
  await app.register(mcpOAuthTokenRoutes, { prefix: "/api/mcp-oauth" });
  return app;
}

const post = (app: FastifyInstance, path: string, payload: string, headers = {}) =>
  app.inject({
    method: "POST",
    url: `/api/mcp-oauth/${path}`,
    headers: { ...FORM, ...headers },
    payload,
  });

type CodeOverrides = Partial<Parameters<typeof issueAuthorizationCode>[0]>;

function issueCode(overrides: CodeOverrides = {}): string {
  const code = issueAuthorizationCode({
    userId: "user-1",
    clientId: CLAUDE_ID,
    clientLabel: "Claude",
    redirectUri: CALLBACK,
    codeChallenge: CHALLENGE,
    resource: RESOURCE,
    permission: "read",
    offlineAccess: true,
    consentedAt: START.toISOString(),
    consentVersion: "2026-11-29",
    ...overrides,
  });
  if (!code) throw new Error("the code store refused");
  return code;
}

const redeem = (app: FastifyInstance, code: string, overrides: Params = {}) =>
  post(
    app,
    "token",
    form({
      grant_type: "authorization_code",
      client_id: CLAUDE_ID,
      code,
      code_verifier: VERIFIER,
      redirect_uri: CALLBACK,
      resource: RESOURCE,
      ...overrides,
    }),
  );

const refresh = (app: FastifyInstance, refreshToken: string, overrides: Params = {}) =>
  post(
    app,
    "token",
    form({
      grant_type: "refresh_token",
      client_id: CLAUDE_ID,
      refresh_token: refreshToken,
      resource: RESOURCE,
      ...overrides,
    }),
  );

interface Tokens {
  access_token: string;
  refresh_token: string;
}

async function connect(app: FastifyInstance, overrides: CodeOverrides = {}): Promise<Tokens> {
  const res = await redeem(app, issueCode(overrides));
  expect(res.statusCode).toBe(200);
  return res.json();
}

const grantOf = (token: string) => {
  const row = fake.db.tokens().find((t) => t.tokenHash === digest(token));
  return fake.db.grants().find((g) => g.id === row?.grantId);
};

function expectOAuthError(res: { statusCode: number; json(): unknown }, error: string) {
  expect(res.json()).toMatchObject({ error });
  expect(res.statusCode).toBe(error === "invalid_client" ? 401 : 400);
}

beforeEach(() => {
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.MCP_OAUTH_ISSUER = ISSUER;
  process.env.WEB_URL = "https://app.klorn.ai";
  delete process.env.MCP_WRITE_TOOLS_ENABLED;
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  fake.db.reset([{ id: "user-1" }]);
  entitlement.mayUseMcp.mockResolvedValue(true);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const name of ENV) {
    if (ORIGINAL[name] === undefined) delete process.env[name];
    else process.env[name] = ORIGINAL[name];
  }
  clearAuthorizationCodes();
  vi.useRealTimers();
  vi.restoreAllMocks();
  sentry.captureError.mockClear();
  notice.noteAppConnected.mockClear();
});

describe("dark while off", () => {
  it.each(["token", "revoke"])("POST /%s answers as an unregistered route", async (path) => {
    delete process.env.MCP_OAUTH_ENABLED;
    const app = await buildApp();
    for (const headers of [FORM, { "content-type": "application/json" }]) {
      const payload = headers === FORM ? "grant_type=x" : "{}";
      const url = `/api/mcp-oauth/${path}`;
      const dark = await app.inject({ method: "POST", url, headers, payload });
      const bare = Fastify();
      bare.setNotFoundHandler(answerRouteNotFound);
      await bare.register(import("@fastify/formbody"));
      const unknown = await bare.inject({ method: "POST", url, headers, payload });
      expect(dark.statusCode).toBe(404);
      expect(dark.body).toBe(unknown.body);
      expect(dark.headers["content-type"]).toBe(unknown.headers["content-type"]);
      expect(dark.headers["cache-control"]).toBe(unknown.headers["cache-control"]);
    }
  });

  it.each([
    ["token", 60],
    ["revoke", 30],
  ])("POST /%s sees no limit of its own while dark, and %i a minute once live", async (path, max) => {
    const app = Fastify();
    app.setNotFoundHandler(answerRouteNotFound);
    await app.register(rateLimit, { max: 1000, timeWindow: "1 minute" });
    await app.register(mcpOAuthTokenRoutes, { prefix: "/api/mcp-oauth" });

    delete process.env.MCP_OAUTH_ENABLED;
    for (let i = 0; i < max + 5; i++) {
      expect((await post(app, path, "a=b")).statusCode).toBe(404);
    }
    process.env.MCP_OAUTH_ENABLED = "true";
    for (let i = 0; i < max; i++) {
      expect((await post(app, path, "a=b")).statusCode).toBe(400);
    }
    expect((await post(app, path, "a=b")).statusCode).toBe(429);
  });
});

describe("redeeming a code", () => {
  it("creates the grant the user approved and returns a token pair", async () => {
    const app = await buildApp();
    const res = await redeem(app, issueCode());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      access_token: expect.stringMatching(ACCESS_SHAPE),
      token_type: "Bearer",
      expires_in: 3600,
      scope: "mcp:read offline_access",
      refresh_token: expect.stringMatching(REFRESH_SHAPE),
    });
    expect(fake.db.grants()).toEqual([
      expect.objectContaining({
        userId: "user-1",
        clientId: CLAUDE_ID,
        clientLabel: "Claude",
        permission: "read",
        resource: RESOURCE,
        consentedAt: START,
        consentVersion: "2026-11-29",
        revokedAt: null,
      }),
    ]);
  });

  it("stores only digests, an hour for the access token and thirty days for the refresh token", async () => {
    const app = await buildApp();
    const tokens = await connect(app);
    expect(fake.db.tokens()).toEqual([
      expect.objectContaining({
        userId: "user-1",
        kind: "access",
        tokenHash: digest(tokens.access_token),
        expiresAt: new Date(START.getTime() + HOUR_MS),
      }),
      expect.objectContaining({
        userId: "user-1",
        kind: "refresh",
        tokenHash: digest(tokens.refresh_token),
        expiresAt: new Date(START.getTime() + 30 * DAY_MS),
      }),
    ]);
    const stored = JSON.stringify([fake.db.grants(), fake.db.tokens()]);
    expect(stored).not.toContain("klorn_o");
  });

  it("is never cached", async () => {
    const app = await buildApp();
    for (const res of [await redeem(app, issueCode()), await redeem(app, "f".repeat(64))]) {
      expect(res.headers["cache-control"]).toBe("no-store");
      expect(res.headers.pragma).toBe("no-cache");
    }
  });

  it("gives no refresh token without offline_access", async () => {
    const app = await buildApp();
    const res = await redeem(app, issueCode({ offlineAccess: false }));
    expect(res.json()).toMatchObject({ scope: "mcp:read" });
    expect(res.json()).not.toHaveProperty("refresh_token");
    expect(fake.db.tokens().map((t) => t.kind)).toEqual(["access"]);
  });

  it("names mcp:write only while write tools are on, and keeps what the user allowed", async () => {
    const app = await buildApp();
    const off = await redeem(app, issueCode({ permission: "read_write" }));
    expect(off.json().scope).toBe("mcp:read offline_access");
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const on = await redeem(app, issueCode({ permission: "read_write" }));
    expect(on.json().scope).toBe("mcp:read mcp:write offline_access");
    expect(fake.db.grants().map((g) => g.permission)).toEqual(["read_write", "read_write"]);
  });

  it("accepts a request without redirect_uri or resource (PKCE and the code bind it)", async () => {
    const app = await buildApp();
    const res = await redeem(app, issueCode(), { redirect_uri: undefined, resource: undefined });
    expect(res.statusCode).toBe(200);
  });

  it.each<[string, Params, string]>([
    ["a wrong verifier", { code_verifier: "x".repeat(43) }, "invalid_grant"],
    ["a malformed verifier", { code_verifier: "short" }, "invalid_grant"],
    ["another redirect URI", { redirect_uri: `${CALLBACK}/` }, "invalid_grant"],
    ["another allowlisted client", { client_id: CHATGPT_ID }, "invalid_grant"],
    ["another resource", { resource: `${RESOURCE}/` }, "invalid_target"],
  ])("refuses %s and burns the code", async (_name, overrides, error) => {
    const app = await buildApp();
    const code = issueCode();
    expectOAuthError(await redeem(app, code, overrides), error);
    expectOAuthError(await redeem(app, code), "invalid_grant");
    expect(fake.db.grants()).toEqual([]);
  });

  it("refuses a code issued for an issuer that has since changed", async () => {
    const app = await buildApp();
    const code = issueCode({ resource: "https://old.klorn.ai/api/mcp" });
    expectOAuthError(await redeem(app, code, { resource: undefined }), "invalid_target");
    expect(fake.db.grants()).toEqual([]);
  });

  it("refuses an unknown and an expired code", async () => {
    const app = await buildApp();
    expectOAuthError(await redeem(app, "f".repeat(64)), "invalid_grant");
    const code = issueCode();
    advance(AUTHORIZATION_CODE_TTL_MS);
    expectOAuthError(await redeem(app, code), "invalid_grant");
  });

  it("creates nothing for a user who may not use MCP", async () => {
    entitlement.mayUseMcp.mockResolvedValue(false);
    const app = await buildApp();
    expectOAuthError(await redeem(app, issueCode()), "invalid_grant");
    expect(entitlement.mayUseMcp).toHaveBeenCalledWith("user-1");
    expect(fake.db.grants()).toEqual([]);
  });

  it("refuses when the data-wipe fence rejects the grant", async () => {
    const app = await buildApp();
    fake.db.onGrantInsert(async () => {
      throw new DataWipeFenceError();
    });
    expectOAuthError(await redeem(app, issueCode()), "invalid_grant");
    expect(fake.db.grants()).toEqual([]);
  });

  it("does not hide any other storage failure as a refused grant", async () => {
    const app = await buildApp();
    fake.db.onGrantInsert(async () => {
      throw new Error("connection lost");
    });
    expect((await redeem(app, issueCode())).statusCode).toBe(500);
    expect(fake.db.grants()).toEqual([]);
  });
});

describe("a replayed code", () => {
  it("revokes exactly the grant it created, and reports it once", async () => {
    const app = await buildApp();
    const other = await connect(app);
    const code = issueCode();
    const mine: Tokens = (await redeem(app, code)).json();

    expectOAuthError(await redeem(app, code), "invalid_grant");
    expectOAuthError(await redeem(app, code), "invalid_grant");

    expect(grantOf(mine.access_token)?.revokedAt).toEqual(START);
    expect(grantOf(other.access_token)?.revokedAt).toBeNull();
    expectOAuthError(await refresh(app, mine.refresh_token), "invalid_grant");
    expect((await refresh(app, other.refresh_token)).statusCode).toBe(200);
    expect(sentry.captureError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sentry.captureError.mock.calls)).not.toContain(code);
  });

  it("also ends a grant the first request was still writing", async () => {
    const app = await buildApp();
    const code = issueCode();
    let replay: Awaited<ReturnType<typeof redeem>> | undefined;
    fake.db.onGrantInsert(async () => {
      fake.db.onGrantInsert(async () => {});
      replay = await redeem(app, code);
    });
    const first = await redeem(app, code);
    expect(replay?.statusCode).toBe(400);
    expectOAuthError(first, "invalid_grant");
    expect(fake.db.grants()).toEqual([expect.objectContaining({ revokedAt: START })]);
  });
});

describe("telling the user an app was connected", () => {
  it("happens once, when the app first gets its tokens, and not on a refresh", async () => {
    const app = await buildApp();
    const res = await redeem(app, issueCode({ clientLabel: "ChatGPT", permission: "read_write" }));
    expect(res.statusCode).toBe(200);
    const told = {
      userId: "user-1",
      grantId: fake.db.grants()[0]?.id,
      name: "ChatGPT",
      permission: "read_write",
    };
    expect(notice.noteAppConnected).toHaveBeenCalledExactlyOnceWith(told);
    expect((await refresh(app, res.json().refresh_token)).statusCode).toBe(200);
    expect(notice.noteAppConnected).toHaveBeenCalledTimes(1);
  });

  it("does not happen when nothing is connected", async () => {
    const app = await buildApp();
    await redeem(app, "unknown-code");
    await redeem(app, issueCode(), { code_verifier: "x".repeat(43) });
    entitlement.mayUseMcp.mockResolvedValue(false);
    await redeem(app, issueCode());
    entitlement.mayUseMcp.mockResolvedValue(true);
    fake.db.onGrantInsert(async () => {
      throw new DataWipeFenceError();
    });
    await redeem(app, issueCode());
    expect(notice.noteAppConnected).not.toHaveBeenCalled();
  });

  it("does not happen when a replay ends the connection while it is being made", async () => {
    const app = await buildApp();
    const code = issueCode();
    fake.db.onGrantInsert(async () => {
      await redeem(app, code);
    });
    expectOAuthError(await redeem(app, code), "invalid_grant");
    expect(fake.db.grants()[0]?.revokedAt).not.toBeNull();
    expect(notice.noteAppConnected).not.toHaveBeenCalled();
  });
});

describe("refreshing", () => {
  it("rotates: a new pair, and the old refresh token is spent", async () => {
    const app = await buildApp();
    const first = await connect(app);
    advance(HOUR_MS);
    const res = await refresh(app, first.refresh_token);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const next: Tokens = res.json();
    expect(res.json()).toMatchObject({
      token_type: "Bearer",
      expires_in: 3600,
      scope: "mcp:read offline_access",
    });
    expect(next.refresh_token).toMatch(REFRESH_SHAPE);
    expect(next.refresh_token).not.toBe(first.refresh_token);
    expect(next.access_token).not.toBe(first.access_token);
    expect(grantOf(next.access_token)).toMatchObject({
      id: grantOf(first.refresh_token)?.id,
      lastUsedAt: new Date(START.getTime() + HOUR_MS),
    });
    expect((await refresh(app, next.refresh_token)).statusCode).toBe(200);
  });

  it("gives two racing refreshes exactly one winner and keeps the grant", async () => {
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    const results = await Promise.all([refresh(app, refresh_token), refresh(app, refresh_token)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 400]);
    expect(fake.db.tokens().filter((t) => t.kind === "refresh" && !t.rotatedAt)).toHaveLength(1);
    expect(fake.db.grants()[0]?.revokedAt).toBeNull();
  });

  it("only refuses a reused token within thirty seconds", async () => {
    const app = await buildApp();
    const first = await connect(app);
    const next: Tokens = (await refresh(app, first.refresh_token)).json();
    advance(30_000);
    expectOAuthError(await refresh(app, first.refresh_token), "invalid_grant");
    expect(grantOf(next.access_token)?.revokedAt).toBeNull();
    expect((await refresh(app, next.refresh_token)).statusCode).toBe(200);
    expect(sentry.captureError).not.toHaveBeenCalled();
  });

  it("revokes the whole grant, and only it, when a token is reused later", async () => {
    const app = await buildApp();
    const other = await connect(app);
    const first = await connect(app);
    const next: Tokens = (await refresh(app, first.refresh_token)).json();
    advance(30_001);
    expectOAuthError(await refresh(app, first.refresh_token), "invalid_grant");
    expect(grantOf(next.access_token)?.revokedAt).not.toBeNull();
    expectOAuthError(await refresh(app, next.refresh_token), "invalid_grant");
    expect((await refresh(app, other.refresh_token)).statusCode).toBe(200);
    expect(sentry.captureError).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(sentry.captureError.mock.calls)).not.toContain("klorn_ort_");
  });

  it("still catches a reuse after the spent token expired, until a refresh clears it", async () => {
    const app = await buildApp();
    const first = await connect(app);
    advance(29 * DAY_MS);
    const next: Tokens = (await refresh(app, first.refresh_token)).json();
    advance(2 * DAY_MS);
    expectOAuthError(await refresh(app, first.refresh_token), "invalid_grant");
    expect(grantOf(next.refresh_token)?.revokedAt).not.toBeNull();
  });

  it("refuses an access token, an unknown token, another client's token and an expired one", async () => {
    const app = await buildApp();
    const tokens = await connect(app);
    expectOAuthError(await refresh(app, tokens.access_token), "invalid_grant");
    expectOAuthError(await refresh(app, `klorn_ort_${"0".repeat(64)}`), "invalid_grant");
    expectOAuthError(await refresh(app, `klorn_sk_${"0".repeat(64)}`), "invalid_grant");
    expectOAuthError(
      await refresh(app, tokens.refresh_token, { client_id: CHATGPT_ID }),
      "invalid_grant",
    );
    expect((await refresh(app, tokens.refresh_token)).statusCode).toBe(200);

    const late = await connect(app);
    advance(30 * DAY_MS);
    expectOAuthError(await refresh(app, late.refresh_token), "invalid_grant");
    expect(grantOf(late.refresh_token)?.revokedAt).toBeNull();
  });

  it("refuses another resource, or one the issuer no longer serves, without spending the token", async () => {
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    expectOAuthError(
      await refresh(app, refresh_token, { resource: "https://evil.example/api/mcp" }),
      "invalid_target",
    );
    process.env.MCP_OAUTH_ISSUER = "https://api2.klorn.ai";
    expectOAuthError(await refresh(app, refresh_token, { resource: undefined }), "invalid_target");
    process.env.MCP_OAUTH_ISSUER = ISSUER;
    expect((await refresh(app, refresh_token)).statusCode).toBe(200);
  });

  it("stops when the subscription lapses, without spending the token", async () => {
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    entitlement.mayUseMcp.mockResolvedValue(false);
    expectOAuthError(await refresh(app, refresh_token), "invalid_grant");
    entitlement.mayUseMcp.mockResolvedValue(true);
    expect((await refresh(app, refresh_token)).statusCode).toBe(200);
  });

  it("never widens what the user allowed, whatever scope the client repeats", async () => {
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    const res = await refresh(app, refresh_token, { scope: "mcp:read mcp:write" });
    expect(res.json().scope).toBe("mcp:read offline_access");
  });

  it("drops only this grant's expired tokens, and keeps spent ones that have not expired", async () => {
    const app = await buildApp();
    const other = await connect(app);
    const first = await connect(app);
    advance(2 * HOUR_MS);
    await refresh(app, first.refresh_token);
    const hashes = new Set(fake.db.tokens().map((t) => t.tokenHash));
    expect(hashes.has(digest(first.access_token))).toBe(false);
    expect(hashes.has(digest(first.refresh_token))).toBe(true);
    expect(hashes.has(digest(other.access_token))).toBe(true);
  });

  it("locks the account before the token, as the data wipe and account deletion do", async () => {
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    await refresh(app, refresh_token);
    expect(fake.db.touched()).toEqual([
      'SELECT 1 FROM "User" WHERE "id" = ? FOR KEY SHARE',
      "update McpOAuthToken",
    ]);
  });

  it("mints nothing for an account deleted since the request was checked", async () => {
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    entitlement.mayUseMcp.mockImplementationOnce(async () => {
      fake.db.removeUsers();
      return true;
    });
    const before = fake.db.tokens().length;
    expectOAuthError(await refresh(app, refresh_token), "invalid_grant");
    expect(fake.db.tokens()).toHaveLength(before);
  });

  it("rolls the rotation back when the new pair cannot be stored", async () => {
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    const createMany = vi
      .spyOn(fake.db.client.mcpOAuthToken, "createMany")
      .mockRejectedValueOnce(new Error("connection lost"));
    expect((await refresh(app, refresh_token)).statusCode).toBe(500);
    createMany.mockRestore();
    expect((await refresh(app, refresh_token)).statusCode).toBe(200);
  });
});

describe("what the token endpoint refuses before touching a code", () => {
  it("a body over 16 KiB", async () => {
    const app = await buildApp();
    const code = issueCode();
    const body = form({ grant_type: "authorization_code", code, pad: "x".repeat(16 * 1024) });
    expect((await post(app, "token", body)).statusCode).toBe(413);
    expect((await redeem(app, code)).statusCode).toBe(200);
  });

  it.each<[string, string, Record<string, string>, string]>([
    ["a client secret", "client_secret=s", {}, "invalid_client"],
    ["a client assertion", "client_assertion=j", {}, "invalid_client"],
    ["HTTP Basic", "", { authorization: "Basic YTpi" }, "invalid_client"],
  ])("%s", async (_name, extra, headers, error) => {
    const app = await buildApp();
    const code = issueCode();
    const body = form({
      grant_type: "authorization_code",
      client_id: CLAUDE_ID,
      code,
      code_verifier: VERIFIER,
    });
    const res = await post(app, "token", extra ? `${body}&${extra}` : body, headers);
    expectOAuthError(res, error);
    expect(res.headers["www-authenticate"]).toBe(
      headers.authorization ? 'Basic realm="Klorn"' : undefined,
    );
    expect((await redeem(app, code)).statusCode).toBe(200);
  });

  it("a client that is not on the allowlist", async () => {
    const app = await buildApp();
    const code = issueCode();
    const client_id = "https://evil.example/client.json";
    expectOAuthError(await redeem(app, code, { client_id }), "invalid_client");
    expect((await redeem(app, code)).statusCode).toBe(200);
  });

  it("a JSON body, a repeated parameter and an unknown grant type", async () => {
    const app = await buildApp();
    const json = await post(app, "token", JSON.stringify({ grant_type: "authorization_code" }), {
      "content-type": "application/json",
    });
    expectOAuthError(json, "invalid_request");
    const repeated = `${form({ grant_type: "refresh_token", client_id: CLAUDE_ID })}&client_id=x`;
    expectOAuthError(await post(app, "token", repeated), "invalid_request");
    expectOAuthError(
      await post(app, "token", form({ grant_type: "password", client_id: CLAUDE_ID })),
      "unsupported_grant_type",
    );
  });
});

describe("revoking", () => {
  it.each([
    "access_token",
    "refresh_token",
  ] as const)("ends the grant from its %s", async (kind) => {
    const app = await buildApp();
    const other = await connect(app);
    const tokens = await connect(app);
    const res = await post(app, "revoke", form({ token: tokens[kind], client_id: CLAUDE_ID }));
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(grantOf(tokens.access_token)?.revokedAt).toEqual(START);
    expect(grantOf(other.access_token)?.revokedAt).toBeNull();
    expectOAuthError(await refresh(app, tokens.refresh_token), "invalid_grant");
  });

  it("answers the same for a known, a repeated and an unknown token", async () => {
    const app = await buildApp();
    const { refresh_token } = await connect(app);
    const answers = [
      await post(app, "revoke", form({ token: refresh_token })),
      await post(app, "revoke", form({ token: refresh_token })),
      await post(app, "revoke", form({ token: `klorn_ort_${"0".repeat(64)}` })),
      await post(app, "revoke", form({ token: "garbage", token_type_hint: "access_token" })),
    ];
    expect(new Set(answers.map((r) => `${r.statusCode}:${r.body}`))).toEqual(new Set(["200:"]));
  });

  it("lets an expired token end nothing", async () => {
    const app = await buildApp();
    const tokens = await connect(app);
    advance(HOUR_MS);
    const res = await post(app, "revoke", form({ token: tokens.access_token }));
    expect(res.statusCode).toBe(200);
    expect(grantOf(tokens.refresh_token)?.revokedAt).toBeNull();
  });

  it("refuses a missing token, a client secret and a JSON body", async () => {
    const app = await buildApp();
    expectOAuthError(await post(app, "revoke", form({ client_id: CLAUDE_ID })), "invalid_request");
    expectOAuthError(
      await post(app, "revoke", form({ token: "x", client_secret: "s" })),
      "invalid_client",
    );
    const json = await post(app, "revoke", JSON.stringify({ token: "x" }), {
      "content-type": "application/json",
    });
    expectOAuthError(json, "invalid_request");
  });
});
