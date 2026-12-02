/**
 * MCP OAuth grants and their tokens in the database (step A7 PR 3).
 *
 * A grant is the unit of revocation: a token is good only while its grant is
 * live, so revoking one is a single update and a token minted by a request
 * already in flight is dead on arrival.
 */

import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import type { AuthorizationCodeGrant } from "./authorization-codes.js";
import { secretDigest } from "./secrets.js";
import { type MintedToken, mintToken, tokenKindOf } from "./tokens.js";

export interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string | null;
}

const STORED_TOKEN = {
  id: true,
  kind: true,
  expiresAt: true,
  rotatedAt: true,
  grant: {
    select: {
      id: true,
      userId: true,
      clientId: true,
      permission: true,
      resource: true,
      revokedAt: true,
    },
  },
} as const;

/** The stored row behind a presented token; null for an unknown or malformed one. */
export async function findToken(token: string) {
  if (!tokenKindOf(token)) return null;
  return prisma.mcpOAuthToken.findUnique({
    where: { tokenHash: secretDigest(token) },
    select: STORED_TOKEN,
  });
}

export type StoredToken = NonNullable<Awaited<ReturnType<typeof findToken>>>;

/**
 * The live grant behind an unexpired access token; null for anything else. One
 * query, because POST /api/mcp runs it on every call. Reading the token and
 * then its grant, as findToken does, takes two, and fails with an error rather
 * than a refusal if the grant is deleted between them.
 */
export async function findGrantByAccessToken(token: string, now: Date) {
  if (tokenKindOf(token) !== "access") return null;
  return prisma.mcpOAuthGrant.findFirst({
    where: {
      revokedAt: null,
      tokens: {
        some: { tokenHash: secretDigest(token), kind: "access", expiresAt: { gt: now } },
      },
    },
    select: {
      id: true,
      userId: true,
      clientId: true,
      permission: true,
      resource: true,
      lastUsedAt: true,
    },
  });
}

/** Note that a grant was used. A grant deleted meanwhile is no error. */
export async function recordGrantUse(grantId: string, now: Date): Promise<void> {
  await prisma.mcpOAuthGrant.updateMany({ where: { id: grantId }, data: { lastUsedAt: now } });
}

const rowsFor = (tokens: readonly MintedToken[], userId: string) =>
  tokens.map(({ row }) => ({ ...row, userId }));

/**
 * Store the grant a code was approved for, with its first tokens, in one
 * transaction (a nested create). Throws DataWipeFenceError when the account's data is being,
 * or was just, wiped.
 */
export async function createGrant(
  grantId: string,
  approved: AuthorizationCodeGrant,
  now: Date,
): Promise<IssuedTokens> {
  const access = mintToken("access", now);
  const refresh = approved.offlineAccess ? mintToken("refresh", now) : null;
  const minted = refresh ? [access, refresh] : [access];
  await prisma.mcpOAuthGrant.create({
    data: {
      id: grantId,
      userId: approved.userId,
      clientId: approved.clientId,
      clientLabel: approved.clientLabel,
      permission: approved.permission,
      resource: approved.resource,
      consentedAt: new Date(approved.consentedAt),
      consentVersion: approved.consentVersion,
      tokens: { createMany: { data: rowsFor(minted, approved.userId) } },
    },
  });
  return { accessToken: access.token, refreshToken: refresh?.token ?? null };
}

/**
 * Spend a refresh token for a new pair, or null when another request spent it
 * first, the grant was revoked meanwhile, or the account is gone.
 *
 * The account row is locked first, in the order the data wipe and account
 * deletion take it. Otherwise the insert's foreign key check would wait for
 * their lock on it while this transaction holds the token row they go on to
 * delete: a deadlock, which account deletion does not retry. KEY SHARE is the
 * lock that check takes anyway, and it does not block other refreshes.
 *
 * Both checks are conditional updates inside one transaction: the first has
 * exactly one winner among racing refreshes, and the second takes the grant
 * row's lock, so a refresh and a revocation cannot pass each other. If storing
 * the pair fails, the rollback leaves the presented token unspent. The grant's
 * expired tokens go in the same transaction, which bounds an active grant's
 * rows (log-retention.ts clears what an idle one leaves).
 */
export async function rotateRefreshToken(
  presented: StoredToken,
  now: Date,
): Promise<{ accessToken: string; refreshToken: string } | null> {
  const { id: grantId, userId } = presented.grant;
  const access = mintToken("access", now);
  const refresh = mintToken("refresh", now);
  return prisma.$transaction(async (tx) => {
    const account = await tx.$queryRaw<
      unknown[]
    >`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR KEY SHARE`;
    if (account.length !== 1) return null;
    const spent = await tx.mcpOAuthToken.updateMany({
      where: { id: presented.id, rotatedAt: null },
      data: { rotatedAt: now },
    });
    if (spent.count !== 1) return null;
    const live = await tx.mcpOAuthGrant.updateMany({
      where: { id: grantId, revokedAt: null },
      data: { lastUsedAt: now },
    });
    if (live.count !== 1) return null;
    await tx.mcpOAuthToken.deleteMany({ where: { grantId, expiresAt: { lte: now } } });
    await tx.mcpOAuthToken.createMany({
      data: rowsFor([access, refresh], userId).map((row) => ({ ...row, grantId })),
    });
    return { accessToken: access.token, refreshToken: refresh.token };
  }, INTERACTIVE_TX_OPTIONS);
}

/**
 * The user's connections that can still be used, newest first: not revoked,
 * with an access token or an unspent refresh token that has not expired. No
 * `take`: the list must not hide a connection that still works.
 */
export async function listUsableGrants(userId: string, now: Date) {
  return prisma.mcpOAuthGrant.findMany({
    where: {
      userId,
      revokedAt: null,
      tokens: { some: { rotatedAt: null, expiresAt: { gt: now } } },
    },
    select: {
      id: true,
      clientLabel: true,
      permission: true,
      createdAt: true,
      lastUsedAt: true,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

/** Whether the grant is this user's, whether or not it has ended. */
export async function ownsGrant(userId: string, grantId: string): Promise<boolean> {
  const grant = await prisma.mcpOAuthGrant.findFirst({
    where: { id: grantId, userId },
    select: { id: true },
  });
  return grant !== null;
}

/**
 * End one of the user's own grants, and every token minted from it. Does
 * nothing for one that is not theirs, has ended, or does not exist.
 */
export async function disconnectGrant(userId: string, grantId: string, now: Date): Promise<void> {
  await prisma.mcpOAuthGrant.updateMany({
    where: { id: grantId, userId, revokedAt: null },
    data: { revokedAt: now },
  });
}

/**
 * End a grant and every token minted from it. False when it was not live. It
 * does not check who asks: only for a caller that has proved it may, by holding
 * the grant's token or a replayed code. A user's own request goes through
 * disconnectGrant.
 */
export async function revokeGrant(grantId: string, now: Date): Promise<boolean> {
  const { count } = await prisma.mcpOAuthGrant.updateMany({
    where: { id: grantId, revokedAt: null },
    data: { revokedAt: now },
  });
  return count > 0;
}
