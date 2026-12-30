import { prisma } from "../db.js";

/**
 * The rows that say which mail accounts a user has, read once for a request
 * that needs them for several things (Today's "Needs you": account health,
 * account names, which mailboxes to check, the user's own addresses). Each
 * reader below still reads for itself when it is not handed these.
 *
 * No secret leaves this module: of the Google refresh token only whether there
 * is one.
 */
export async function readUserAccounts(userId: string) {
  const [user, tokens, linked] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, primaryInboxLabel: true },
    }),
    prisma.userToken.findMany({
      where: { userId },
      select: { provider: true, refreshToken: true, lastSyncedAt: true, googleEmail: true },
    }),
    prisma.linkedInboxAccount.findMany({
      where: { userId },
      select: {
        id: true,
        email: true,
        provider: true,
        label: true,
        needsReconnect: true,
        lastSyncedAt: true,
        syncErrorCode: true,
        syncErrorAt: true,
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);
  return {
    user,
    tokens: tokens.map(({ refreshToken, ...token }) => ({
      ...token,
      hasRefreshToken: !!refreshToken,
    })),
    linked,
  };
}

export type UserAccounts = Awaited<ReturnType<typeof readUserAccounts>>;
/** Handed on while it is read; undefined when it could not be, and the reader then asks itself. */
export type SharedUserAccounts = Promise<UserAccounts | undefined>;
