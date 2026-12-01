import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";

// Real-Postgres proof of the MCP OAuth grant store (step A7 PR 3). A mock
// cannot show what matters here: that racing refreshes have one winner under
// real row locks, that a refresh and a revocation cannot pass each other, that
// a refresh cannot deadlock with a data wipe or an account deletion, and that
// the fence's trigger rejects a grant and the wipe deletes the rest.
// Skipped unless KLORN_TEST_PG_URL points at a database with every migration
// applied; DATABASE_URL is set to the same URL because setup.ts loads db.ts first.
const url = vi.hoisted(() => {
  const value = process.env.KLORN_TEST_PG_URL;
  if (value) process.env.DATABASE_URL = value;
  return value;
});

vi.mock("../sentry.js", () => ({ captureError: vi.fn() }));

import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import type { AuthorizationCodeGrant } from "../mcp-oauth/authorization-codes.js";
import {
  createGrant,
  findToken,
  revokeGrant,
  rotateRefreshToken,
  type StoredToken,
} from "../mcp-oauth/grants.js";
import { isDataWipeFenceError } from "../privacy/data-wipe-fence.js";
import { purgeAllUserData } from "../user-deletion.js";

const describePg = url ? describe : describe.skip;
const RACERS = 8;
const created: string[] = [];

async function newUser(): Promise<string> {
  const user = await prisma.user.create({ data: { email: `oauth-${randomUUID()}@test.local` } });
  created.push(user.id);
  return user.id;
}

const approvedBy = (userId: string): AuthorizationCodeGrant => ({
  userId,
  clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  clientLabel: "Claude",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  codeChallenge: "c".repeat(43),
  resource: "https://api.klorn.ai/api/mcp",
  permission: "read",
  offlineAccess: true,
  consentedAt: new Date().toISOString(),
  consentVersion: "2026-11-29",
});

async function storedToken(token: string | null): Promise<StoredToken> {
  const stored = await findToken(token ?? "");
  if (!stored) throw new Error("the token is not stored");
  return stored;
}

interface Connection {
  grantId: string;
  refreshToken: string | null;
  /** The refresh token as a request reads it, before anything else happens. */
  presented: StoredToken;
}

async function connect(userId: string): Promise<Connection> {
  const grantId = randomUUID();
  const { refreshToken } = await createGrant(grantId, approvedBy(userId), new Date());
  return { grantId, refreshToken, presented: await storedToken(refreshToken) };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
const LOCK_POLL_MS = 25;
const MAX_LOCK_POLLS = 200; // 5 s, inside the transaction's 15 s

/**
 * Resolves once another session waits for a lock this transaction holds, and
 * throws if none ever does, so a deadlock test cannot pass without the two
 * having met. pg_locks, not pg_stat_activity: that view is a snapshot for the
 * whole transaction.
 */
async function untilSomeoneWaitsFor(tx: Tx): Promise<void> {
  for (let poll = 0; poll < MAX_LOCK_POLLS; poll++) {
    const [row] = await tx.$queryRaw<Array<{ waiting: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM pg_locks
        WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
      ) AS "waiting"`;
    if (row?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
  throw new Error("no session ever waited for this transaction's locks");
}

const unspentRefreshTokens = (grantId: string) =>
  prisma.mcpOAuthToken.count({ where: { grantId, kind: "refresh", rotatedAt: null } });

afterAll(async () => {
  if (!url) return;
  await prisma.user.deleteMany({ where: { id: { in: created } } });
  await prisma.$disconnect();
});

describePg("MCP OAuth grants (Postgres)", () => {
  it("gives racing refreshes of one token exactly one winner", async () => {
    const { grantId, presented } = await connect(await newUser());
    const results = await Promise.all(
      Array.from({ length: RACERS }, () => rotateRefreshToken(presented, new Date())),
    );
    expect(results.filter((result) => result !== null)).toHaveLength(1);
    expect(await unspentRefreshTokens(grantId)).toBe(1);
  });

  it("mints nothing once the grant is revoked, however the two interleave", async () => {
    const userId = await newUser();
    for (let round = 0; round < RACERS; round++) {
      const { grantId, refreshToken, presented } = await connect(userId);
      const [rotated, revoked] = await Promise.all([
        rotateRefreshToken(presented, new Date()),
        revokeGrant(grantId, new Date()),
      ]);
      expect(revoked).toBe(true);
      // Whichever came first, the newest token of this grant is dead.
      const newest = await storedToken(rotated ? rotated.refreshToken : refreshToken);
      expect(newest.grant.revokedAt).toBeInstanceOf(Date);
      expect(await rotateRefreshToken(newest, new Date())).toBeNull();
    }
  });

  it("does not deadlock with a transaction that locks the account, then deletes its tokens", async () => {
    // What the data wipe does (user-deletion.ts). A refresh that held its token
    // row while waiting for the account row would deadlock with it here.
    const userId = await newUser();
    const { presented } = await connect(userId);
    let refresh: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      refresh = rotateRefreshToken(presented, new Date()).catch((err: unknown) => err);
      await untilSomeoneWaitsFor(tx);
      await tx.mcpOAuthToken.deleteMany({ where: { userId } });
    }, INTERACTIVE_TX_OPTIONS);
    expect(await refresh).toBeNull();
  });

  it("does not deadlock with an account deletion", async () => {
    const userId = await newUser();
    const { presented } = await connect(userId);
    let refresh: Promise<unknown> = Promise.resolve();
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
      refresh = rotateRefreshToken(presented, new Date()).catch((err: unknown) => err);
      await untilSomeoneWaitsFor(tx);
      await tx.user.delete({ where: { id: userId } });
    }, INTERACTIVE_TX_OPTIONS);
    expect(await refresh).toBeNull();
  });

  it("drops the grant's expired tokens and keeps the spent one for reuse detection", async () => {
    const { grantId, presented } = await connect(await newUser());
    await prisma.mcpOAuthToken.updateMany({
      where: { grantId, kind: "access" },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await rotateRefreshToken(presented, new Date());
    const rows = await prisma.mcpOAuthToken.findMany({
      where: { grantId },
      select: { kind: true, rotatedAt: true },
    });
    expect(rows.filter((row) => row.kind === "access")).toHaveLength(1);
    expect(rows.filter((row) => row.kind === "refresh" && row.rotatedAt)).toHaveLength(1);
  });

  it("is wiped with the account's data, and a code approved before the wipe cannot reconnect", async () => {
    const userId = await newUser();
    const other = await connect(await newUser());
    const { presented } = await connect(userId);

    expect(await purgeAllUserData(userId)).toBe("purged");
    expect(await prisma.mcpOAuthGrant.count({ where: { userId } })).toBe(0);
    expect(await prisma.mcpOAuthToken.count({ where: { userId } })).toBe(0);
    expect(await prisma.mcpOAuthGrant.count({ where: { id: other.grantId } })).toBe(1);
    // A refresh that had already read the token finds nothing to spend.
    expect(await rotateRefreshToken(presented, new Date())).toBeNull();

    const late = await createGrant(randomUUID(), approvedBy(userId), new Date()).catch(
      (err: unknown) => err,
    );
    expect(isDataWipeFenceError(late)).toBe(true);
    expect(await prisma.mcpOAuthGrant.count({ where: { userId } })).toBe(0);
  });

  it("is refused by the database itself, not only by the app's own fence check", async () => {
    // createGrant above is stopped by the query hook (db.ts); a raw insert skips it.
    const userId = await newUser();
    expect(await purgeAllUserData(userId)).toBe("purged");
    const rejected = await prisma.$executeRaw`
      INSERT INTO "McpOAuthGrant"
        ("id", "userId", "clientId", "clientLabel", "permission", "resource", "consentedAt", "consentVersion")
      VALUES (${randomUUID()}, ${userId}, 'c', 'Claude', 'read', 'r', now(), 'v')`.catch(
      (err: unknown) => err,
    );
    expect(isDataWipeFenceError(rejected)).toBe(true);
  });

  it("goes with the account", async () => {
    const userId = await newUser();
    const { grantId } = await connect(userId);
    await prisma.user.delete({ where: { id: userId } });
    expect(await prisma.mcpOAuthGrant.count({ where: { id: grantId } })).toBe(0);
    expect(await prisma.mcpOAuthToken.count({ where: { grantId } })).toBe(0);
  });
});
