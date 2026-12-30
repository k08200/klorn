/**
 * Alerts follow the session: whatever ends a user's sessions also ends where
 * that user's alerts are sent. A push token or web push subscription names no
 * session, so it outlives one unless it is removed here. Every client registers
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
 * End ONE session: its Device row, its socket, and the alerts that are certainly
 * its own. No column ties a push row to a session, so only two things are
 * certain: the browser that signs out names itself (`pushDeviceId`), and a user
 * with no session left has none that may ring. That second check is part of the
 * DELETE itself. One transaction, so a failed sign-out can simply be repeated.
 */
export async function endSession(
  session: { userId: string; tokenHash: string },
  pushDeviceId?: string,
): Promise<void> {
  const { userId, tokenHash } = session;
  const noSessionLeft = { where: { userId, user: { devices: { none: {} } } } };
  await prisma.$transaction([
    prisma.device.deleteMany({ where: { userId, tokenHash } }),
    ...(pushDeviceId
      ? [prisma.pushSubscription.deleteMany({ where: { userId, deviceId: pushDeviceId } })]
      : []),
    prisma.devicePushToken.deleteMany(noSessionLeft),
    prisma.pushSubscription.deleteMany(noSessionLeft),
  ]);
  closeSessionSockets(userId, tokenHash);
}
