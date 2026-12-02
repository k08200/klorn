/**
 * Step A7 PR 5 (docs/mcp/oauth-authorization-server.md) — the connected-apps
 * routes, through the real plugin and an in-memory database that applies every
 * `where`, so a query that forgets the user shows up here.
 *
 *  - Dark while MCP OAuth is off (activity also while write tools are off).
 *  - A session is enough: a lapsed plan must not stop a user from seeing or
 *    disconnecting an app.
 *  - Only the user's own connections are listed, ended or read. An id that is
 *    not theirs is answered like one that does not exist.
 */

import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  db: null as unknown as ReturnType<
    typeof import("./helpers/fake-mcp-oauth-db.js").createFakeMcpOAuthDb
  >,
}));
const audit = vi.hoisted(() => ({ findMany: vi.fn(), rows: [] as Record<string, unknown>[] }));

vi.mock("../db.js", async () => {
  const { createFakeMcpOAuthDb } = await import("./helpers/fake-mcp-oauth-db.js");
  fake.db = createFakeMcpOAuthDb();
  const prisma = Object.assign(fake.db.client, { mcpWriteAudit: audit });
  return { prisma, db: prisma, INTERACTIVE_TX_OPTIONS: {} };
});
vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));
vi.mock("../billing/entitlement-guard.js", () => ({
  requireEntitled: async (
    _request: unknown,
    reply: { code(n: number): { send(b: object): void } },
  ) => reply.code(403).send({ code: "ENTITLEMENT_REQUIRED" }),
}));
vi.mock("../auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../auth.js")>()),
  requireAuth: async (
    request: { headers: Record<string, unknown>; userId?: unknown },
    reply: { code(n: number): { send(b: object): void } },
  ) => {
    if (!request.headers["x-user"]) return reply.code(401).send({ error: "no session" });
    request.userId = request.headers["x-user"];
  },
  getUserId: (request: { userId: string }) => request.userId,
}));

const { registerJsonBodyParser } = await import("../json-body-parser.js");
const { createGrant, findGrantByAccessToken, rotateRefreshToken, findToken } = await import(
  "../mcp-oauth/grants.js"
);
const { mcpOAuthGrantRoutes } = await import("../routes/mcp-oauth-grants.js");
const { rateLimitOptions } = await import("../security/rate-limit-identity.js");
const { answerRouteNotFound } = await import("../security/request-log.js");

const START = new Date("2026-12-02T00:00:00.000Z");
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const ME = "user-1";
const OTHER = "user-2";
const BASE = "/api/mcp-oauth/grants";
const UNKNOWN_ID = "00000000-0000-4000-8000-000000000000";
const MALFORMED = ["oauth:grant-1", "a b", "%00", "x".repeat(65), "grant-1%2Factivity"];
const NOT_FOUND = { error: "Connected app not found", code: "APP_NOT_FOUND" };

type Approval = Parameters<typeof createGrant>[1];

function connect(id: string, overrides: Partial<Approval> = {}) {
  return createGrant(
    id,
    {
      userId: ME,
      clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
      clientLabel: "Claude",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      codeChallenge: "c".repeat(43),
      resource: "https://api.klorn.ai/api/mcp",
      permission: "read",
      offlineAccess: true,
      consentedAt: START.toISOString(),
      consentVersion: "2026-11-29",
      ...overrides,
    },
    new Date(),
  );
}

async function buildApp(options: { limited?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify();
  registerJsonBodyParser(app);
  app.setNotFoundHandler(answerRouteNotFound);
  if (options.limited) await app.register(rateLimit, rateLimitOptions([]));
  await app.register(mcpOAuthGrantRoutes, { prefix: "/api/mcp-oauth" });
  return app;
}

async function call(method: "GET" | "DELETE", url: string, user: string | null = ME) {
  const app = await buildApp();
  // The web client sends this content type on every request, without a body.
  const headers = { "content-type": "application/json", ...(user ? { "x-user": user } : {}) };
  const res = await app.inject({ method, url, headers });
  await app.close();
  return res;
}
const list = async (user = ME) => (await call("GET", BASE, user)).json();
const ids = async (user = ME): Promise<string[]> =>
  (await list(user)).apps.map((app: { id: string }) => app.id);
const revokedAt = (id: string) => fake.db.grants().find((grant) => grant.id === id)?.revokedAt;

beforeEach(() => {
  vi.stubEnv("MCP_OAUTH_ENABLED", "true");
  vi.stubEnv("MCP_OAUTH_ISSUER", "https://api.klorn.ai");
  vi.stubEnv("WEB_URL", "https://app.klorn.ai");
  vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "");
  vi.useFakeTimers({ toFake: ["Date"], now: START });
  fake.db.reset([{ id: ME }, { id: OTHER }]);
  audit.rows = [];
  audit.findMany.mockImplementation(
    async ({ where }: { where: { userId: string; apiKeyId: string } }) =>
      audit.rows.filter((r) => r.userId === where.userId && r.apiKeyId === where.apiKeyId),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("dark", () => {
  const routes = [
    ["GET", BASE],
    ["DELETE", `${BASE}/${UNKNOWN_ID}`],
    ["GET", `${BASE}/${UNKNOWN_ID}/activity`],
  ] as const;

  async function expectUnregistered(method: "GET" | "DELETE", url: string) {
    const bare = Fastify();
    registerJsonBodyParser(bare);
    bare.setNotFoundHandler(answerRouteNotFound);
    await bare.register(rateLimit, rateLimitOptions([]));
    const app = await buildApp({ limited: true });
    for (const headers of [{}, { "x-user": ME }]) {
      const dark = await app.inject({ method, url, headers });
      const unknown = await bare.inject({ method, url, headers });
      expect(dark.statusCode).toBe(404);
      expect(dark.body).toBe(unknown.body);
      expect(dark.json()).not.toHaveProperty("code");
      const { date: _dark, ...darkHeaders } = dark.headers;
      const { date: _unknown, ...unknownHeaders } = unknown.headers;
      expect(darkHeaders).toEqual(unknownHeaders);
    }
    await app.close();
    await bare.close();
  }

  it.each(
    routes,
  )("%s %s answers as an unregistered route while MCP OAuth is off", async (method, url) => {
    vi.stubEnv("MCP_OAUTH_ENABLED", "");
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
    await expectUnregistered(method, url);
  });

  it("keeps activity dark while write tools are off", async () => {
    await connect("grant-1");
    await expectUnregistered("GET", `${BASE}/grant-1/activity`);
    expect(audit.findMany).not.toHaveBeenCalled();
  });
});

describe("access", () => {
  it.each([
    ["GET", BASE],
    ["DELETE", `${BASE}/grant-1`],
    ["GET", `${BASE}/grant-1/activity`],
  ] as const)("%s %s needs a session", async (method, url) => {
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
    await connect("grant-1");
    expect((await call(method, url, null)).statusCode).toBe(401);
    expect(revokedAt("grant-1")).toBeNull();
  });

  it("needs no active plan, so a lapsed user can still disconnect an app", async () => {
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
    await connect("grant-1");
    expect((await call("GET", BASE)).statusCode).toBe(200);
    expect((await call("GET", `${BASE}/grant-1/activity`)).statusCode).toBe(200);
    expect((await call("DELETE", `${BASE}/grant-1`)).statusCode).toBe(200);
    expect(revokedAt("grant-1")).toEqual(START);
  });

  it("allows 30 requests a minute on each route, counted apart", async () => {
    const app = await buildApp({ limited: true });
    const headers = { "x-user": ME };
    const hit = async (method: "GET" | "DELETE", url: string) =>
      (await app.inject({ method, url, headers })).statusCode;
    for (let i = 0; i < 30; i++) expect(await hit("GET", BASE)).toBe(200);
    expect(await hit("GET", BASE)).toBe(429);
    expect(await hit("DELETE", `${BASE}/${UNKNOWN_ID}`)).toBe(200);
    await app.close();
  });
});

describe("GET /grants", () => {
  it("lists only the user's own apps, newest first, with nothing else from the row", async () => {
    await connect("grant-1");
    vi.setSystemTime(START.getTime() + HOUR_MS);
    await connect("grant-2", { clientLabel: "ChatGPT" });
    await connect("grant-3", { userId: OTHER });
    expect(await list()).toEqual({
      apps: [
        {
          id: "grant-2",
          name: "ChatGPT",
          permission: "read",
          connectedAt: new Date(START.getTime() + HOUR_MS).toISOString(),
          lastUsedAt: null,
        },
        {
          id: "grant-1",
          name: "Claude",
          permission: "read",
          connectedAt: START.toISOString(),
          lastUsedAt: null,
        },
      ],
    });
    expect(await ids(OTHER)).toEqual(["grant-3"]);
  });

  it("says when an app was last used", async () => {
    const { refreshToken } = await connect("grant-1");
    vi.setSystemTime(START.getTime() + HOUR_MS);
    const presented = await findToken(refreshToken ?? "");
    if (presented) await rotateRefreshToken(presented, new Date());
    expect((await list()).apps[0].lastUsedAt).toBe(new Date(Date.now()).toISOString());
  });

  it("shows the permission an app has now, and the write flag only while it is on", async () => {
    await connect("grant-1", { permission: "read_write" });
    const off = await list();
    expect(off.apps[0].permission).toBe("read");
    expect(off).not.toHaveProperty("writeToolsAvailable");
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
    expect(await list()).toMatchObject({
      apps: [{ permission: "read_write" }],
      writeToolsAvailable: true,
    });
  });

  it("drops an app once its last token has expired, and not before", async () => {
    await connect("short", { offlineAccess: false });
    await connect("long");
    vi.setSystemTime(START.getTime() + HOUR_MS - 1);
    expect((await ids()).sort()).toEqual(["long", "short"]);
    vi.setSystemTime(START.getTime() + HOUR_MS);
    expect(await ids()).toEqual(["long"]);
    vi.setSystemTime(START.getTime() + 30 * DAY_MS - 1);
    expect(await ids()).toEqual(["long"]);
    vi.setSystemTime(START.getTime() + 30 * DAY_MS);
    expect(await ids()).toEqual([]);
  });

  it("does not count a spent refresh token as one the app can still use", async () => {
    const { refreshToken } = await connect("grant-1");
    await fake.db.client.mcpOAuthToken.updateMany({
      where: { kind: "refresh" },
      data: { rotatedAt: START },
    });
    expect(refreshToken).not.toBeNull();
    vi.setSystemTime(START.getTime() + HOUR_MS);
    expect(await ids()).toEqual([]);
  });
});

describe("DELETE /grants/:id", () => {
  it("ends the connection at once, and takes it off the list", async () => {
    const { accessToken } = await connect("grant-1");
    await connect("grant-2");
    const res = await call("DELETE", `${BASE}/grant-1`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ disconnected: true });
    expect(await findGrantByAccessToken(accessToken, new Date())).toBeNull();
    expect(await ids()).toEqual(["grant-2"]);
  });

  it("never touches someone else's connection, and answers as for an id that does not exist", async () => {
    const { accessToken } = await connect("grant-1", { userId: OTHER });
    const foreign = await call("DELETE", `${BASE}/grant-1`);
    const unknown = await call("DELETE", `${BASE}/${UNKNOWN_ID}`);
    expect(foreign.statusCode).toBe(200);
    expect(foreign.body).toBe(unknown.body);
    expect(revokedAt("grant-1")).toBeNull();
    expect(await findGrantByAccessToken(accessToken, new Date())).not.toBeNull();
  });

  it("keeps the time it first ended when asked again", async () => {
    await connect("grant-1");
    await call("DELETE", `${BASE}/grant-1`);
    vi.setSystemTime(START.getTime() + HOUR_MS);
    expect((await call("DELETE", `${BASE}/grant-1`)).json()).toEqual({ disconnected: true });
    expect(revokedAt("grant-1")).toEqual(START);
  });

  it("answers a malformed id the same way, without a query", async () => {
    const update = vi.spyOn(fake.db.client.mcpOAuthGrant, "updateMany");
    for (const id of MALFORMED) {
      const res = await call("DELETE", `${BASE}/${id}`);
      expect(res.statusCode, id).toBe(200);
      expect(res.json(), id).toEqual({ disconnected: true });
    }
    expect(update).not.toHaveBeenCalled();
  });
});

describe("GET /grants/:id/activity", () => {
  const row = (userId: string, apiKeyId: string) => ({
    id: "audit-1",
    userId,
    apiKeyId,
    argsHash: "secret-hash",
    tool: "mark_read",
    outcome: "ok",
    reason: null,
    targetId: "m1",
    createdAt: START,
  });

  beforeEach(() => {
    vi.stubEnv("MCP_WRITE_TOOLS_ENABLED", "true");
  });

  it("shows what the app did, and nothing else from the audit", async () => {
    await connect("grant-1");
    audit.rows = [row(ME, "oauth:grant-1"), row(ME, "grant-1"), row(ME, "oauth:grant-2")];
    const res = await call("GET", `${BASE}/grant-1/activity`);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      activity: [
        {
          tool: "mark_read",
          outcome: "ok",
          reason: null,
          targetId: "m1",
          createdAt: START.toISOString(),
        },
      ],
    });
  });

  it("still answers for an app the user has disconnected", async () => {
    await connect("grant-1");
    await call("DELETE", `${BASE}/grant-1`);
    audit.rows = [row(ME, "oauth:grant-1")];
    expect((await call("GET", `${BASE}/grant-1/activity`)).json().activity).toHaveLength(1);
  });

  it("answers someone else's, an unknown and a malformed id alike, without reading the audit", async () => {
    await connect("grant-1", { userId: OTHER });
    audit.rows = [row(OTHER, "oauth:grant-1"), row(ME, "oauth:grant-1")];
    const lookups = vi.spyOn(fake.db.client.mcpOAuthGrant, "findFirst");
    for (const id of ["grant-1", UNKNOWN_ID]) {
      const res = await call("GET", `${BASE}/${id}/activity`);
      expect(res.statusCode, id).toBe(404);
      expect(res.json(), id).toEqual(NOT_FOUND);
    }
    lookups.mockClear();
    for (const id of MALFORMED) {
      const res = await call("GET", `${BASE}/${id}/activity`);
      expect(res.statusCode, id).toBe(404);
      expect(res.json(), id).toEqual(NOT_FOUND);
    }
    expect(lookups).not.toHaveBeenCalled();
    expect(audit.findMany).not.toHaveBeenCalled();
  });
});
