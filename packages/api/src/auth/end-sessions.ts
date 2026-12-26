/**
 * Alerts follow the session: whatever ends a user's sessions also ends where
 * that user's alerts are sent. A push token or web push subscription outlives its
 * session unless it is removed here. Every client registers
 * again at its next sign-in (web: components/push-register.tsx; phone:
 * apps/mobile push/PushLayer.tsx). Telegram is linked to the account, not to a
 * session, and stays.
 */

import type { Prisma } from "@prisma/client";
import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import { closeSessionSockets } from "./open-sockets.js";

/**
 * Sign the user out everywhere. `invalidate` writes the session epoch (with the
 * new password, say) and returns false when it changed nothing; then nothing is
 * removed. All of it is one transaction: a password change never succeeds while
 * a signed-out device keeps its alerts.
 */
export async function endAllSessions(
  userId: string,
  invalidate: (tx: Prisma.TransactionClient) => Promise<boolean>,
): Promise<boolean> {
  const ended = await prisma.$transaction(async (tx) => {
    if (!(await invalidate(tx))) return false;
    const mine = { where: { userId } };
    await tx.device.deleteMany(mine);
    await tx.devicePushToken.deleteMany(mine);
    await tx.pushSubscription.deleteMany(mine);
    return true;
  }, INTERACTIVE_TX_OPTIONS);
  if (ended) closeSessionSockets(userId);
  return ended;
}

/**
 * End these sessions of the user (a sign-out, a device removed in Settings, the
 * plan's device limit): their Device rows, their sockets, and their alerts. A
 * push row goes when one of the sessions registered it, when it belongs to the
 * browser that signs out and names itself (`pushDeviceId`), or when the user has
 * no session left. A row from before `sessionId` existed has only the last two.
 * One transaction, so a failed sign-out can simply be repeated.
 */
export async function endSessions(
  userId: string,
  sessions: ReadonlyArray<{ id: string; tokenHash: string }>,
  pushDeviceId?: string,
): Promise<void> {
  const ids = sessions.map((session) => session.id);
  const theirs = [{ sessionId: { in: ids } }, { user: { devices: { none: {} } } }];
  await prisma.$transaction([
    prisma.device.deleteMany({ where: { userId, id: { in: ids } } }),
    prisma.devicePushToken.deleteMany({ where: { userId, OR: theirs } }),
    prisma.pushSubscription.deleteMany({
      where: { userId, OR: [...theirs, ...(pushDeviceId ? [{ deviceId: pushDeviceId }] : [])] },
    }),
  ]);
  for (const { tokenHash } of sessions) closeSessionSockets(userId, tokenHash);
}
