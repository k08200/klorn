/**
 * What the user's own moves teach: after the last two of this sender in this situation went
 * the same way by hand, the next one goes there too. Not for what warns or rings by the
 * standard, and never away from the user on fewer than two moves.
 */

import type { MailState } from "@klorn/contract";
import { prisma } from "../db.js";
import type { Settled } from "./settle.js";

const NEVER_LEARNED = new Set(["caution", "unsure", "unread", "still", "s3", "s37", "s47", "s48"]);
const MOVES = 2;

export async function withLearned(
  userId: string,
  matterId: string,
  address: string | null,
  settled: Settled,
): Promise<Settled> {
  if (!address || NEVER_LEARNED.has(settled.reason) || settled.ring) return settled;
  const moves = await prisma.mailMatter.findMany({
    where: {
      userId,
      address,
      movedReason: settled.reason,
      movedTo: { not: null },
      // This matter's own move was about its earlier mail.
      id: { not: matterId },
    },
    orderBy: { updatedAt: "desc" },
    take: MOVES,
    select: { movedTo: true },
  });
  const to = moves[0]?.movedTo as MailState | undefined;
  if (!to || moves.length < MOVES || moves.some((move) => move.movedTo !== to)) return settled;
  return to === settled.state ? settled : { state: to, reason: "learned", ring: false };
}
