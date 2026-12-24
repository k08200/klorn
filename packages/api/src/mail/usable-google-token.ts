/**
 * Google tokens that can still be used: a refresh token, or an access token
 * that has not expired. A row with neither is dead — getAuthedClient returns
 * null and logs "needs reconnect" — so it must not count as connected, or the
 * account attempts a Gmail and Calendar sync on every tick, forever.
 */
export function usableGoogleTokenWhere(userIds: string[], now: Date) {
  return {
    userId: { in: userIds },
    provider: "google",
    OR: [{ refreshToken: { not: null } }, { expiresAt: { gt: now } }],
  };
}
