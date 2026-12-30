/**
 * The data-wipe check for background work that keeps rows in a table the fence
 * trigger leaves alone (UNFENCED_MODELS in data-wipe-fence.ts).
 *
 * It asks the database, not this process's snapshot, so a wipe or an account
 * deletion served by another instance counts too. `startedAt` is when the work
 * began (workStartedAt), as for the fence itself.
 */

import type { Prisma } from "@prisma/client";
import { INTERACTIVE_TX_OPTIONS, prisma } from "../db.js";
import { dataWipeBlocks } from "./data-wipe-fence.js";

/** False when the account is gone, or its data was wiped after the work began. */
export async function accountAllowsWork(userId: string, startedAt: Date): Promise<boolean> {
  const account = await prisma.user.findUnique({
    where: { id: userId },
    select: { dataWipe: { select: { purgedAt: true, fenceUntil: true } } },
  });
  return account !== null && !(account.dataWipe && dataWipeBlocks(account.dataWipe, startedAt));
}

/**
 * Runs `write` unless the account is gone or its data was wiped after the work
 * began; false when it did not run. Holds the account row FOR KEY SHARE, as the
 * fence trigger does, which the wipe's FOR UPDATE and the account's deletion
 * wait for: a write that got there first is purged with the rest, a later one
 * sees the wipe.
 */
export async function writeUnlessWiped(
  userId: string,
  startedAt: Date,
  write: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const account = await tx.$queryRaw<
      unknown[]
    >`SELECT 1 FROM "User" WHERE "id" = ${userId} FOR KEY SHARE`;
    if (account.length !== 1) return false;
    const wipe = await tx.dataWipe.findUnique({
      where: { userId },
      select: { purgedAt: true, fenceUntil: true },
    });
    if (wipe && dataWipeBlocks(wipe, startedAt)) return false;
    await write(tx);
    return true;
  }, INTERACTIVE_TX_OPTIONS);
}
