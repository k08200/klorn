/**
 * When a sweep over a user's rows last succeeded, so that the next one reads only
 * what was written since. Held in memory and, at most once an hour, in the
 * database: a server that starts again, or the other one, goes on from there. An
 * older time than the true one only means that more is read.
 */

import { prisma } from "./db.js";
import { logDbFailure } from "./report-db-failure.js";

const SAVE_EVERY_MS = 60 * 60_000;
const MAX_USERS = 10_000;

interface Pass {
  /** When it began, as Date.now(). */
  startedAt: number;
  /** When the last pass over every row began. */
  fullAt: number;
}

/** `sweep` names what is swept and by which rules: another name starts over. */
export function sweepPasses(sweep: string) {
  const passes = new Map<string, Pass & { savedAt: number }>();

  const keep = (userId: string, pass: Pass & { savedAt: number }) => {
    if (passes.size >= MAX_USERS) passes.clear();
    passes.set(userId, pass);
  };

  return {
    /** undefined: none is known, or it cannot be read. */
    async last(userId: string): Promise<Pass | undefined> {
      const known = passes.get(userId);
      if (known) return known;
      try {
        const row = await prisma.sweepPass.findUnique({
          where: { userId_sweep: { userId, sweep } },
          select: { startedAt: true, fullAt: true },
        });
        if (!row) return undefined;
        const startedAt = row.startedAt.getTime();
        const pass = { startedAt, fullAt: row.fullAt.getTime(), savedAt: startedAt };
        keep(userId, pass);
        return pass;
      } catch (err) {
        logDbFailure("[SWEEP-PASS] not read", err, { ids: { sweep } });
        return undefined;
      }
    },

    /** Call it only once everything the pass found is written. */
    async note(userId: string, pass: Pass): Promise<void> {
      const known = passes.get(userId);
      const due =
        !known || known.fullAt !== pass.fullAt || pass.startedAt - known.savedAt >= SAVE_EVERY_MS;
      keep(userId, { ...pass, savedAt: due ? pass.startedAt : known.savedAt });
      if (!due) return;
      const times = { startedAt: new Date(pass.startedAt), fullAt: new Date(pass.fullAt) };
      try {
        await prisma.sweepPass.upsert({
          where: { userId_sweep: { userId, sweep } },
          create: { userId, sweep, ...times },
          update: times,
          select: { sweep: true },
        });
      } catch (err) {
        logDbFailure("[SWEEP-PASS] not saved", err, { ids: { sweep } });
      }
    },

    /** As after a start of the server. */
    forgetForTests: () => passes.clear(),
  };
}
