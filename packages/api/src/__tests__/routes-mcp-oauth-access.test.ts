/**
 * Step A7 PR 4 (docs/mcp/oauth-authorization-server.md) — POST /api/mcp with an
 * OAuth access token, through the real routes and an in-memory database.
 *
 *  - Dark while MCP_OAUTH_ENABLED is off: a token is refused as any junk bearer
 *    is, with no lookup, no challenge and no bucket of its own.
 *  - While live, every call checks the token, its grant, the client and the
 *    resource, so each of them cuts off a connected app at once.
 *  - A 401 says where to sign in; its body is the one API keys have always had.
 *  - The grant is the principal: `oauth:<grantId>` in the write audit.
 *  - No presented token, nor its digest, reaches a log, Sentry or a response.
 *  - Made-up tokens share their address's rate limit, lookups included, and
 *    filling it refuses no credential this server minted.
 */

import { createHash, randomBytes } from "node:crypto";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  db: null as unknown as ReturnType<
    typeof import("./helpers/fake-mcp-oauth-db.js").createFakeMcpOAuthDb
  >,
}));
const mocks = vi.hoisted(() => ({
  keyFindUnique: vi.fn(),
  auditCreate: vi.fn(),
  execute: vi.fn(),
  captureError: vi.fn(),
}));

vi.mock("../db.js", async () => {
  const { createFakeMcpOAuthDb } = await import("./helpers/fake-mcp-oauth-db.js");
  fake.db = createFakeMcpOAuthDb();
  const prisma = Object.assign(fake.db.client, {
    apiKey: { findUnique: mocks.keyFindUnique, update: vi.fn(async () => ({})) },
    mcpWriteAudit: { create: mocks.auditCreate, update: vi.fn(async () => ({})) },
  });
  return { prisma, db: prisma, INTERACTIVE_TX_OPTIONS: {} };
});
vi.mock("../sentry.js", () => ({ captureError: mocks.captureError }));
vi.mock("../agentcore/chat-engine.js", () => ({ CHAT_TOOL_NAMES: new Set(["list_emails"]) }));
vi.mock("../agentcore/tool-executor.js", () => ({
  ALL_TOOLS: ["list_emails", "mark_read"].map((name) => ({
    type: "function",
    function: { name, description: name, parameters: { type: "object", properties: {} } },
  })),
  executeToolCall: mocks.execute,
  isToolAllowedForPlan: () => true,
}));

const { requireAuth } = await import("../auth.js");
const { handleError } = await import("../error-handler.js");
const { hashApiKey, mintApiKey } = await import("../mcp/api-keys.js");
const { authenticateAccessToken } = await import("../mcp-oauth/access-token.js");
const { mcpOAuthSettings } = await import("../mcp-oauth/config.js");
const { createGrant, findToken, rotateRefreshToken } = await import("../mcp-oauth/grants.js");
const { mintCredential } = await import("../mcp/credential-mark.js");
const { callsByCaller, mcpRateLimitKey, mcpRoutes } = await import("../routes/mcp.js");
const { mcpOAuthTokenRoutes } = await import("../routes/mcp-oauth-token.js");
const { rateLimitOptions } = await import("../security/rate-limit-identity.js");
const { LOG_REDACTION, serializeRequestForLog } = await import("../security/request-log.js");

const ISSUER = "https://api.klorn.ai";
const RESOURCE = `${ISSUER}/api/mcp`;
const CLAUDE_ID = "https://claude.ai/oauth/mcp-oauth-client-metadata";
const ADDRESS = "203.0.113.9";
const START = new Date("2026-12-01T00:00:00.000Z");
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

const CHALLENGE = `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/api/mcp"`;
const INVALID_TOKEN = `${CHALLENGE}, error="invalid_token"`;
const REFUSED_BODY = {
  error: "A valid Klorn API key is required (Authorization: Bearer klorn_sk_…).",
};
const UNKNOWN_TOKEN = `klorn_oat_${"a".repeat(64)}`;
const API_KEY = mintApiKey();

const ENV = ["MCP_OAUTH_ENABLED", "MCP_OAUTH_ISSUER", "WEB_URL", "MCP_WRITE_TOOLS_ENABLED"];
const ORIGINAL = Object.fromEntries(ENV.map((name) => [name, process.env[name]]));

const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

type Approval = Parameters<typeof createGrant>[1];

async function connect(overrides: Partial<Approval> = {}, grantId = "grant-1") {
  const issued = await createGrant(
    grantId,
    {
      userId: "user-1",
      clientId: CLAUDE_ID,
      clientLabel: "Claude",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      codeChallenge: "c".repeat(43),
      resource: RESOURCE,
      permission: "read",
      offlineAccess: true,
      consentedAt: START.toISOString(),
      consentVersion: "2026-11-29",
      ...overrides,
    },
    new Date(),
  );
  return { accessToken: issued.accessToken, refreshToken: issued.refreshToken ?? "" };
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify();
  app.setErrorHandler(handleError);
  await app.register(mcpRoutes, { prefix: "/api/mcp" });
  await app.register(mcpOAuthTokenRoutes, { prefix: "/api/mcp-oauth" });
  return app;
}

type Rpc = Record<string, unknown>;
const LIST: Rpc = { method: "tools/list" };
const callTool = (name: string, args: Rpc = {}): Rpc => ({
  method: "tools/call",
  params: { name, arguments: args },
});

/** One request with this exact Authorization header, or none. */
const post = (
  app: FastifyInstance,
  authorization: string | null,
  rpc: Rpc = LIST,
  remoteAddress = ADDRESS,
) =>
  app.inject({
    method: "POST",
    url: "/api/mcp",
    remoteAddress,
    headers: {
      ...(authorization === null ? {} : { authorization }),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    payload: { jsonrpc: "2.0", id: 1, ...rpc },
  });

async function send(authorization: string | null, rpc?: Rpc) {
  const app = await buildApp();
  const res = await post(app, authorization, rpc);
  await app.close();
  return res;
}
const sendToken = (token: string, rpc?: Rpc) => send(`Bearer ${token}`, rpc);

async function expectRefused(token: string) {
  const res = await sendToken(token);
  expect(res.statusCode).toBe(401);
  expect(res.json()).toEqual(REFUSED_BODY);
  expect(res.headers["www-authenticate"]).toBe(INVALID_TOKEN);
}

const toolNames = async (token: string): Promise<string[]> =>
  (await sendToken(token)).json().result.tools.map((tool: { name: string }) => tool.name);

const grant = () => fake.db.grants()[0];
const grantLookups = () => vi.spyOn(fake.db.client.mcpOAuthGrant, "findFirst");
/** The last-used write and a refused audit are not awaited by the request. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

beforeEach(() => {
  process.env.MCP_OAUTH_ENABLED = "true";
  process.env.MCP_OAUTH_ISSUER = ISSUER;
  process.env.WEB_URL = "https://app.klorn.ai";
  delete process.env.MCP_WRITE_TOOLS_ENABLED;
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  fake.db.reset([{ id: "user-1", plan: "PRO", role: "USER" }]);
  mocks.keyFindUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) =>
    where.keyHash === hashApiKey(API_KEY.token)
      ? { id: "k1", userId: "user-1", permission: "read", revokedAt: null, lastUsedAt: START }
      : null,
  );
  mocks.auditCreate.mockResolvedValue({ id: "audit-1" });
  mocks.execute.mockResolvedValue(JSON.stringify({ ok: true }));
});

afterEach(() => {
  for (const name of ENV) {
    if (ORIGINAL[name] === undefined) delete process.env[name];
    else process.env[name] = ORIGINAL[name];
  }
  callsByCaller.reset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("dark while off", () => {
  it.each([
    ["the flag is off", () => delete process.env.MCP_OAUTH_ENABLED],
    ["the issuer is unusable", () => (process.env.MCP_OAUTH_ISSUER = `${ISSUER}/`)],
  ])("refuses a live token like any other bearer when %s", async (_why, turnOff) => {
    const { accessToken } = await connect();
    const lookups = grantLookups();
    turnOff();
    const token = await sendToken(accessToken);
    const junk = await sendToken("junk");
    expect(token.statusCode).toBe(401);
    expect(token.body).toBe(junk.body);
    expect(token.json()).toEqual(REFUSED_BODY);
    for (const res of [token, junk, await send(null)]) {
      expect(res.headers).not.toHaveProperty("www-authenticate");
    }
    expect(lookups).not.toHaveBeenCalled();
  });
});

describe("the sign-in challenge on a 401", () => {
  it.each([
    ["no Authorization header", null, CHALLENGE],
    ["another scheme", "Basic dXNlcjpwYXNz", CHALLENGE],
    ["an empty bearer", "Bearer ", CHALLENGE],
    ["an unknown access token", `Bearer ${UNKNOWN_TOKEN}`, INVALID_TOKEN],
    ["an unknown API key", `Bearer klorn_sk_${"b".repeat(64)}`, INVALID_TOKEN],
    ["a session token", "Bearer eyJx.jwt.token", INVALID_TOKEN],
  ])("with %s", async (_what, authorization, challenge) => {
    const res = await send(authorization);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(REFUSED_BODY);
    expect(res.headers["www-authenticate"]).toBe(challenge);
  });

  it("is sent when the account behind the token is gone", async () => {
    const { accessToken } = await connect();
    fake.db.removeUsers();
    const res = await sendToken(accessToken);
    expect(res.statusCode).toBe(401);
    expect(res.headers["www-authenticate"]).toBe(INVALID_TOKEN);
  });
});

describe("a live access token", () => {
  it("acts as the user who approved it", async () => {
    const { accessToken } = await connect();
    const res = await sendToken(accessToken, callTool("list_emails", { limit: 1 }));
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.headers).not.toHaveProperty("www-authenticate");
    expect(mocks.execute).toHaveBeenCalledWith("user-1", "list_emails", { limit: 1 });
  });

  it("is found by one query", async () => {
    const { accessToken } = await connect();
    const lookups = grantLookups();
    const tokenReads = vi.spyOn(fake.db.client.mcpOAuthToken, "findUnique");
    await sendToken(accessToken);
    expect(lookups).toHaveBeenCalledTimes(1);
    expect(tokenReads).not.toHaveBeenCalled();
  });

  it("is never a session", async () => {
    const { accessToken } = await connect();
    const app = Fastify();
    app.get("/session", { preHandler: requireAuth }, async () => ({ ok: true }));
    const headers = { authorization: `Bearer ${accessToken}` };
    const res = await app.inject({ url: "/session", headers });
    await app.close();
    expect(res.statusCode).toBe(401);
  });

  it("leaves API keys alone, with no OAuth query", async () => {
    const lookups = grantLookups();
    expect((await sendToken(API_KEY.token)).statusCode).toBe(200);
    expect(lookups).not.toHaveBeenCalled();
  });
});

describe("a refused token", () => {
  it("has expired, from its last millisecond on", async () => {
    const { accessToken } = await connect();
    advance(HOUR_MS - 1);
    expect((await sendToken(accessToken)).statusCode).toBe(200);
    advance(1);
    await expectRefused(accessToken);
  });

  it("has a server mark but is not stored: a mark never authenticates", async () => {
    for (const prefix of ["klorn_oat_", "klorn_sk_"] as const) {
      await expectRefused(mintCredential(prefix));
    }
  });

  it("belongs to a revoked grant", async () => {
    const { accessToken } = await connect();
    const app = await buildApp();
    await app.inject({
      method: "POST",
      url: "/api/mcp-oauth/revoke",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: `token=${accessToken}`,
    });
    await app.close();
    await expectRefused(accessToken);
  });

  it("was issued to a client no longer on the allowlist", async () => {
    const { accessToken } = await connect({ clientId: "https://example.com/client.json" });
    await expectRefused(accessToken);
  });

  it("was issued for another resource", async () => {
    const { accessToken } = await connect();
    process.env.MCP_OAUTH_ISSUER = "https://other.klorn.ai";
    const res = await sendToken(accessToken);
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual(REFUSED_BODY);
    expect(res.headers["www-authenticate"]).toBe(INVALID_TOKEN.replace("api.", "other."));
    await settle();
    expect(grant()?.lastUsedAt).toBeNull();
  });

  it("is a refresh token, or not a token's exact shape, without a query", async () => {
    const { accessToken, refreshToken } = await connect();
    const lookups = grantLookups();
    const wrong = [
      refreshToken,
      refreshToken.replace("klorn_ort_", "klorn_oat_").slice(0, -1),
      `${accessToken}0`,
      accessToken.toUpperCase(),
      accessToken.replace("klorn_oat_", ""),
    ];
    for (const token of wrong) await expectRefused(token);
    expect(lookups).not.toHaveBeenCalled();
  });

  it("is not stored as an access token", async () => {
    const { accessToken } = await connect();
    const data = { kind: "refresh" };
    await fake.db.client.mcpOAuthToken.updateMany({ where: { kind: "access" }, data });
    await expectRefused(accessToken);
  });

  it("is a refresh token's secret behind the access prefix", async () => {
    const { refreshToken } = await connect();
    await expectRefused(refreshToken.replace("klorn_ort_", "klorn_oat_"));
  });
});

describe("permission", () => {
  it("is read_write only while the write tools are on, as for an API key", async () => {
    const { accessToken } = await connect({ permission: "read_write" });
    expect(await toolNames(accessToken)).toEqual(["list_emails", "list_customer_replies"]);
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    expect(await toolNames(accessToken)).toContain("mark_read");
    delete process.env.MCP_WRITE_TOOLS_ENABLED;
    expect(await toolNames(accessToken)).toEqual(["list_emails", "list_customer_replies"]);
  });

  // The tool gate reads the flag as well, so the tool lists above cannot show this.
  it("is folded before anything else sees it", async () => {
    const { accessToken } = await connect({ permission: "read_write" });
    const principal = async () => {
      const settings = mcpOAuthSettings();
      return settings && authenticateAccessToken(accessToken, settings);
    };
    const expected = { userId: "user-1", keyId: "oauth:grant-1" };
    expect(await principal()).toEqual({ ...expected, permission: "read" });
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    expect(await principal()).toEqual({ ...expected, permission: "read_write" });
  });

  it("stays read for a read grant while the write tools are on", async () => {
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const { accessToken } = await connect();
    expect(await toolNames(accessToken)).toEqual(["list_emails", "list_customer_replies"]);
  });

  it.each([
    ["an allowed write", "read_write", "attempted"],
    ["a refused write", "read", "refused"],
  ] as const)("records %s under the grant", async (_what, permission, outcome) => {
    process.env.MCP_WRITE_TOOLS_ENABLED = "true";
    const grantId = `grant-${permission}`;
    const { accessToken } = await connect({ permission }, grantId);
    await sendToken(accessToken, callTool("mark_read", { email_id: "m1" }));
    await settle();
    expect(mocks.auditCreate).toHaveBeenCalledTimes(1);
    expect(mocks.auditCreate.mock.calls[0]?.[0]).toMatchObject({
      data: { userId: "user-1", apiKeyId: `oauth:${grantId}`, tool: "mark_read", outcome },
    });
  });
});

describe("when the grant was last used", () => {
  it("is recorded again only after five minutes", async () => {
    const { accessToken } = await connect();
    await sendToken(accessToken);
    await settle();
    expect(grant()?.lastUsedAt).toEqual(START);

    advance(5 * MINUTE_MS);
    await sendToken(accessToken);
    await settle();
    expect(grant()?.lastUsedAt).toEqual(START);

    advance(1);
    await sendToken(accessToken);
    await settle();
    expect(grant()?.lastUsedAt).toEqual(new Date(START.getTime() + 5 * MINUTE_MS + 1));
  });

  it("never fails the request, and a failure is reported by the grant's id", async () => {
    const { accessToken } = await connect();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(fake.db.client.mcpOAuthGrant, "updateMany").mockRejectedValue(new Error("down"));
    expect((await sendToken(accessToken)).statusCode).toBe(200);
    await settle();
    expect(mocks.captureError).toHaveBeenCalledTimes(1);
    expect(mocks.captureError.mock.calls[0]?.[1]).toMatchObject({
      tags: { scope: "mcp-oauth.last-used" },
      extra: { grantId: "grant-1" },
    });
  });

  it("is not recorded for a refused token", async () => {
    const { accessToken } = await connect({ clientId: "https://example.com/client.json" });
    await expectRefused(accessToken);
    await settle();
    expect(grant()?.lastUsedAt).toBeNull();
  });
});

describe("token leakage", () => {
  /** An app that logs as index.ts does, with every level on. */
  async function loggingApp(write: (line: string) => void) {
    const app = Fastify({
      logger: {
        level: "trace",
        serializers: { req: serializeRequestForLog },
        redact: LOG_REDACTION,
        stream: { write },
      },
    });
    app.setErrorHandler(handleError);
    await app.register(mcpRoutes, { prefix: "/api/mcp" });
    return app;
  }

  it("keeps presented tokens and their digests out of logs, Sentry and responses", async () => {
    const { accessToken, refreshToken } = await connect();
    const written: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.join(" ")));
    }
    const app = await loggingApp((line) => void written.push(line));
    const presented = [accessToken, refreshToken, UNKNOWN_TOKEN, API_KEY.token];
    for (const token of presented) written.push((await post(app, `Bearer ${token}`)).body);

    // A Prisma error can quote the call it rejected, the token's digest included.
    const echo = async (args: unknown) => {
      throw new Error(`Invalid invocation: ${JSON.stringify(args)}`);
    };
    grantLookups().mockImplementation(echo);
    mocks.keyFindUnique.mockImplementation(echo);
    for (const token of [accessToken, API_KEY.token]) {
      const failed = await post(app, `Bearer ${token}`);
      expect(failed.statusCode).toBe(500);
      written.push(failed.body);
    }
    await settle();
    await app.close();

    expect(mocks.captureError).toHaveBeenCalled();
    for (const [err, context] of mocks.captureError.mock.calls) {
      written.push(String(err), String((err as Error).stack), JSON.stringify(context));
    }
    const all = written.join("\n");
    expect(all).toContain('"url":"/api/mcp"');
    for (const token of presented) {
      expect(all).not.toContain(token.slice(-64));
      expect(all).not.toContain(createHash("sha256").update(token).digest("hex"));
    }
  });
});

describe("mcpRateLimitKey", () => {
  const keyFor = (token: string | null) =>
    mcpRateLimitKey({
      headers: token === null ? {} : { authorization: `Bearer ${token}` },
      socket: { remoteAddress: ADDRESS },
    } as unknown as FastifyRequest);

  it("gives each access token its own bucket, without the token in it", async () => {
    const [first, second] = [await connect(), await connect({}, "grant-2")];
    const key = keyFor(first.accessToken);
    expect(key).toMatch(/^mcp:[0-9a-f]{32}$/);
    expect(key).not.toBe(keyFor(second.accessToken));
    expect(first.accessToken).not.toContain(key.slice("mcp:".length));
  });

  it("puts everything else in its address's bucket", async () => {
    const { accessToken, refreshToken } = await connect();
    const shared = `mcp:invalid:${ADDRESS}`;
    for (const token of [UNKNOWN_TOKEN, refreshToken, `${accessToken}0`, "klorn_oat_junk"]) {
      expect(keyFor(token)).toBe(shared);
    }
    delete process.env.MCP_OAUTH_ENABLED;
    expect(keyFor(accessToken)).toBe(shared);
  });
});

describe("rate limits", () => {
  const PER_BUCKET = 60;
  const WITHOUT_TOKEN = 300;
  const madeUp = (prefix: string) => `${prefix}${randomBytes(32).toString("hex")}`;

  async function limitedApp() {
    const app = Fastify();
    app.setErrorHandler(handleError);
    await app.register(rateLimit, rateLimitOptions([]));
    await app.register(mcpRoutes, { prefix: "/api/mcp" });
    return app;
  }

  const status = async (app: FastifyInstance, token: string | null, address?: string) =>
    (await post(app, token === null ? null : `Bearer ${token}`, LIST, address)).statusCode;

  it("holds made-up tokens, of either kind, to one bucket and as many lookups per address", async () => {
    const app = await limitedApp();
    const lookups = grantLookups();
    for (let i = 0; i < PER_BUCKET; i++) {
      expect(await status(app, madeUp(i % 2 ? "klorn_oat_" : "klorn_sk_"))).toBe(401);
    }
    for (const prefix of ["klorn_oat_", "klorn_sk_"]) {
      expect(await status(app, madeUp(prefix))).toBe(429);
    }
    expect(lookups.mock.calls.length + mocks.keyFindUnique.mock.calls.length).toBe(PER_BUCKET);
    expect(await status(app, madeUp("klorn_oat_"), "198.51.100.7")).toBe(401);
    await app.close();
  });

  // Nothing is remembered between requests, so a first use right after a
  // restart is the same case.
  it("refuses no credential on its first use because its address's bucket is full", async () => {
    const app = await limitedApp();
    const { accessToken } = await connect();
    for (let i = 0; i < PER_BUCKET; i++) await status(app, madeUp("klorn_sk_"));
    expect(await status(app, madeUp("klorn_sk_"))).toBe(429);

    expect(await status(app, accessToken)).toBe(200);
    expect(await status(app, API_KEY.token)).toBe(200);
    // Nor a client asking where to sign in.
    const probe = await post(app, null);
    expect(probe.statusCode).toBe(401);
    expect(probe.headers["www-authenticate"]).toBe(CHALLENGE);
    await app.close();
  });

  it("counts requests without a token on their own", async () => {
    const app = await limitedApp();
    for (let i = 0; i < WITHOUT_TOKEN; i++) expect(await status(app, null)).toBe(401);
    expect(await status(app, null)).toBe(429);
    expect(mocks.keyFindUnique).not.toHaveBeenCalled();
    expect(await status(app, madeUp("klorn_oat_"))).toBe(401);
    expect(await status(app, API_KEY.token)).toBe(200);
    await app.close();
  });

  it("counts each credential on its own", async () => {
    const app = await limitedApp();
    const [first, second] = [await connect(), await connect({}, "grant-2")];
    for (const token of [first.accessToken, API_KEY.token]) {
      for (let i = 0; i < PER_BUCKET; i++) expect(await status(app, token)).toBe(200);
      expect(await status(app, token)).toBe(429);
    }
    expect(await status(app, second.accessToken)).toBe(200);
    await app.close();
  });

  it("counts a connection's requests across its tokens, so a refresh starts no new allowance", async () => {
    const app = await limitedApp();
    const { accessToken, refreshToken } = await connect();
    const presented = await findToken(refreshToken);
    const rotated = presented && (await rotateRefreshToken(presented, new Date()));
    for (let i = 0; i < PER_BUCKET; i++) expect(await status(app, accessToken)).toBe(200);

    const refused = await post(app, `Bearer ${rotated?.accessToken}`);
    expect(refused.statusCode).toBe(429);
    expect(refused.headers["retry-after"]).toBe("60");
    expect(refused.json()).toEqual({ error: "Too many requests" });
    const other = await connect({}, "grant-2");
    expect(await status(app, other.accessToken)).toBe(200);
    expect(await status(app, API_KEY.token)).toBe(200);

    advance(MINUTE_MS);
    expect(await status(app, rotated?.accessToken ?? "")).toBe(200);
    await app.close();
  });

  it("still accepts a key minted before marks, in its address's bucket", async () => {
    const app = await limitedApp();
    const old = madeUp("klorn_sk_");
    mocks.keyFindUnique.mockImplementation(async ({ where }: { where: { keyHash: string } }) =>
      where.keyHash === hashApiKey(old)
        ? { id: "k0", userId: "user-1", permission: "read", revokedAt: null, lastUsedAt: START }
        : null,
    );
    expect(await status(app, old)).toBe(200);
    for (let i = 1; i < PER_BUCKET; i++) await status(app, madeUp("klorn_sk_"));
    expect(await status(app, old)).toBe(429);
    await app.close();
  });
});
