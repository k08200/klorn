/**
 * Which conversations Klorn answered (or tried to answer) unattended. Those
 * replies leave from the user's own address, and the other side's answer
 * quotes them, so a reader that looks only at addresses or text takes Klorn's
 * words for the user's.
 *
 * Two records, because either can be missing: the sent row (written after the
 * send, so a crash can lose it) and the thread slot (claimed before the send,
 * but removed after some weeks, and present for a try whose result is
 * unknown). Throws when it cannot tell: "none" would be a false answer.
 */

import { THREAD_SLOT_PREFIX, threadSlotKey } from "../agentcore/unattended-thread-slot.js";
import { prisma } from "../db.js";

export async function threadsWithAutomaticReply(
  userId: string,
  threadIds: readonly (string | null)[],
): Promise<Set<string>> {
  const ids = [...new Set(threadIds.filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Set();
  const [sent, slots] = await Promise.all([
    prisma.sentMessage.findMany({
      where: { userId, origin: "auto_reply", threadId: { in: ids } },
      select: { threadId: true },
    }),
    prisma.notification.findMany({
      where: { userId, dedupeKey: { in: ids.map(threadSlotKey) } },
      select: { dedupeKey: true },
    }),
  ]);
  return new Set([
    ...sent.flatMap((row) => (row.threadId ? [row.threadId] : [])),
    ...slots.flatMap((row) =>
      row.dedupeKey ? [row.dedupeKey.slice(THREAD_SLOT_PREFIX.length)] : [],
    ),
  ]);
}
