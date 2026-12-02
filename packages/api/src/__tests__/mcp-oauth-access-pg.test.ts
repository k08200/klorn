import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of POST /api/mcp with an OAuth access token (step A7
// PR 4): the lookup through the token relation finds the grant, and a revoked
// or disconnected grant, an expired token, a data wipe and an account deletion
// each end in a 401. A mock cannot show the last two, which delete the rows.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { prisma } from "../db.js";
import {
  createGrant,
  disconnectGrant,
  findToken,
  listUsableGrants,
  ownsGrant,
  revokeGrant,
  rotateRefreshToken,
} from "../mcp-oauth/grants.js";
import { mcpRoutes } from "../routes/mcp.js";
import { purgeAllUserData } from "../user-deletion.js";

const describePg = url ? describe : describe.skip;
const ISSUER = "https://api.klorn.ai";
const created: string[] = [];
let app: FastifyInstance;

async function connect() {
  const user = await prisma.user.create({ data: { email: `access-${randomUUID()}@test.local` } });
  created.push(user.id);
  const grantId = randomUUID();
  const tokens = await createGrant(
    grantId,
    {
      userId: user.id,
      clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
      clientLabel: "Claude",
      redirectUri: "https://claude.ai/api/mcp/auth_callback",
      codeChallenge: "c".repeat(43),
      resource: `${ISSUER}/api/mcp`,
      permission: "read",
      offlineAccess: true,
      consentedAt: new Date().toISOString(),
      consentVersion: "2026-11-29",
    },
    new Date(),
  );
  return { userId: user.id, grantId, ...tokens };
}

const listTools = (accessToken: string) =>
  app.inject({
    method: "POST",
    url: "/api/mcp",
    headers: {
      authorization: `Bearer ${accessToken}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/list" },
  });

async function expectAccepted(accessToken: string) {
  const res = await listTools(accessToken);
  expect(res.statusCode).toBe(200);
  expect(res.json().result.tools.length).toBeGreaterThan(0);
}

async function expectRefused(accessToken: string) {
  const res = await listTools(accessToken);
  expect(res.statusCode).toBe(401);
  expect(res.headers["www-authenticate"]).toContain('error="invalid_token"');
}

beforeAll(async () => {
  vi.stubEnv("MCP_OAUTH_ENABLED", "true");
  vi.stubEnv("MCP_OAUTH_ISSUER", ISSUER);
  vi.stubEnv("WEB_URL", "https://app.klorn.ai");
  app = Fastify();
  await app.register(mcpRoutes, { prefix: "/api/mcp" });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await app.close();
  if (!url) return;
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describePg("POST /api/mcp with an OAuth access token (Postgres)", () => {
  it("accepts only its own grant's token, and records the use", async () => {
    const first = await connect();
    const second = await connect();
    await expectAccepted(first.accessToken);
    await vi.waitFor(async () => {
      const used = await prisma.mcpOAuthGrant.findMany({
        where: { id: { in: [first.grantId, second.grantId] }, lastUsedAt: { not: null } },
        select: { id: true },
      });
      expect(used).toEqual([{ id: first.grantId }]);
    });

    await revokeGrant(first.grantId, new Date());
    await expectRefused(first.accessToken);
    await expectAccepted(second.accessToken);
  });

  it("refuses an expired token while the one a refresh brought works", async () => {
    const { grantId, accessToken, refreshToken } = await connect();
    await prisma.mcpOAuthToken.updateMany({
      where: { grantId, kind: "access" },
      data: { expiresAt: new Date() },
    });
    await expectRefused(accessToken);

    const presented = await findToken(refreshToken ?? "");
    const rotated = presented && (await rotateRefreshToken(presented, new Date()));
    await expectAccepted(rotated?.accessToken ?? "");
  });

  it("lists, shows as owned and disconnects only the user's own connection", async () => {
    const mine = await connect();
    const theirs = await connect();
    const usable = async (userId: string, now = new Date()) =>
      (await listUsableGrants(userId, now)).map((grant) => grant.id);
    expect(await usable(mine.userId)).toEqual([mine.grantId]);
    expect(await ownsGrant(mine.userId, mine.grantId)).toBe(true);
    expect(await ownsGrant(mine.userId, theirs.grantId)).toBe(false);
    // Past the 30 days its refresh token lives, nothing is left to use.
    expect(await usable(mine.userId, new Date(Date.now() + 31 * 24 * 60 * 60_000))).toEqual([]);

    await disconnectGrant(mine.userId, theirs.grantId, new Date());
    await expectAccepted(theirs.accessToken);
    await disconnectGrant(mine.userId, mine.grantId, new Date());
    await expectRefused(mine.accessToken);
    expect(await usable(mine.userId)).toEqual([]);
    expect(await usable(theirs.userId)).toEqual([theirs.grantId]);
    expect(await ownsGrant(mine.userId, mine.grantId)).toBe(true);
  });

  it("leaves nothing usable when a disconnect races a refresh", async () => {
    for (let round = 0; round < 8; round++) {
      const { userId, grantId, accessToken, refreshToken } = await connect();
      const presented = await findToken(refreshToken ?? "");
      if (!presented) throw new Error("the refresh token is not stored");
      const [rotated] = await Promise.all([
        rotateRefreshToken(presented, new Date()),
        disconnectGrant(userId, grantId, new Date()),
      ]);
      await expectRefused(accessToken);
      if (rotated) {
        await expectRefused(rotated.accessToken);
        const next = await findToken(rotated.refreshToken);
        expect(next && (await rotateRefreshToken(next, new Date()))).toBeNull();
      }
      expect(await listUsableGrants(userId, new Date())).toEqual([]);
    }
  });

  it("refuses the token once the account's data is wiped, though the account remains", async () => {
    const { userId, accessToken } = await connect();
    await expectAccepted(accessToken);
    expect(await purgeAllUserData(userId)).toBe("purged");
    expect(await prisma.user.count({ where: { id: userId } })).toBe(1);
    await expectRefused(accessToken);
  });

  it("refuses the token once the account is deleted", async () => {
    const { userId, accessToken } = await connect();
    await expectAccepted(accessToken);
    await prisma.user.delete({ where: { id: userId } });
    await expectRefused(accessToken);
  });
});
