/**
 * The start times a mail offers for a meeting, as the v3 facts stored them
 * (AttentionFacts.facts.event.proposedTimes). No model call: a mail judged
 * without facts offers nothing here. A mail with a calendar file is left out;
 * the calendar shows that invitation itself.
 */

import { prisma } from "../../db.js";
import { parseStoredFacts } from "./facts-store.js";

/** More than this is a list to choose from, not something to draw in a week. */
export const MAX_OFFERED_TIMES = 5;

export async function offeredTimesByEmail(
  userId: string,
  emailIds: readonly string[],
  now: Date,
): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  if (emailIds.length === 0) return found;
  const rows = await prisma.attentionFacts.findMany({
    where: { userId, source: "EMAIL", sourceId: { in: [...emailIds] }, factsSource: "llm" },
    select: {
      sourceId: true,
      factsVersion: true,
      factsSource: true,
      facts: true,
      certainFields: true,
      signals: true,
      relationship: true,
    },
  });
  for (const row of rows) {
    const event = parseStoredFacts(row).facts?.event;
    if (!event || event.hasInvite) continue;
    const times = [...new Set(event.proposedTimes.map((time) => new Date(time).getTime()))]
      .filter((time) => time > now.getTime())
      .sort((a, b) => a - b)
      .slice(0, MAX_OFFERED_TIMES);
    if (times.length > 0) {
      found.set(
        row.sourceId,
        times.map((time) => new Date(time).toISOString()),
      );
    }
  }
  return found;
}
